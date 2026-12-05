import { getSqliteDb, getDbMode, getMysqlDb, getSqlDialect } from './db';
import {
  ensureAchievementTables, listAchievements, usesRetiredAchievementMetric, recomputeSnapshotStats,
  getRepeatKey, getUserStats, evaluateCriteria, activeInWindow, invalidateAchievementCache, type Achievement
} from './achievementService';
import { ensureWeeklyMissionTables } from './weeklyMissionSchema';
import { getWeeklyMissionWindow, loadWeeklyMissionStats, payWeeklyAssignment, toMissionView, type AssignmentRow } from './weeklyMissionService';
import { transitionCollectionMission, type WeeklyMissionCondition } from './weeklyMissionCatalog';
import { readLegacyAchievementSnapshot } from './liteLegacyAchievementSnapshot';
import { toSqlDateTime } from '../repositories/mysql/dateUtils';

type Statement = { sql: string; args?: any[]; expectOne?: boolean };
const local = () => getDbMode() === 'LOCAL_SQL';
const all = async <T = Record<string, any>>(sql: string, ...params: any[]): Promise<T[]> =>
  (local() ? getSqliteDb().prepare(sql).all(...params) : await getMysqlDb().all(sql, ...params)) as T[];

const atomic = async (statements: Statement[]) => {
  const verify = (statement: Statement, changes: number) => {
    if (statement.expectOne && changes !== 1) throw new Error('LITE_MISSION_TRANSITION_STATE_CHANGED');
  };
  if (local()) {
    const db = getSqliteDb();
    db.transaction(() => {
      for (const s of statements) verify(s, db.prepare(s.sql).run(...(s.args ?? [])).changes);
    }).immediate();
  } else {
    await getMysqlDb().transaction(async tx => {
      for (const s of statements) {
        const result = await tx.run(s.sql, ...(s.args ?? []));
        verify(s, Number(result.changes ?? result.affectedRows));
      }
    });
  }
};

const jsonParam = () => getSqlDialect() === 'postgres' ? '?::text::jsonb' : '?';
const legacyWeeklyFields = [
  ['trade.completed', 'counterparty_user_id'], ['market.purchase', 'seller_id'], ['market.sale', 'buyer_id']
] as const;

const readArray = <T>(raw: unknown): T[] => {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!Array.isArray(parsed)) throw new Error('LITE_MISSION_INVALID_ASSIGNMENT');
  return parsed;
};
const retiredWeekly = (row: AssignmentRow) => readArray<WeeklyMissionCondition>(row.conditions_json)
  .some(c => /^(trade|market|auction|ranking|rank|price)\./.test(c.event_type) || c.event_type.includes('value_duel'));

const earnedAtCutover = async (userId: string, cutover: Date, achievements: Achievement[]) => {
  await recomputeSnapshotStats(userId, cutover);
  const stats: Record<string, number> = { ...await getUserStats(userId), ...await readLegacyAchievementSnapshot(userId) };
  // The old recorder wrote the event and incremented its counters in separate operations.
  const cutoffParam = local() || getSqlDialect() === 'postgres' ? cutover.toISOString() : toSqlDateTime(cutover, 'mysql') + '.' + String(cutover.getUTCMilliseconds()).padStart(3, '0');
  const beforeCutover = local() ? 'julianday(occurred_at) < julianday(?)' : 'occurred_at < ?';
  const counters = await all(`SELECT event_type, COUNT(*) AS n FROM achievement_events WHERE user_id = ? AND ${beforeCutover}
    AND event_type IN ('market.purchase', 'market.sale', 'market.listed', 'market.bid', 'trade.completed') GROUP BY event_type`, userId, cutoffParam);
  for (const row of counters) {
    const key = row.event_type + '.count';
    stats[key] = Math.max(stats[key] || 0, Number(row.n));
  }
  const states = await all('SELECT achievement_id, repeat_key, status FROM user_achievements WHERE user_id = ?', userId);
  const byInstance = new Map(states.map(row => [row.achievement_id + ':' + row.repeat_key, row.status]));
  const stamp = local() ? cutover.toISOString() : toSqlDateTime(cutover, getSqlDialect());
  const writes: Statement[] = [];
  for (const achievement of achievements) {
    const repeat = getRepeatKey(achievement, cutover);
    const status = byInstance.get(achievement.id + ':' + repeat);
    if (status === 'completed' || status === 'claimed') continue;
    const result = evaluateCriteria(achievement.criteria_json, stats);
    if (!result.complete) continue;
    if (achievement.limited_winner_count) {
      const [winners] = await all("SELECT COUNT(*) AS n FROM user_achievements WHERE achievement_id = ? AND repeat_key = ? AND status IN ('completed','claimed')", achievement.id, repeat);
      if (Number(winners.n) >= achievement.limited_winner_count) continue;
    }
    const args = [result.rawCurrent, result.target, JSON.stringify(result.details), stamp, stamp, userId, achievement.id, repeat];
    writes.push(status
      ? { sql: `UPDATE user_achievements SET status = 'completed', progress_current = ?, progress_target = ?, progress_json = ${jsonParam()},
            completed_at = ?, last_evaluated_at = ? WHERE user_id = ? AND achievement_id = ? AND repeat_key = ?`, args, expectOne: true }
      : { sql: `INSERT INTO user_achievements (status, progress_current, progress_target, progress_json, completed_at, last_evaluated_at, user_id, achievement_id, repeat_key)
            VALUES ('completed', ?, ?, ${jsonParam()}, ?, ?, ?, ?, ?)`, args });
  }
  return writes;
};

const replaceAssignment = async (row: AssignmentRow, family: string, remainingDays: number) => {
  const template = transitionCollectionMission(row.difficulty, row.slot, family, remainingDays);
  await atomic([
    { sql: 'DELETE FROM weekly_mission_assignments WHERE id = ? AND user_id = ? AND week_key = ? AND claimed_at IS NULL', args: [row.id, row.user_id, row.week_key], expectOne: true },
    { sql: `INSERT INTO weekly_mission_assignments (user_id, week_key, slot, mission_code, difficulty, families_json, title, description,
        conditions_json, reward_points, reward_minigame_tickets, reward_free_draw_tickets) VALUES (?, ?, ?, ?, ?, ${jsonParam()}, ?, ?, ${jsonParam()}, ?, ?, ?)`,
      args: [row.user_id, row.week_key, row.slot, template.code, row.difficulty, JSON.stringify(template.families), template.title, template.description,
        JSON.stringify(template.conditions), row.reward_points, row.reward_minigame_tickets, row.reward_free_draw_tickets] }
  ]);
};

type Checkpoint = { cutover_at: string; phase: string; last_user: string };
type TransitionReport = { cutover_at: string; week_key: string; earned_achievements: number; weekly_paid: number; weekly_replaced: number };

// Run offline before any cancellation, refund or Lite economic operation. Persist the first clock even if a subsequent run supplies a new one.
export const transitionLiteMissionsAndAchievements = async (requestedCutover: Date): Promise<TransitionReport> => {
  if (!Number.isFinite(requestedCutover.getTime())) throw new Error('INVALID_LITE_CUTOVER_TIME');
  if (!local() && getDbMode() !== 'MYSQL') throw new Error('LITE_TRANSITION_REQUIRES_DIRECT_SQL');
  await ensureAchievementTables();
  await ensureWeeklyMissionTables();
  const schema = `CREATE TABLE IF NOT EXISTS lite_mission_transition (
    id INTEGER PRIMARY KEY, cutover_at VARCHAR(32) NOT NULL, phase VARCHAR(32) NOT NULL, last_user VARCHAR(191) NOT NULL)`;
  if (local()) getSqliteDb().exec(schema);
  else await getMysqlDb().run(schema);
  const insert = local() ? 'INSERT OR IGNORE' : 'INSERT IGNORE';
  await atomic([{ sql: `${insert} INTO lite_mission_transition(id, cutover_at, phase, last_user) VALUES (1, ?, 'achievements', '')`, args: [requestedCutover.toISOString()] }]);
  const [checkpoint] = await all<Checkpoint>('SELECT * FROM lite_mission_transition WHERE id = 1');
  const cutover = new Date(checkpoint.cutover_at);
  const window = getWeeklyMissionWindow(cutover);
  const report = { cutover_at: cutover.toISOString(), week_key: window.week_key, earned_achievements: 0, weekly_paid: 0, weekly_replaced: 0 };
  if (checkpoint.phase === 'done') return report;

  if (checkpoint.phase === 'achievements') {
    const retired = (await listAchievements({ includeInactive: true })).filter(a => a.is_active && usesRetiredAchievementMetric(a.criteria_json));
    const eligible = retired.filter(a => activeInWindow(a, cutover.getTime()));
    if (eligible.length) {
      while (true) {
        const batch = await all<{ id: string }>('SELECT id FROM users WHERE id > ? ORDER BY id LIMIT 100', checkpoint.last_user);
        if (!batch.length) break;
        for (const { id } of batch) {
          const writes = await earnedAtCutover(id, cutover, eligible);
          await atomic([
            { sql: "UPDATE lite_mission_transition SET last_user = ? WHERE id = 1 AND phase = 'achievements' AND last_user = ?", args: [id, checkpoint.last_user], expectOne: true },
            ...writes
          ]);
          report.earned_achievements += writes.length;
          checkpoint.last_user = id;
        }
      }
    }
    await atomic([
      ...retired.map(a => ({ sql: 'UPDATE achievements SET is_active = 0 WHERE id = ?', args: [a.id] })),
      { sql: "UPDATE lite_mission_transition SET phase = 'weekly', last_user = '' WHERE id = 1 AND phase = 'achievements'", expectOne: true }
    ]);
    invalidateAchievementCache();
  }

  const daysLeft = Math.ceil((window.endMs - cutover.getTime()) / 86_400_000);
  let lastOwner = '';
  while (true) {
    const owners = await all<{ user_id: string }>(`SELECT DISTINCT user_id FROM weekly_mission_assignments
      WHERE week_key = ? AND user_id > ? AND claimed_at IS NULL ORDER BY user_id LIMIT 100`, window.week_key, lastOwner);
    if (!owners.length) break;
    for (const { user_id: userId } of owners) {
      lastOwner = userId;
      const slots = await all<AssignmentRow>('SELECT * FROM weekly_mission_assignments WHERE user_id = ? AND week_key = ? ORDER BY slot', userId, window.week_key);
      const affected = slots.filter(row => !row.claimed_at && retiredWeekly(row));
      if (!affected.length) continue;
      const stats = await loadWeeklyMissionStats(userId, window, legacyWeeklyFields.map(([event]) => event), legacyWeeklyFields);
      const usedFamilies = slots.filter(row => !affected.includes(row)).flatMap(row => readArray<string>(row.families_json));
      for (const row of affected) {
        if (toMissionView(row, stats).status === 'claimable') {
          const paid = await payWeeklyAssignment(userId, Number(row.id), row.week_key, row.mission_code, () => cutover);
          if (!paid.ok) throw new Error('LITE_WEEKLY_ASSIGNMENT_CHANGED');
          if (!paid.alreadyClaimed) report.weekly_paid++;
          usedFamilies.push(...readArray<string>(row.families_json));
        } else {
          const collection = ['draw', 'inventory_sale', 'fusion'];
          const frequency = (family: string) => usedFamilies.filter(used => used === family).length;
          const family = collection.sort((a, b) => frequency(a) - frequency(b))[0];
          await replaceAssignment(row, family, daysLeft);
          usedFamilies.push(family);
          report.weekly_replaced++;
        }
      }
    }
  }
  await atomic([{ sql: "UPDATE lite_mission_transition SET phase = 'done' WHERE id = 1 AND phase = 'weekly'", expectOne: true }]);
  return report;
};


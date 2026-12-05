import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import mysql from 'mysql2/promise';
import fs from 'node:fs';
import path from 'node:path';
import { __setSqliteDbForTest, getMysqlDb, initDatabaseConnection, getSqlDialect } from '../services/db';
import { recordAchievementEvent, ensureAchievementTables, claimAchievementReward, listUserAchievements, listAchievements, updateAchievement } from '../services/achievementService';
import { ensureWeeklyMissionTables } from '../services/weeklyMissionSchema';
import { claimWeeklyMission, getWeeklyMissions } from '../services/weeklyMissionService';
import { transitionLiteMissionsAndAchievements } from '../services/liteMissionTransition';
import { toSqlDateTime } from '../repositories/mysql/dateUtils';

// By default each run uses in-memory SQLite. An explicitly provided local disposable database
// initialized from the legacy schema can run the identical scenario through the real SQL adapter.
const pgUrl = process.env.LITE_MISSION_TEST_PG_URL;
const mysqlUrl = process.env.LITE_MISSION_TEST_MYSQL_URL;
const cutover = new Date('2026-12-06T14:59:59.990Z'); // Sunday 23:59:59.990 in Seoul.
const nextWeek = new Date('2026-12-06T15:00:00.000Z');
const week = '2026-11-30';

describe('Lite reward transition', () => {
  let sqlite: Database.Database | null = null;
  const run = async (sql: string, ...args: any[]) => sqlite ? sqlite.prepare(sql).run(...args) : getMysqlDb().run(sql, ...args);
  const triggerDdl = async (sql: string) => {
    if (!mysqlUrl) return run(sql);
    const connection = await mysql.createConnection(mysqlUrl);
    try { await connection.query(sql); } finally { await connection.end(); }
  };
  const rows = async (sql: string, ...args: any[]): Promise<any[]> =>
    sqlite ? sqlite.prepare(sql).all(...args) : getMysqlDb().all(sql, ...args);
  const stamp = (iso: string) => sqlite || pgUrl ? iso : toSqlDateTime(iso, getSqlDialect());
  const json = () => pgUrl ? '?::text::jsonb' : '?';

  beforeAll(async () => {
    const sqlUrl = pgUrl || mysqlUrl;
    if (sqlUrl) {
      const target = new URL(sqlUrl);
      if (!['127.0.0.1','localhost'].includes(target.hostname) || !target.pathname.endsWith('_qa')) throw new Error('Expected disposable local *_qa database');
      process.env.DB_MODE = pgUrl ? 'postgres' : 'mysql';
      process.env[pgUrl ? 'POSTGRES_URL' : 'MYSQL_URL'] = sqlUrl;
      await initDatabaseConnection({ runCompatibilityMigrations: Boolean(mysqlUrl) });
    } else {
      sqlite = new Database(':memory:');
      sqlite.exec(fs.readFileSync(path.join(__dirname, '../../../init-db.sql'), 'utf8'));
      __setSqliteDbForTest(sqlite);
    }
    await ensureAchievementTables();
    await ensureWeeklyMissionTables();
  });
  afterAll(async () => {
    if (sqlite) { __setSqliteDbForTest(null); sqlite.close(); }
    else if (pgUrl || mysqlUrl) await getMysqlDb().close();
  });

  it('freezes earned custom repeat rewards and resumes a failed weekly payout after Monday without changing its award', async () => {
    const owner = 'cutover-reward-test';
    await run('INSERT INTO users(id, username, point, bonus_free_draw_tickets) VALUES (?, ?, 50, 0)', owner, owner);
    const criterion = (metric: string, target: number) => ({ type: 'stat', metric, target });
    const composite = { type: 'all', conditions: [criterion('trade.completed.count', 1), criterion('user.point_balance', 50)] };
    const addGoal = async (code: string, criteria: unknown, repeat: string) => {
      await run(`INSERT INTO achievements(code,name,category,repeat_policy,criteria_json,rewards_json)
        VALUES (?, ?, 'collection', ?, ${json()}, ${json()})`, code, code, repeat, JSON.stringify(criteria), JSON.stringify([{ type: 'point', points: 37 }]));
      return Number((await rows('SELECT id FROM achievements WHERE code=?', code))[0].id);
    };
    const repeated = await addGoal('old_admin_repeat', composite, 'daily');
    const missed = await addGoal('old_asset_unearned', criterion('user.total_asset', 100), 'once');
    for (const [key, status] of [['2026-12-04', 'completed'], ['2026-12-05', 'claimed']]) {
      await run("INSERT INTO user_achievements(user_id,achievement_id,repeat_key,status) VALUES (?,?,?,?)", owner,repeated,key,status);
    }
    await run("INSERT INTO achievement_grant_logs(user_id,achievement_id,repeat_key,status) VALUES (?,?,'2026-12-05','success')", owner,repeated);
    const event = (eventKey: string, type: string, time: string, meta: object = {}) => run(`INSERT INTO achievement_events
      (event_key,user_id,event_type,occurred_at,metadata_json) VALUES (?,?,?,?,${json()})`,eventKey,owner,type,stamp(time),JSON.stringify(meta));
    await event('earned-trade','trade.completed','2026-12-06T14:59:59.980Z', { counterparty_user_id: 'one' });
    await event('future-trade','trade.completed',mysqlUrl ? nextWeek.toISOString() : '2026-12-06T14:59:59.995Z', { counterparty_user_id: 'two' });
    await event('valid-draw','card.acquired','2026-12-02T05:00:00Z');
    const trade = (target: number) => ({ kind: 'distinct_metadata', event_type: 'trade.completed', metadata_key: 'counterparty_user_id', target, label: '교환 상대' });
    const draw = { kind: 'event_value', event_type: 'card.acquired', target: 1, label: '소환' };
    const addSlot = async (wk: string, slot: number, code: string, conditions: object[], family: string, claimed: boolean) => {
      await run(`INSERT INTO weekly_mission_assignments(user_id,week_key,slot,mission_code,difficulty,families_json,title,description,conditions_json,
        reward_points,reward_minigame_tickets,reward_free_draw_tickets,claimed_at) VALUES (?,?,?,?,?,${json()},?,'',${json()},777,2,3,?)`,
        owner,wk,slot,code,slot < 2 ? 'easy' : slot < 4 ? 'normal' : 'hard', JSON.stringify([family]),code,JSON.stringify(conditions),claimed ? stamp('2026-12-05T12:00:00Z') : null);
      return Number((await rows('SELECT id FROM weekly_mission_assignments WHERE user_id=? AND week_key=? AND slot=?',owner,wk,slot))[0].id);
    };
    const paid = await addSlot(week,0,'old_earned',[trade(1)],'trade',false);
    const obsolete = await addSlot(week,1,'old_compound',[trade(2),draw],'trade',false);
    const manual = await addSlot(week,2,'still_valid',[draw],'attendance',false);
    await addSlot(week,3,'already_claimed',[trade(1)],'trade',true);
    await addSlot(week,4,'another_valid',[draw],'fusion',false);
    await addSlot('2026-11-23',0,'expired',[trade(1)],'trade',false);
    await addSlot('2026-12-07',0,'future',[trade(1)],'trade',false);
    if (sqlite) sqlite.exec("CREATE TRIGGER fail_weekly BEFORE INSERT ON weekly_mission_claims BEGIN SELECT RAISE(ABORT,'simulated payout failure'); END");
    else if (mysqlUrl) await triggerDdl("CREATE TRIGGER fail_weekly BEFORE INSERT ON weekly_mission_claims FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'simulated payout failure'");
    else {
      await run("CREATE FUNCTION fail_weekly() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated payout failure'; END $$");
      await run('CREATE TRIGGER fail_weekly BEFORE INSERT ON weekly_mission_claims FOR EACH ROW EXECUTE FUNCTION fail_weekly()');
    }
    await expect(transitionLiteMissionsAndAchievements(cutover)).rejects.toThrow('simulated payout failure');
    expect(Number((await rows('SELECT point FROM users WHERE id=?',owner))[0].point)).toBe(50);
    expect(await rows('SELECT assignment_id FROM weekly_mission_claims')).toHaveLength(0);
    await triggerDdl(sqlite || mysqlUrl ? 'DROP TRIGGER fail_weekly' : 'DROP TRIGGER fail_weekly ON weekly_mission_claims');
    expect(await transitionLiteMissionsAndAchievements(nextWeek)).toMatchObject({ cutover_at: cutover.toISOString(), week_key: week, weekly_paid: 1, weekly_replaced: 1 });
    expect(await transitionLiteMissionsAndAchievements(nextWeek)).toMatchObject({ week_key: week, weekly_paid: 0, weekly_replaced: 0, earned_achievements: 0 });
    expect((await rows('SELECT assignment_id FROM weekly_mission_claims')).map(r => Number(r.assignment_id))).toEqual([paid]);
    expect(Number((await rows('SELECT point FROM users WHERE id=?',owner))[0].point)).toBe(827);
    expect(Number((await rows('SELECT bonus_tickets FROM user_minigame_tickets WHERE user_id=?',owner))[0].bonus_tickets)).toBe(2);
    expect(Number((await rows('SELECT bonus_free_draw_tickets FROM users WHERE id=?',owner))[0].bonus_free_draw_tickets)).toBe(3);
    expect((await rows("SELECT claimed_at FROM weekly_mission_assignments WHERE mission_code IN ('expired','future')")).every(r=>r.claimed_at === null)).toBe(true);
    const slots = (await getWeeklyMissions(owner,cutover)).missions;
    expect(slots).toHaveLength(5);
    expect(slots[0]).toMatchObject({ id: paid, status: 'claimed', progress: 1 });
    expect(slots[1]).toMatchObject({ difficulty: 'easy', status: 'claimable', reward_points: 777, reward_minigame_tickets: 2, reward_free_draw_tickets: 3 });
    expect(slots[1].id).not.toBe(obsolete);
    expect(slots[2]).toMatchObject({ id: manual, status: 'claimable' });
    expect(await claimWeeklyMission(owner,obsolete,week,cutover)).toEqual({ ok: false, reason: 'NOT_FOUND' });
    expect(await claimWeeklyMission(owner,paid,week,cutover)).toMatchObject({ ok: true, payload: { claim_result: { already_claimed: true } } });
    const frozen = (await listUserAchievements(owner)).items.filter(a => a.achievement_id === repeated);
    expect(frozen.map(a => [a.repeat_key, a.status]).sort()).toEqual([['2026-12-04','completed'],['2026-12-05','claimed'],['2026-12-06','completed']]);
    expect((await listAchievements()).some(a => a.id === repeated || a.id === missed)).toBe(false);
    expect(await updateAchievement(repeated, { criteria_json: criterion('card.sold.count',1) })).toMatchObject({ ok: false });
    for (const key of ['2026-12-04','2026-12-06']) {
      const outcomes = await Promise.all([claimAchievementReward(owner,repeated,key), claimAchievementReward(owner,repeated,key)]);
      expect(outcomes.map(o => o.reason).sort()).toEqual(['ALREADY_CLAIMED','OK']);
    }
    expect((await claimAchievementReward(owner, missed)).reason).toBe('NOT_COMPLETED');
    expect(Number((await rows('SELECT point FROM users WHERE id=?',owner))[0].point)).toBe(901);
  });

  it('applies the direct-sale event and counters together and never credits compensation', async () => {
    const owner = 'cutover-sale-test';
    await run("INSERT INTO users(id, username, point) VALUES (?, ?, 0)", owner, owner);
    const sale = { eventKey: 'sale:fixture-request', userId: owner, eventType: 'card.sold', value: 15,
      stats: { 'card.sold.count': 15, 'card.sold.fragments': 15, 'card.sold.tickets': 5 }, evaluate: false };
    if (sqlite) sqlite.exec("CREATE TRIGGER fail_sale BEFORE INSERT ON user_achievement_stats WHEN NEW.stat_key='card.sold.fragments' BEGIN SELECT RAISE(ABORT,'sale interrupted'); END");
    else if (mysqlUrl) await triggerDdl("CREATE TRIGGER fail_sale BEFORE INSERT ON user_achievement_stats FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'sale interrupted'");
    else {
      await run("CREATE FUNCTION fail_sale() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'sale interrupted'; END $$");
      await run('CREATE TRIGGER fail_sale BEFORE INSERT ON user_achievement_stats FOR EACH ROW EXECUTE FUNCTION fail_sale()');
    }
    await recordAchievementEvent(sale);
    expect(await rows('SELECT id FROM achievement_events WHERE event_key=?',sale.eventKey)).toHaveLength(0);
    expect(await rows('SELECT stat_key FROM user_achievement_stats WHERE user_id=?',owner)).toHaveLength(0);
    await triggerDdl(sqlite || mysqlUrl ? 'DROP TRIGGER fail_sale' : 'DROP TRIGGER fail_sale ON user_achievement_stats');
    await Promise.all([recordAchievementEvent(sale), recordAchievementEvent(sale)]);
    // Forced-removal compensation changes the ticket balance without a direct-sale event.
    await run("UPDATE users SET bonus_free_draw_tickets = 25 WHERE id=?", owner);
    const achievements = (await listUserAchievements(owner)).items;
    expect(achievements.find(a => a.code === 'lite_sale_fragments')).toMatchObject({ status: 'completed', progress_current: 15 });
    expect(achievements.find(a => a.code === 'lite_sale_tickets')).toMatchObject({ status: 'in_progress', progress_current: 5 });
  });
});


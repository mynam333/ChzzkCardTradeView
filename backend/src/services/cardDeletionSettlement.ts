import type { Streamer } from '../repositories/interfaces';
import type { CardDeletionCompensationResult, CardDeletionUserCompensation } from './cardDeletionCompensation';
import { getDbMode, getMysqlDb, getSqlDialect, getSqliteDb, getSupabaseClient } from './db';
import { lockEconomyChannels } from './economyChannelLock';
import { ensureMysqlAssetEventLogReady } from './assetEventLog';
import { fragmentReward } from './cardFragments';

type OwnerTotals = { user_id: string; deleted_count: number; earned: number; ticket_fragments: number };
type Settlement = { already_settled: boolean; users: CardDeletionUserCompensation[] };
export type StreamerCardDeletionSettlementResult = Settlement & CardDeletionCompensationResult;
export type StreamerCardDeletionSettlementOptions = {
  preventReregistration?: boolean;
  blockReason?: string;
  blockedBy?: string | null;
};

const ownerTotalsSql = `SELECT u.id AS user_id, r.deleted_count, r.earned, u.ticket_fragments
  FROM (
    SELECT user_id, COUNT(*) AS deleted_count, SUM(1 + COALESCE(star, 0)) AS earned
      FROM user_cards WHERE channel_id = ? GROUP BY user_id
  ) r JOIN users u ON u.id = r.user_id ORDER BY u.id`;

function compensation(owner: OwnerTotals): CardDeletionUserCompensation {
  return {
    user_id: owner.user_id, deleted_count: Number(owner.deleted_count),
    ...fragmentReward(owner.ticket_fragments, Number(owner.earned))
  };
}

function verifyLifecycle(snapshot: Streamer, row: { lifecycle_id?: string | null }) {
  if (snapshot.lifecycle_id && snapshot.lifecycle_id !== row.lifecycle_id) throw new Error('STREAMER_LIFECYCLE_CHANGED');
}

function verifyDeletion(removed: number, users: CardDeletionUserCompensation[]) {
  if (removed !== users.reduce((sum, user) => sum + user.deleted_count, 0)) throw new Error('CARD_SETTLEMENT_MISMATCH');
}

function cardAuditSql(dialect: 'sqlite' | 'mysql') {
  // The same select snapshots equipped items and locked cards before the FK cascade.
  const duplicateKey = dialect === 'sqlite'
    ? 'ON CONFLICT DO NOTHING' : 'ON DUPLICATE KEY UPDATE id = asset_event_logs.id';
  return `INSERT INTO asset_event_logs (
      event_key, user_id, asset_type, action, quantity, source_type, source_id, reason,
      description, card_id, channel_id, serial_number, star, item_id, metadata
    )
    SELECT substr(concat('streamer-card-delete:', channel_id, ':card:', card_id,
             CASE WHEN slot = 0 THEN '' ELSE concat(':cosmetic:', item_id) END), 1, 255),
           user_id, CASE WHEN slot = 0 THEN 'card' ELSE 'cosmetic' END, 'delete', 1,
           'admin_streamer_delete', substr(channel_id, 1, 191),
           CASE WHEN slot = 0 THEN 'streamer_card_delete' ELSE 'streamer_card_equipped_cosmetic_delete' END,
           CASE WHEN slot = 0 THEN '스트리머 카드 일괄 삭제 정산' ELSE '스트리머 카드 일괄 삭제로 장착 코스메틱 제거' END,
           card_id, channel_id, CASE WHEN slot = 0 THEN card_serial END,
           CASE WHEN slot = 0 THEN card_star END, item_id, ?
      FROM (
        SELECT c.id AS card_id, c.user_id, c.channel_id, c.serial_number AS card_serial,
               COALESCE(c.star, 0) AS card_star, slots.slot,
               CASE slots.slot WHEN 1 THEN c.border_item_id WHEN 2 THEN c.name_effect_item_id END AS item_id
          FROM user_cards c CROSS JOIN (SELECT 0 AS slot UNION ALL SELECT 1 UNION ALL SELECT 2) slots
         WHERE c.channel_id = ?
      ) events WHERE slot = 0 OR item_id IS NOT NULL
      ORDER BY card_id, slot
      ${duplicateKey}`;
}

const refundInsert = `INSERT INTO asset_event_logs (user_id, asset_type, action, quantity,
  balance_after, source_type, source_id, reason, channel_id, metadata) VALUES `;
const refundValues = "(?, 'fragment', 'add', ?, ?, 'card_delete_refund', ?, 'streamer_card_fragment_compensation', ?, ?)";

function refundParams(reward: CardDeletionUserCompensation, streamer: Streamer) {
  return [reward.user_id, reward.fragments_earned, reward.ticket_fragments, streamer.channel_id.slice(0, 191), streamer.channel_id,
    JSON.stringify({ lifecycle_id: streamer.lifecycle_id ?? null, tickets_granted: reward.tickets_granted })];
}

const settleSqlite = (streamer: Streamer, options: StreamerCardDeletionSettlementOptions): Settlement => {
  const db = getSqliteDb();
  const cid = streamer.channel_id;
  return db.transaction(() => {
    const row = db.prepare('SELECT lifecycle_id FROM streamers WHERE channel_id = ?').get(cid) as { lifecycle_id: string } | undefined;
    if (!row) return { already_settled: true, users: [] };
    verifyLifecycle(streamer, row);
    const users = (db.prepare(ownerTotalsSql).all(cid) as OwnerTotals[]).map(compensation);
    const update = db.prepare('UPDATE users SET ticket_fragments = ?, bonus_free_draw_tickets = bonus_free_draw_tickets + ? WHERE id = ?');
    const refund = db.prepare(refundInsert + refundValues);
    for (const reward of users) {
      update.run(reward.ticket_fragments, reward.tickets_granted, reward.user_id);
      refund.run(...refundParams(reward, streamer));
    }
    db.prepare(cardAuditSql('sqlite')).run(JSON.stringify({ settlement_key: row.lifecycle_id }), cid);
    verifyDeletion(db.prepare('DELETE FROM user_cards WHERE channel_id = ?').run(cid).changes, users);
    if (options.preventReregistration) {
      db.prepare(`INSERT INTO streamer_registration_blocks(channel_id, reason, blocked_by) VALUES (?, ?, ?)
        ON CONFLICT(channel_id) DO UPDATE SET reason = excluded.reason, blocked_by = excluded.blocked_by`)
        .run(cid, options.blockReason || '카드 재등록 제한', options.blockedBy || null);
    }
    db.prepare('DELETE FROM streamers WHERE channel_id = ?').run(cid);
    return { already_settled: false, users };
  }).immediate();
};

async function settleMysql(streamer: Streamer, options: StreamerCardDeletionSettlementOptions): Promise<Settlement> {
  const db = getMysqlDb();
  const cid = streamer.channel_id;
  await ensureMysqlAssetEventLogReady(db);
  return db.transaction(async (tx) => {
    if (!(await lockEconomyChannels(tx, [cid])).length) return { already_settled: true, users: [] };
    const row = await tx.get('SELECT lifecycle_id FROM streamers WHERE channel_id = ? FOR UPDATE', cid);
    verifyLifecycle(streamer, row);
    // Lock existing inventory before aggregating, including cosmetic/owner updates.
    await tx.get('SELECT COUNT(*) AS n FROM user_cards WHERE channel_id = ? FOR UPDATE', cid);
    const users = (await tx.all<OwnerTotals>(ownerTotalsSql + ' FOR UPDATE', cid)).map(compensation);
    for (let offset = 0; offset < users.length; offset += 200) {
      const batch = users.slice(offset, offset + 200);
      const grants = batch.map(() => 'SELECT ? AS user_id, ? AS remainder, ? AS tickets').join(' UNION ALL ');
      await tx.run(`UPDATE users u JOIN (${grants}) g ON u.id = g.user_id
        SET u.ticket_fragments = g.remainder, u.bonus_free_draw_tickets = u.bonus_free_draw_tickets + g.tickets`,
        ...batch.flatMap(reward => [reward.user_id, reward.ticket_fragments, reward.tickets_granted]));
      await tx.run(refundInsert + batch.map(() => refundValues).join(','),
        ...batch.flatMap(reward => refundParams(reward, streamer)));
    }
    await tx.run(cardAuditSql('mysql'), JSON.stringify({ settlement_key: row.lifecycle_id }), cid);
    verifyDeletion((await tx.run('DELETE FROM user_cards WHERE channel_id = ?', cid)).changes, users);
    if (options.preventReregistration) {
      await tx.run(`INSERT INTO streamer_registration_blocks(channel_id, reason, blocked_by) VALUES (?, ?, ?)
        ON DUPLICATE KEY UPDATE reason = VALUES(reason), blocked_by = VALUES(blocked_by)`,
        cid, options.blockReason || '카드 재등록 제한', options.blockedBy || null);
    }
    await tx.run('DELETE FROM streamers WHERE channel_id = ?', cid);
    return { already_settled: false, users };
  });
}

export async function settleStreamerCardDeletion(streamer: Streamer,
  options: StreamerCardDeletionSettlementOptions = {}): Promise<StreamerCardDeletionSettlementResult> {
  const args = {
    cid: streamer.channel_id, expected_lifecycle: streamer.lifecycle_id || null,
    prevent_registration: !!options.preventReregistration, block_reason: options.blockReason || '카드 재등록 제한',
    actor_id: options.blockedBy || null
  };
  let settlement: Settlement;
  if (getDbMode() === 'LOCAL_SQL') settlement = settleSqlite(streamer, options);
  else if (getDbMode() === 'SUPABASE') {
    const { data, error } = await getSupabaseClient().rpc('settle_streamer_card_deletion', args);
    if (error) throw error;
    settlement = data;
  } else if (getSqlDialect() === 'postgres') {
    const row = await getMysqlDb().get<{ result: Settlement }>(
      'SELECT settle_streamer_card_deletion(?, ?, ?, ?, ?) AS result',
      args.cid, args.expected_lifecycle, args.prevent_registration, args.block_reason, args.actor_id
    );
    settlement = row!.result;
  } else settlement = await settleMysql(streamer, options);

  const users = settlement.users;
  return {
    ...settlement, affected_users: users.length,
    cards_removed: users.reduce((sum, u) => sum + u.deleted_count, 0),
    total_fragments_earned: users.reduce((sum, u) => sum + u.fragments_earned, 0),
    total_free_draw_tickets_granted: users.reduce((sum, u) => sum + u.tickets_granted, 0)
  };
}

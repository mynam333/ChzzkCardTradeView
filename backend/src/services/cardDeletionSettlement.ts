import type { Streamer } from '../repositories/interfaces';
import type { CardDeletionCompensationResult, CardDeletionUserCompensation } from './cardDeletionCompensation';
import { getDbMode, getMysqlDb, getSqlDialect, getSqliteDb, getSupabaseClient } from './db';
import { lockEconomyChannels } from './economyChannelLock';
import { ensureMysqlAssetEventLogReady, recordMysqlAssetEvent, recordMysqlAssetEvents,
  recordSqliteAssetEvent, recordSqliteAssetEvents } from './assetEventLog';
import { fragmentReward } from './cardFragments';

type CardRow = {
  id: number;
  user_id: string;
  channel_id: string;
  serial_number: number;
  star: number;
  border_item_id: number | null;
  name_effect_item_id: number | null;
};

type Settlement = { already_settled: boolean; users: CardDeletionUserCompensation[] };
export type StreamerCardDeletionSettlementResult = Settlement & CardDeletionCompensationResult;
export type StreamerCardDeletionSettlementOptions = {
  preventReregistration?: boolean;
  blockReason?: string;
  blockedBy?: string | null;
};

const cardStatement = `SELECT id, user_id, channel_id, serial_number, COALESCE(star, 0) AS star,
  border_item_id, name_effect_item_id FROM user_cards WHERE channel_id = ? ORDER BY id`;

function additionsByOwner(cards: CardRow[]) {
  const byOwner = new Map<string, { deleted_count: number; earned: number }>();
  for (const card of cards) {
    const total = byOwner.get(card.user_id) || { deleted_count: 0, earned: 0 };
    total.deleted_count++;
    total.earned += Number(card.star) + 1;
    byOwner.set(card.user_id, total);
  }
  return [...byOwner.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function compensationEvent(reward: CardDeletionUserCompensation, streamer: Streamer) {
  return {
    userId: reward.user_id, assetType: 'fragment' as const, action: 'add' as const,
    quantity: reward.fragments_earned, balanceAfter: reward.ticket_fragments, sourceType: 'card_delete_refund',
    sourceId: streamer.channel_id, channelId: streamer.channel_id, reason: 'streamer_card_fragment_compensation',
    metadata: { lifecycle_id: streamer.lifecycle_id ?? null, tickets_granted: reward.tickets_granted }
  };
}

function verifyLifecycle(snapshot: Streamer, row: { lifecycle_id?: string | null }) {
  if (snapshot.lifecycle_id && snapshot.lifecycle_id !== row.lifecycle_id) throw new Error('STREAMER_LIFECYCLE_CHANGED');
}

const cardDeleteEvents = (channelId: string, settlementKey: string, cards: CardRow[]) => cards.flatMap((card) => {
  const events: any[] = [{
    eventKey: `streamer-card-delete:${channelId}:card:${card.id}`,
    userId: card.user_id,
    assetType: 'card',
    action: 'delete',
    quantity: 1,
    sourceType: 'admin_streamer_delete',
    sourceId: channelId,
    reason: 'streamer_card_delete',
    description: '스트리머 카드 일괄 삭제 정산',
    cardId: Number(card.id),
    channelId: card.channel_id,
    serialNumber: Number(card.serial_number),
    star: Number(card.star || 0),
    metadata: { settlement_key: settlementKey }
  }];
  for (const itemId of [card.border_item_id, card.name_effect_item_id]) {
    if (!itemId) continue;
    events.push({
      eventKey: `streamer-card-delete:${channelId}:card:${card.id}:cosmetic:${itemId}`,
      userId: card.user_id,
      assetType: 'cosmetic',
      action: 'delete',
      quantity: 1,
      sourceType: 'admin_streamer_delete',
      sourceId: channelId,
      reason: 'streamer_card_equipped_cosmetic_delete',
      description: '스트리머 카드 일괄 삭제로 장착 코스메틱 제거',
      cardId: Number(card.id),
      channelId: card.channel_id,
      itemId: Number(itemId),
      metadata: { settlement_key: settlementKey }
    });
  }
  return events;
});

const settleSqlite = (streamer: Streamer, options: StreamerCardDeletionSettlementOptions): Settlement => {
  const db = getSqliteDb();
  const cid = streamer.channel_id;
  return db.transaction(() => {
    const row = db.prepare('SELECT lifecycle_id FROM streamers WHERE channel_id = ?').get(cid) as { lifecycle_id: string } | undefined;
    if (!row) return { already_settled: true, users: [] };
    verifyLifecycle(streamer, row);
    const cards = db.prepare(cardStatement).all(cid) as CardRow[];
    const users: CardDeletionUserCompensation[] = [];
    for (const [user_id, { earned, deleted_count }] of additionsByOwner(cards)) {
      const user = db.prepare('SELECT ticket_fragments FROM users WHERE id = ?').get(user_id) as { ticket_fragments: number };
      const reward = { user_id, deleted_count, ...fragmentReward(user.ticket_fragments, earned) };
      db.prepare('UPDATE users SET ticket_fragments = ?, bonus_free_draw_tickets = bonus_free_draw_tickets + ? WHERE id = ?')
        .run(reward.ticket_fragments, reward.tickets_granted, user_id);
      recordSqliteAssetEvent(db, compensationEvent(reward, streamer));
      users.push(reward);
    }
    recordSqliteAssetEvents(db, cardDeleteEvents(cid, row.lifecycle_id, cards));
    db.prepare('DELETE FROM user_cards WHERE channel_id = ?').run(cid);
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
    const cards = await tx.all<CardRow>(cardStatement + ' FOR UPDATE', cid);
    const users: CardDeletionUserCompensation[] = [];
    for (const [user_id, { earned, deleted_count }] of additionsByOwner(cards)) {
      const user = await tx.get('SELECT ticket_fragments FROM users WHERE id = ? FOR UPDATE', user_id);
      const reward = { user_id, deleted_count, ...fragmentReward(user.ticket_fragments, earned) };
      await tx.run('UPDATE users SET ticket_fragments = ?, bonus_free_draw_tickets = bonus_free_draw_tickets + ? WHERE id = ?',
        reward.ticket_fragments, reward.tickets_granted, user_id);
      await recordMysqlAssetEvent(tx, compensationEvent(reward, streamer));
      users.push(reward);
    }
    await recordMysqlAssetEvents(tx, cardDeleteEvents(cid, row.lifecycle_id, cards));
    await tx.run('DELETE FROM user_cards WHERE channel_id = ?', cid);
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

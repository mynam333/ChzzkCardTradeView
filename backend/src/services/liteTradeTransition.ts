import { getDbMode, getMysqlDb, getSqliteDb, getSqlDialect } from './db';

type Row = Record<string, any>;
interface Transaction {
  all(sql: string, ...params: any[]): Promise<Row[]>;
  run(sql: string, ...params: any[]): Promise<{ changes: number }>;
}

// Only called offline with the old API and settlement workers stopped.
async function transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
  if (getDbMode() === 'MYSQL') return getMysqlDb().transaction(work);
  const db = getSqliteDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = await work({
      all: async (sql, ...params) => db.prepare(sql).all(...params) as Row[],
      run: async (sql, ...params) => db.prepare(sql).run(...params)
    });
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

async function refundListing(tx: Transaction, listing: Row) {
  const bids = await tx.all(
    `SELECT b.bidder_id, b.amount FROM market_bids b
     JOIN (SELECT bidder_id, MAX(id) AS last_id FROM market_bids WHERE listing_id = ? GROUP BY bidder_id) last_bid
       ON last_bid.last_id = b.id`, listing.id);
  const owed = new Map(bids.map(bid => [String(bid.bidder_id), Number(bid.amount)]));
  const legacyAmount = Number(listing.bid_reserved || 0);
  if (!Number.isSafeInteger(legacyAmount) || legacyAmount < 0) throw new Error('Invalid legacy reservation for listing ' + listing.id);
  const legacyUser = listing.current_bidder_id;
  if (legacyAmount && !legacyUser) throw new Error(`Missing bidder for listing ${listing.id}`);
  const entries = await tx.all(
    `SELECT user_id, SUM(amount) AS net FROM point_ledger_entries
      WHERE source_id = ? AND source_type IN ('market_bid','market_bid_refund') GROUP BY user_id`, String(listing.id));
  const ledger = new Map(entries.map(row => [String(row.user_id), -Number(row.net)]));
  if (legacyAmount > 0) {
    if (!owed.has(legacyUser)) owed.set(legacyUser, legacyAmount);
    else {
      const current = owed.get(legacyUser)!;
      const actual = ledger.get(legacyUser);
      if (actual === current + legacyAmount) owed.set(legacyUser, actual);
      else if (actual !== current) throw new Error(`Ambiguous bid reservations for listing ${listing.id}`);
    }
  }
  for (const [user, actual] of ledger) {
    if (actual !== (owed.get(user) || 0)) throw new Error(`Bid ledger mismatch for listing ${listing.id}`);
  }
  let total = 0;
  for (const [user, amount] of owed) {
    if (!Number.isSafeInteger(amount) || amount < 0) throw new Error(`Invalid bid for listing ${listing.id}`);
    if (!amount) continue;
    const changed = await tx.run('UPDATE users SET point = point + ? WHERE id = ?', amount, user);
    if (changed.changes !== 1) throw new Error(`Missing refund recipient for listing ${listing.id}`);
    await tx.run(`INSERT INTO point_ledger_entries
      (user_id, amount, balance_after, source_type, source_id, reason, description)
      SELECT id, ?, point, 'market_bid_refund', ?, 'lite_auction_cancel', '치카포 Lite 전환으로 경매 입찰금 반환'
        FROM users WHERE id = ?`, amount, String(listing.id), user);
    total += amount;
  }
  await tx.run(`UPDATE market_listings SET status = 'CANCELLED',
    ${getDbMode() === 'MYSQL' ? 'pending_user_card_id = NULL,' : ''}
    current_bidder_id = NULL, bid_reserved = 0, updated_at = ? WHERE id = ? AND status = 'PENDING'`, new Date().toISOString(), listing.id);
  return total;
}

export async function cancelLegacyTrades() {
  const lock = getDbMode() === 'MYSQL' ? ' FOR UPDATE' : '';
  const trades = await transaction(async tx =>
    (await tx.run("UPDATE trades SET status = 'CANCELLED' WHERE status IN ('PENDING','CONFIRMED')")).changes);
  let listings = 0;
  let refunded = 0;
  for (;;) {
    const count = await transaction(async tx => {
      const batch = await tx.all("SELECT id, current_bidder_id, bid_reserved FROM market_listings WHERE status = 'PENDING' ORDER BY id LIMIT 100" + lock);
      let amount = 0;
      for (const listing of batch) amount += await refundListing(tx, listing);
      return { rows: batch.length, amount };
    });
    listings += count.rows;
    refunded += count.amount;
    if (count.rows < 100) return { trades, listings, refunded };
  }
}

// The old foreign keys cascade from a sold/deleted card to its listings and bids.
// Keep the cutover snapshot independent of card ownership.
export async function archiveLegacyMarket() {
  const isPostgres = getSqlDialect() === 'postgres';
  if (isPostgres) {
    await getMysqlDb().run('CREATE SCHEMA IF NOT EXISTS lite_history');
    await getMysqlDb().run('REVOKE ALL ON SCHEMA lite_history FROM PUBLIC');
  }
  for (const source of ['market_listings', 'market_bids', 'trades']) {
    const archive = isPostgres ? 'lite_history.' + source : 'lite_archive_' + source;
    // One statement per snapshot so a retry keeps the original reservations.
    const ddl = 'CREATE TABLE IF NOT EXISTS ' + archive + ' AS SELECT * FROM ' + source;
    if (getDbMode() === 'MYSQL') await getMysqlDb().run(ddl);
    else getSqliteDb().exec(ddl);
    await transaction(async tx => {
      const [counts] = await tx.all('SELECT (SELECT COUNT(*) FROM ' + source + ') AS original_count, '
        + '(SELECT COUNT(*) FROM ' + archive + ') AS archived_count');
      if (Number(counts.original_count) !== Number(counts.archived_count)) {
        throw new Error('Incomplete Lite transition snapshot: ' + source);
      }
    });
  }
}

import { readFileSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { __setSqliteDbForTest, getMysqlDb, initDatabaseConnection } from '../services/db';
import { archiveLegacyMarket, cancelLegacyTrades } from '../services/liteTradeTransition';

describe('Lite auction and trade cutover', () => {
  let sqlite: Database.Database | undefined;
  const url = process.env.LITE_TRADE_TEST_URL;
  const postgres = url?.startsWith('postgres');
  const run = async (sql: string, ...args: any[]) => sqlite ? sqlite.prepare(sql).run(...args) : getMysqlDb().run(sql, ...args);
  const rows = async (sql: string, ...args: any[]): Promise<any[]> => sqlite ? sqlite.prepare(sql).all(...args) : getMysqlDb().all(sql, ...args);

  beforeAll(async () => {
    if (url) {
      const target = new URL(url);
      if (target.hostname !== '127.0.0.1' || !target.pathname.endsWith('_qa')) throw new Error('Use an isolated local fixture database');
      process.env.DB_MODE = postgres ? 'postgres' : 'mysql';
      process.env[postgres ? 'POSTGRES_URL' : 'MYSQL_URL'] = url;
      await initDatabaseConnection({ runCompatibilityMigrations: false });
    } else {
      sqlite = new Database(':memory:');
      sqlite.exec(readFileSync(path.join(__dirname, '../../../init-db.sql'), 'utf8'));
      __setSqliteDbForTest(sqlite);
    }
  });
  afterAll(async () => {
    if (sqlite) { sqlite.close(); __setSqliteDbForTest(null); }
    else if (url) await getMysqlDb().close();
  });

  it('archives original bids, rolls back a mismatched batch, and returns each outstanding reservation once', async () => {
    for (const id of ['seller', 'a', 'b']) await run('INSERT INTO users(id, username, point) VALUES (?, ?, 1000)', id, id);
    await run("INSERT INTO streamers(channel_id, name) VALUES ('stream','Streamer')");
    for (const id of [1,2,3,4,5]) {
      await run("INSERT INTO user_cards(id,user_id,channel_id,serial_number) VALUES (?, 'seller','stream',?)",id,id);
      await run("INSERT INTO market_listings(id,seller_id,user_card_id,price,status,listing_type) VALUES (?, 'seller',?,100,?,'auction')",id,id,id === 5 ? 'SOLD' : 'PENDING');
    }
    for (const status of ['PENDING', 'CONFIRMED', 'ACCEPTED']) {
      await run("INSERT INTO trades(sender_id,receiver_id,sender_offer,receiver_offer,status) VALUES ('a','b','{}','{}',?)", status);
    }
    const bid = (id: number, user: string, amount: number) => run('INSERT INTO market_bids(listing_id,bidder_id,amount) VALUES (?,?,?)', id,user,amount);
    const entry = (id: number, user: string, amount: number) => run("INSERT INTO point_ledger_entries(user_id,amount,balance_after,source_type,source_id,reason) VALUES (?,?,1000,?,?, 'fixture')", user,amount,amount < 0 ? 'market_bid' : 'market_bid_refund',String(id));
    await bid(1,'a',40); await bid(1,'a',80); await bid(1,'b',60);
    await entry(1,'a',-40); await entry(1,'a',40); await entry(1,'a',-80); await entry(1,'b',-60);
    await run("UPDATE market_listings SET current_bidder_id='a', bid_reserved=25 WHERE id=2");
    await bid(4,'b',20); await entry(4,'b',-21);
    await bid(5,'a',300);
    await archiveLegacyMarket();
    await expect(cancelLegacyTrades()).rejects.toThrow('mismatch');
    expect((await rows("SELECT point FROM users WHERE id='a'")).map(r => Number(r.point))).toEqual([1000]);
    expect((await rows("SELECT COUNT(*) AS n FROM market_listings WHERE status='PENDING'")).map(r => Number(r.n))).toEqual([4]);
    await entry(4,'b',1);
    await archiveLegacyMarket();
    expect(await cancelLegacyTrades()).toEqual({ trades: 0, listings: 4, refunded: 185 });
    expect(await cancelLegacyTrades()).toEqual({ trades: 0, listings: 0, refunded: 0 });
    expect((await rows('SELECT point FROM users ORDER BY id')).map(r => Number(r.point))).toEqual([1105,1080,1000]);
    expect((await rows('SELECT status FROM trades ORDER BY id')).map(r => r.status)).toEqual(['CANCELLED','CANCELLED','ACCEPTED']);
    expect((await rows("SELECT COUNT(*) AS n FROM point_ledger_entries WHERE reason='lite_auction_cancel'")).map(r => Number(r.n))).toEqual([4]);
    await run("DELETE FROM user_cards WHERE id=1");
    const archive = postgres ? 'lite_history.market_bids' : 'lite_archive_market_bids';
    expect((await rows('SELECT COUNT(*) AS n FROM ' + archive + ' WHERE listing_id=1')).map(r => Number(r.n))).toEqual([3]);
  });
});

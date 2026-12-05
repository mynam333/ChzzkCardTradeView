import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import mysql from 'mysql2/promise';
import { MysqlDb } from '../services/mysqlDb';
import { PostgresDb } from '../services/postgresDb';
import { MysqlUserCardRepository } from '../repositories/mysql/userCard.repository';

const state = vi.hoisted(() => ({ db: null as PostgresDb | MysqlDb | null, dialect: 'postgres' }));
vi.mock('../services/db', () => ({
  getDbMode: () => 'MYSQL', getSqlDialect: () => state.dialect, getMysqlDb: () => state.db
}));
import { settleStreamerCardDeletion } from '../services/cardDeletionSettlement';

// Point this at a disposable local PostgreSQL database to exercise the wire driver and RPCs.
const fixture = process.env.LITE_ECONOMY_TEST_POSTGRES;
describe.skipIf(!fixture)('PostgreSQL Lite economy, direct adapter and RPC', () => {
  const schema = 'lite_economy_' + randomUUID().replace(/-/g,'');
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  const cards = new MysqlUserCardRepository();
  beforeAll(async () => {
    if (!['localhost','127.0.0.1','[::1]'].includes(new URL(fixture!).hostname)) throw new Error('Local fixture required');
    admin = postgres(fixture!, {max:1,onnotice:()=>{}});
    await admin.unsafe(`CREATE SCHEMA ${schema}`);
    client = postgres(fixture!, { max:10, connection:{search_path:schema+',public'},onnotice:()=>{} });
    await client.unsafe(fs.readFileSync(path.join(__dirname,'../../../init-db-postgres.sql'),'utf8'));
    state.db = new PostgresDb(client);
    await client.unsafe("INSERT INTO users(id,username,ticket_fragments) VALUES ('holder','holder',2),('channel','channel',0)");
    await client.unsafe("INSERT INTO streamers(channel_id,name) VALUES ('channel','channel')");
    await client.unsafe("INSERT INTO user_cards(user_id,channel_id,serial_number,star) SELECT 'holder','channel',i,0 FROM generate_series(1,12)i");
  });
  afterAll(async () => {
    if (client) await client.end();
    if (admin) { await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
  });
  it('serializes simultaneous replay, independent sales, upgrade and deletion with a stale draw', async () => {
    const item = [{channelId:'channel',star:0,count:2}];
    const [a,b] = await Promise.all([cards.sellCardsAtomic('holder','same',item),cards.sellCardsAtomic('holder','same',item)]);
    expect(a).toEqual(b);
    expect(a).toEqual({fragments_earned:2,ticket_fragments:1,tickets_granted:1});
    await expect(cards.sellCardsAtomic('holder','same',[{...item[0],count:1}])).rejects.toThrow('REQUEST_ID_CONFLICT');
    await Promise.all([cards.sellCardsAtomic('holder','a',item),cards.sellCardsAtomic('holder','b',item)]);
    const upgraded = await cards.fuse('holder','channel',0,[{star:0,count:1}]);
    expect(upgraded.ok).toBe(true);
    const [streamer] = await client.unsafe("SELECT * FROM streamers WHERE channel_id='channel'");
    const settle = () => settleStreamerCardDeletion(streamer as any,{preventReregistration:true,blockedBy:'channel'});
    const results = await Promise.all([settle(),settle()]);
    expect(results.map(r=>r.total_fragments_earned).sort()).toEqual([0,6]);
    expect(await client.unsafe("SELECT ticket_fragments, bonus_free_draw_tickets FROM users WHERE id='holder'"))
      .toEqual([{ ticket_fragments:2,bonus_free_draw_tickets:4 }]);
    expect((await cards.drawAtomic('holder','channel',10,new Date().toISOString(),null,1,24)).reason).toBe('CHANNEL_NOT_FOUND');
    expect(await cards.sellCardsAtomic('holder','same',item)).toEqual(a);
    const [stale] = await client.unsafe("SELECT reason FROM draw_card_atomic('holder','channel',10,now(),now())");
    expect(stale.reason).toBe('CHANNEL_NOT_FOUND');
  });
  it('draws with reset tickets, bonus tickets and points through the RPC, and applies fuse cosmetics', async () => {
    await client.unsafe("INSERT INTO users(id,username,point,free_draw_tickets,bonus_free_draw_tickets,last_free_draw) VALUES ('rpc','rpc',80,1,1,'2099-01-01')");
    await client.unsafe("INSERT INTO streamers(channel_id,name) VALUES ('rpc','rpc')");
    const sources = [];
    for (let i=0; i<3; i++) {
      const [row] = await client.unsafe("SELECT * FROM draw_card_atomic('rpc','rpc',10,now(),now())");
      expect(row.ok).toBe(true);
      sources.push(row.free_draw_source);
    }
    expect(sources).toEqual(['reset','bonus','point']);
    const [item] = await client.unsafe("INSERT INTO shop_items(type,name,price) VALUES ('border','frame',0) RETURNING id");
    await client.unsafe("UPDATE user_cards SET border_item_id=$1 WHERE user_id='rpc' AND serial_number=1",[item.id]);
    await client.unsafe("UPDATE user_cards SET is_locked=TRUE WHERE user_id='rpc' AND serial_number=3");
    const [fused] = await client.unsafe(
      "SELECT fuse_card_atomic_v2('rpc','rpc',0,CAST($1 AS TEXT)::jsonb) AS reason", [JSON.stringify([{star:0,count:1}])]
    );
    expect(fused.reason).toBe('OK');
    expect(await client.unsafe("SELECT serial_number,star FROM user_cards WHERE user_id='rpc' ORDER BY serial_number"))
      .toEqual([{serial_number:1,star:1},{serial_number:3,star:0}]);
    expect(await client.unsafe("SELECT quantity FROM user_cosmetics WHERE user_id='rpc'")).toEqual([{quantity:1}]);
    expect(Number((await client.unsafe("SELECT point FROM users WHERE id='rpc'"))[0].point)).toBe(70);
  });
  it('conserves fragment value when draw, sale, fuse and removal target the same cards', async () => {
    await client.unsafe("INSERT INTO users(id,username) VALUES ('racer','racer')");
    await client.unsafe("INSERT INTO streamers(channel_id,name) VALUES ('race','race')");
    await client.unsafe("INSERT INTO user_cards(user_id,channel_id,serial_number,star) SELECT 'racer','race',i,0 FROM generate_series(1,10)i");
    const [snapshot] = await client.unsafe("SELECT * FROM streamers WHERE channel_id='race'");
    const [draw, sale, fuse, deletion] = await Promise.allSettled([
      cards.drawAtomic('racer','race',1000,new Date().toISOString(),null,1,24),
      cards.sellCardsAtomic('racer','race-sale',[{ channelId:'race',star:0,count:3 }]),
      cards.fuse('racer','race',0),
      settleStreamerCardDeletion(snapshot as any)
    ] as const);
    if (deletion.status === 'rejected') throw deletion.reason;
    if (draw.status === 'rejected') throw draw.reason;
    if (fuse.status === 'rejected') throw fuse.reason;
    if (sale.status === 'rejected') expect(sale.reason.message).toBe('CARD_SHORTAGE');
    expect(['OK','NO_TARGET','NO_FODDER']).toContain(fuse.value.reason);
    expect(['OK','CHANNEL_NOT_FOUND']).toContain(draw.value.reason);
    const minted = draw.value.ok ? 1 : 0;
    const sold = sale.status === 'fulfilled' ? sale.value.fragments_earned : 0;
    expect(sold + deletion.value.total_fragments_earned).toBe(10 + minted);
    const [balance] = await client.unsafe("SELECT ticket_fragments,bonus_free_draw_tickets,point FROM users WHERE id='racer'");
    expect(balance.ticket_fragments + 3*balance.bonus_free_draw_tickets).toBe(10 + minted);
    expect(Number(balance.point)).toBe(0);
    expect(await client.unsafe("SELECT id FROM user_cards WHERE channel_id='race'")).toHaveLength(0);
  });
});

const mysqlFixture = process.env.LITE_ECONOMY_TEST_MYSQL;
describe.skipIf(!mysqlFixture)('MySQL Lite economy', () => {
  const name = 'lite_economy_' + randomUUID().replace(/-/g, '');
  let admin: mysql.Connection;
  let pool: mysql.Pool;
  beforeAll(async () => {
    const url = new URL(mysqlFixture!);
    if (!['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw new Error('Local fixture required');
    const options = { host:url.hostname, port:Number(url.port || 3306), user:url.username, password:url.password };
    admin = await mysql.createConnection({ ...options, multipleStatements:true });
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.query(`USE ${name}`);
    await admin.query(fs.readFileSync(path.join(__dirname,'../../../init-db-mysql.sql'),'utf8'));
    pool = mysql.createPool({ ...options, database:name });
    state.db = new MysqlDb(pool);
    state.dialect = 'mysql';
    await admin.query("INSERT INTO users(id,username,ticket_fragments) VALUES ('holder','holder',2),('channel','channel',0)");
    await admin.query("INSERT INTO streamers(channel_id,name,lifecycle_id) VALUES ('channel','channel','life')");
    await admin.query("INSERT INTO user_cards(user_id,channel_id,serial_number,star) VALUES ('holder','channel',1,0),('holder','channel',2,0),('holder','channel',3,5)");
  });
  afterAll(async () => {
    if(pool) await pool.end();
    if(admin) { await admin.query(`DROP DATABASE ${name}`); await admin.end(); }
  });
  it('applies concurrent sale retries and star-based forced compensation once', async () => {
    const repo = new MysqlUserCardRepository();
    const item = [{channelId:'channel',star:0,count:1}];
    const [a,b] = await Promise.all([repo.sellCardsAtomic('holder','retry',item),repo.sellCardsAtomic('holder','retry',item)]);
    expect(a).toEqual({fragments_earned:1,tickets_granted:1,ticket_fragments:0});
    expect(a).toEqual(b);
    const snapshot = {channel_id:'channel',name:'channel',lifecycle_id:'life'} as any;
    expect(await settleStreamerCardDeletion(snapshot,{preventReregistration:true,blockedBy:'channel'}))
      .toMatchObject({cards_removed:2,total_fragments_earned:7,total_free_draw_tickets_granted:2});
    expect(await repo.sellCardsAtomic('holder','retry',item)).toEqual(a);
    expect(await state.db!.get("SELECT ticket_fragments,bonus_free_draw_tickets FROM users WHERE id='holder'"))
      .toEqual({ticket_fragments:1,bonus_free_draw_tickets:3});
  });
});

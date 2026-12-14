import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import mysql from 'mysql2/promise';
import { getMysqlQueryStats, MysqlDb } from '../services/mysqlDb';
import { PostgresDb } from '../services/postgresDb';
import { MysqlUserCardRepository } from '../repositories/mysql/userCard.repository';
import { verifyBulkSale } from './fixtures/bulkSale';

const state = vi.hoisted(() => ({ db: null as PostgresDb | MysqlDb | null, dialect: 'postgres' }));
vi.mock('../services/db', () => ({
  getDbMode: () => 'MYSQL', getSqlDialect: () => state.dialect, getMysqlDb: () => state.db
}));
import { settleStreamerCardDeletion } from '../services/cardDeletionSettlement';
import { buyItem } from '../services/shopService';
import { getStickerDrawer, saveCardStickers } from '../services/cardStickers';

async function verifyStickers() {
  const db = state.db!;
  const user = 'sticker-owner';
  await db.run("INSERT INTO users(id,username,point) VALUES (?, 'collector', 500)", user);
  await db.run("INSERT INTO streamers(channel_id,name,lifecycle_id) VALUES ('sheet','sheet','sheet-life')");
  await db.run("INSERT INTO user_cards(user_id,channel_id,serial_number) VALUES (?, 'sheet', 1), (?, 'sheet', 2)", user, user);
  const cards = await db.all("SELECT id FROM user_cards WHERE user_id=? ORDER BY id", user);
  const image_url = '/uploads/stickers/' + 'f'.repeat(64) + '.webp';
  const pack = JSON.stringify({ stickers: [{ id: 'heart', name: 'Heart', image_url, effect: 'pearl' }] });
  const { insertId } = await db.run("INSERT INTO shop_items(type,name,price,style_json) VALUES ('sticker_pack','Love',200,?)", pack);
  expect(await buyItem(user, insertId)).toMatchObject({ ok: true });
  const heart = { item_id: insertId, sticker_id: 'heart', copy_no: 1, x: 1.25, y: 100, size: 23.5, rotation: -120 };
  const results = await Promise.all(cards.map(c => saveCardStickers(user, c.id, [heart], [])));
  expect(results.filter(r => r.ok)).toHaveLength(1);
  expect(results.find(r => !r.ok)).toEqual({ ok: false, reason: 'STICKER_IN_USE' });
  const { id } = cards[results.findIndex(r => !r.ok)];
  const next = { ...heart, copy_no: 2 };
  expect(await saveCardStickers(user, id, [next], [])).toEqual({ ok: false, reason: 'STICKER_NOT_OWNED' });
  expect(await buyItem(user, insertId)).toMatchObject({ ok: true });
  expect(Number((await db.get("SELECT point FROM users WHERE id=?", user))?.point)).toBe(100);
  expect(await saveCardStickers(user, id, [next], [])).toMatchObject({ ok: true });
  if (state.dialect === 'postgres') {
    const rpc = async (layout: unknown[], before: unknown[]) => (await db.get(
      'SELECT save_card_stickers(?, ?, CAST(? AS TEXT)::jsonb, CAST(? AS TEXT)::jsonb) AS reason',
      user, id, JSON.stringify(layout), JSON.stringify(before)
    ))?.reason;
    expect(await rpc([], [])).toBe('STALE_LAYOUT');
    expect(await rpc([heart], [next])).toBe('STICKER_IN_USE');
    expect(await rpc([{ ...next, x: 65 }], [next])).toBe('OK');
  }
  expect((await getStickerDrawer(user)).used).toHaveLength(2);
  const repo = new MysqlUserCardRepository();
  await expect(repo.sellCardsAtomic(user, 'sheet-sale', [{ channelId: 'sheet', star: 0, count: 1 }]))
    .rejects.toThrow('CARD_SHORTAGE');
  expect((await repo.fuse(user, 'sheet', 0)).ok).toBe(false);
  await settleStreamerCardDeletion({channel_id: 'sheet', lifecycle_id: 'sheet-life'} as any);
  expect((await getStickerDrawer(user)).used).toHaveLength(0);
  expect((await getStickerDrawer(user)).packs).toMatchObject([{ quantity: 2 }]);
}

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
  }, 60_000);
  afterAll(async () => {
    if (client) await client.end();
    if (admin) { await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
  }, 60_000);
  it('serializes sticker use across cards and supports transactional RPC edits', verifyStickers);
  it('sells exact eligible cards across groups and rolls back a bulk shortage', async () => {
    await verifyBulkSale(state.db!, cards);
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
  it('credits and audits the final version of a card when an inventory change is committing', async () => {
    await client.unsafe("INSERT INTO users(id,username) VALUES ('previous','previous'),('current','current')");
    await client.unsafe("INSERT INTO streamers(channel_id,name) VALUES ('changing','changing')");
    await client.unsafe("INSERT INTO user_cards(user_id,channel_id,serial_number) VALUES ('previous','changing',1)");
    const [item] = await client.unsafe("INSERT INTO shop_items(type,name,price) VALUES ('border','special',0) RETURNING id");
    const writer = await client.reserve();
    await writer.unsafe('BEGIN');
    await writer.unsafe("UPDATE user_cards SET user_id='current', star=4, border_item_id=$1 WHERE channel_id='changing'", [item.id]);
    const [backend] = await writer.unsafe('SELECT pg_backend_pid() AS pid');
    const deletion = settleStreamerCardDeletion({ channel_id:'changing' } as any);
    try {
      await vi.waitFor(async () => {
        const [state] = await client.unsafe(`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE $1::integer = ANY(pg_blocking_pids(pid))
        ) AS blocked`, [backend.pid]);
        expect(state.blocked).toBe(true);
      });
    } finally {
      await writer.unsafe('COMMIT');
      writer.release();
    }
    expect((await deletion).users).toEqual([
      { user_id:'current', deleted_count:1, fragments_earned:5, tickets_granted:1, ticket_fragments:2 }
    ]);
    expect(await client.unsafe("SELECT user_id, asset_type, star, item_id FROM asset_event_logs WHERE channel_id='changing' AND action='delete' ORDER BY asset_type"))
      .toEqual([{ user_id:'current', asset_type:'card', star:4, item_id:null },
                { user_id:'current', asset_type:'cosmetic', star:4, item_id:item.id }]);
  });
  it('conserves balances when separate streamers are deleted for the same holders', async () => {
    await client.unsafe("INSERT INTO users(id,username,ticket_fragments) SELECT 'shared'||i,'shared'||i,2 FROM generate_series(1,300)i");
    await client.unsafe("INSERT INTO streamers(channel_id,name) VALUES ('set-a','set-a'),('set-b','set-b')");
    await client.unsafe(`INSERT INTO user_cards(user_id,channel_id,serial_number,star)
      SELECT 'shared'||i, channel, i, 1 FROM generate_series(1,300)i CROSS JOIN (VALUES ('set-a'),('set-b')) s(channel)`);
    const results = await Promise.all(['set-a','set-b'].map(channel_id => settleStreamerCardDeletion({ channel_id } as any)));
    expect(results.map(r => r.cards_removed)).toEqual([300,300]);
    const [balances] = await client.unsafe(`SELECT COUNT(*)::int AS correct FROM users WHERE id LIKE 'shared%'
      AND ticket_fragments = 0 AND bonus_free_draw_tickets = 2`);
    expect(balances.correct).toBe(300);
  });
  it('rolls back every reward and audit if one target card cannot be removed', async () => {
    await client.unsafe("INSERT INTO users(id,username) VALUES ('guarded','guarded')");
    await client.unsafe("INSERT INTO streamers(channel_id,name) VALUES ('guarded','guarded')");
    await client.unsafe("INSERT INTO user_cards(user_id,channel_id,serial_number) VALUES ('guarded','guarded',1),('guarded','guarded',2)");
    await client.unsafe(`CREATE FUNCTION skip_guarded_card() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RETURN NULL; END $$;
      CREATE TRIGGER skip_guarded_card BEFORE DELETE ON user_cards FOR EACH ROW
        WHEN (OLD.channel_id = 'guarded' AND OLD.serial_number = 2) EXECUTE FUNCTION skip_guarded_card()`);
    await expect(settleStreamerCardDeletion({ channel_id:'guarded' } as any, { preventReregistration:true }))
      .rejects.toThrow('CARD_SETTLEMENT_MISMATCH');
    expect(await client.unsafe(`SELECT
      (SELECT COUNT(*)::int FROM user_cards WHERE channel_id='guarded') AS cards,
      (SELECT COUNT(*)::int FROM asset_event_logs WHERE channel_id='guarded') AS events,
      (SELECT COUNT(*)::int FROM streamer_registration_blocks WHERE channel_id='guarded') AS blocks,
      ticket_fragments, bonus_free_draw_tickets FROM users WHERE id='guarded'`))
      .toEqual([{ cards:2, events:0, blocks:0, ticket_fragments:0, bonus_free_draw_tickets:0 }]);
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
  }, 60_000);
  afterAll(async () => {
    if(pool) await pool.end();
    if(admin) { await admin.query(`DROP DATABASE ${name}`); await admin.end(); }
  }, 60_000);
  it('serializes sticker use across cards and returns copies after deletion', verifyStickers);
  it('sells exact eligible cards across chunks and rolls back a late shortage', async () => {
    const queriesBefore = getMysqlQueryStats().totalQueries;
    await verifyBulkSale(state.db!, new MysqlUserCardRepository());
    // Includes setup, first-use schema checks, a failed sale, a success, a replay and audit reads.
    expect(getMysqlQueryStats().totalQueries - queriesBefore).toBeLessThan(100);
  });
  it('applies concurrent sale retries and star-based forced compensation once', async () => {
    const repo = new MysqlUserCardRepository();
    const item = [{channelId:'channel',star:0,count:1}];
    const [a,b] = await Promise.all([repo.sellCardsAtomic('holder','retry',item),repo.sellCardsAtomic('holder','retry',item)]);
    expect(a).toEqual({fragments_earned:1,tickets_granted:1,ticket_fragments:0});
    expect(a).toEqual(b);
    const snapshot = {channel_id:'channel',name:'channel',lifecycle_id:'life'} as any;
    const itemId = (await state.db!.run("INSERT INTO shop_items(type,name,price) VALUES ('border','frame',0)")).insertId;
    await state.db!.run("UPDATE user_cards SET border_item_id=?, is_locked=1 WHERE channel_id='channel' AND serial_number=3", itemId);
    expect(await settleStreamerCardDeletion(snapshot,{preventReregistration:true,blockedBy:'channel'}))
      .toMatchObject({cards_removed:2,total_fragments_earned:7,total_free_draw_tickets_granted:2});
    expect(await repo.sellCardsAtomic('holder','retry',item)).toEqual(a);
    expect(await state.db!.get("SELECT ticket_fragments,bonus_free_draw_tickets FROM users WHERE id='holder'"))
      .toEqual({ticket_fragments:1,bonus_free_draw_tickets:3});
    expect(await state.db!.get("SELECT item_id, star, serial_number FROM asset_event_logs WHERE channel_id='channel' AND asset_type='cosmetic' AND action='delete'"))
      .toEqual({item_id:itemId, star:null, serial_number:null});
  });
});

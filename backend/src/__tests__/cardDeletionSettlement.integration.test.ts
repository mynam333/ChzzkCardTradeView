import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { __setSqliteDbForTest } from '../services/db';
import { initRepositories, streamerRepository, userCardRepository } from '../repositories';
import { settleStreamerCardDeletion } from '../services/cardDeletionSettlement';
import { deleteOwnStreamerCard } from '../controllers/streamerController';
import { addUserImageBlind } from '../services/userImageBlindService';
import { reportStreamerCard } from '../controllers/reportController';
import { drawCard, drawCards, pickUniformStreamer } from '../controllers/playController';
import { verifyBulkSale } from './fixtures/bulkSale';

vi.mock('../controllers/pushController', () => ({
  sendPushToUser: vi.fn().mockResolvedValue(undefined), sendPushToAdmins: vi.fn().mockResolvedValue(undefined)
}));
vi.mock('../services/notificationDelivery', () => ({ createRealtimeNotification: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../services/achievementService', () => ({ recordAchievementEvent: vi.fn().mockResolvedValue(undefined) }));

let db: Database.Database;
beforeEach(() => {
  db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '../../../init-db.sql'), 'utf8'));
  db.pragma('foreign_keys = ON');
  __setSqliteDbForTest(db);
  initRepositories();
  db.prepare("INSERT INTO users(id,username,point) VALUES (?, ?, 100000)").run('channel','owner');
  db.prepare("INSERT INTO users(id,username,point) VALUES (?, ?, 100000)").run('registrar','other');
  db.prepare("INSERT INTO streamers(channel_id,name,logo_url,registered_by) VALUES ('channel','owner','profile-url','registrar')").run();
});
afterEach(() => { vi.restoreAllMocks(); __setSqliteDbForTest(null); db?.close(); });

function card(owner: string, serial: number, star = 0, locked = false) {
  db.prepare("INSERT INTO user_cards(user_id,channel_id,serial_number,star,is_locked) VALUES (?,'channel',?,?,?)")
    .run(owner,serial,star,Number(locked));
}
function balance(userId: string) {
  return db.prepare('SELECT ticket_fragments, bonus_free_draw_tickets, point FROM users WHERE id = ?').get(userId);
}
function response() {
  const res: any = { status: (n: number) => { res.code = n; return res; }, json: (data: unknown) => { res.data = data; return res; } };
  return res;
}

describe('Lite sale settlement', () => {
  it('logs exact cards in bulk and releases the temporary selection after rollback or replay', async () => {
    const prepared = vi.spyOn(db, 'prepare');
    await verifyBulkSale({
      run: sql => db.prepare(sql).run(),
      all: sql => db.prepare(sql).all()
    }, userCardRepository);
    const cardLogInserts = prepared.mock.calls.filter(([sql]) => /INSERT(?: OR IGNORE)? INTO asset_event_logs/i.test(sql));
    expect(cardLogInserts).toHaveLength(1);
    expect(db.prepare("SELECT name FROM sqlite_temp_master WHERE name='card_sale_picks'").all()).toEqual([]);
  });
  it.each([[0, 3, 1, 0], [1, 3, 1, 1], [2, 4, 2, 0], [2, 3, 1, 2]])(
    'carries %i plus %i cards into %i tickets with %i remaining', async (before, count, tickets, left) => {
      db.prepare("UPDATE users SET ticket_fragments = ?, bonus_free_draw_tickets = 99 WHERE id = 'registrar'").run(before);
      for (let i=0; i<count+2; i++) card('registrar', i+1, 4);
      const selection = [{ channelId: 'channel', star: 4, count }];
      const result = await userCardRepository.sellCardsAtomic('registrar', 'req', selection);
      expect(result).toEqual({ fragments_earned: count, tickets_granted: tickets, ticket_fragments: left });
      expect(await userCardRepository.sellCardsAtomic('registrar', 'req', selection)).toEqual(result);
      expect(balance('registrar')).toEqual({ ticket_fragments: left, bonus_free_draw_tickets: 99+tickets, point: 100000 });
      expect(db.prepare('SELECT COUNT(*) AS n FROM user_cards').get()).toEqual({ n: 2 });
      await expect(userCardRepository.sellCardsAtomic('registrar', 'req', [{ ...selection[0],count:1 }])).rejects.toThrow('REQUEST_ID_CONFLICT');
    });
  it('rolls back a multi-group shortage and protects locked and equipped cards', async () => {
    card('registrar',1); card('registrar',2,1,true); card('registrar',3,1);
    db.exec("INSERT INTO shop_items(type,name,price) VALUES ('border','item',0)");
    db.exec("UPDATE user_cards SET border_item_id=(SELECT MAX(id) FROM shop_items) WHERE serial_number=3");
    await expect(userCardRepository.sellCardsAtomic('registrar','short',[
      { channelId:'channel',star:0,count:1 }, { channelId:'channel',star:1,count:1 }
    ])).rejects.toThrow('CARD_SHORTAGE');
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_cards').get()).toEqual({ n:3 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_sale_receipts').get()).toEqual({ n:0 });
  });
});

describe('Lite channel deletion and reports', () => {
  it('checks authenticated channel identity, reconciles every holder and distinguishes registrations', async () => {
    const original = (await streamerRepository.findById('channel'))!;
    card('registrar',1); card('registrar',2,0,true); card('registrar',3,3); card('channel',4,5);
    const denied = response();
    await deleteOwnStreamerCard({ user:{id:'registrar'},body:{channel_id:'channel'} } as any, denied);
    expect(denied.code).toBe(403);
    const self = response();
    await deleteOwnStreamerCard({ user:{id:'channel'},body:{ lifecycle_id: original.lifecycle_id } } as any,self);
    expect(self.code).toBe(200);
    expect(self.data).toMatchObject({ cards_removed:4,total_fragments_earned:12,total_free_draw_tickets_granted:4 });
    expect(balance('registrar')).toEqual({ ticket_fragments:0,bonus_free_draw_tickets:2,point:100000 });
    expect((await settleStreamerCardDeletion(original)).already_settled).toBe(true);
    const { lifecycle_id, ...fresh } = original;
    await expect(streamerRepository.save(fresh)).rejects.toThrow('STREAMER_REGISTRATION_BLOCKED');
    await streamerRepository.save({...fresh, registered_by:'channel'});
    card('registrar',5,1);
    await expect(settleStreamerCardDeletion(original)).rejects.toThrow('STREAMER_LIFECYCLE_CHANGED');
    const current = (await streamerRepository.findById('channel'))!;
    expect((await settleStreamerCardDeletion(current)).total_fragments_earned).toBe(2);
    expect(balance('registrar')).toMatchObject({ ticket_fragments:2,bonus_free_draw_tickets:2 });
  });
  it('records the locked card and each equipped item with its original audit identity', async () => {
    card('registrar', 17, 4, true);
    const frame = Number(db.prepare("INSERT INTO shop_items(type,name,price) VALUES ('border','frame',0)").run().lastInsertRowid);
    const effect = Number(db.prepare("INSERT INTO shop_items(type,name,price) VALUES ('name_effect','effect',0)").run().lastInsertRowid);
    db.prepare('UPDATE user_cards SET border_item_id=?, name_effect_item_id=?').run(frame, effect);
    const { id } = db.prepare('SELECT id FROM user_cards').get() as { id:number };
    const original = (await streamerRepository.findById('channel'))!;
    const result = await settleStreamerCardDeletion(original);
    expect(result).toMatchObject({ cards_removed:1, total_fragments_earned:5 });
    const events = db.prepare(`SELECT event_key, item_id, serial_number, star, metadata FROM asset_event_logs
      WHERE source_type='admin_streamer_delete' AND user_id='registrar' AND card_id=? ORDER BY id`).all(id);
    const key = `streamer-card-delete:channel:card:${id}`;
    const metadata = JSON.stringify({ settlement_key:original.lifecycle_id });
    expect(events).toEqual([
      { event_key:key, item_id:null, serial_number:17, star:4, metadata },
      { event_key:key + ':cosmetic:' + frame, item_id:frame, serial_number:null, star:null, metadata },
      { event_key:key + ':cosmetic:' + effect, item_id:effect, serial_number:null, star:null, metadata }
    ]);
  });
  it('rolls back compensation, registration block, card and cosmetic events on failure', async () => {
    card('registrar',1,5,true);
    db.exec("CREATE TRIGGER stop_delete BEFORE DELETE ON streamers BEGIN SELECT RAISE(ABORT,'forced rollback'); END;");
    await expect(settleStreamerCardDeletion((await streamerRepository.findById('channel'))!, { preventReregistration:true }))
      .rejects.toThrow('forced rollback');
    expect(balance('registrar')).toMatchObject({ ticket_fragments:0,bonus_free_draw_tickets:0 });
    for(const name of ['asset_event_logs','streamer_registration_blocks']) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get()).toEqual({ n:0 });
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_cards').get()).toEqual({ n:1 });
  });
  it('accepts displayed or inherited custom images, rejects profile fallback and never upgrades a report into deletion', async () => {
    async function report(star: number) {
      const res=response();
      await reportStreamerCard({user:{id:'channel'},params:{channel_id:'channel'},body:{star,reason:'[본인 카드 삭제 요청]'}} as any,res);
      return res;
    }
    expect((await report(5)).code).toBe(400);
    db.prepare('UPDATE streamers SET custom_image_url_2=? WHERE channel_id=?').run('https://example.org/custom','channel');
    expect((await report(1)).code).toBe(400);
    expect((await report(2)).code).toBe(201);
    expect((await report(5)).data.report.reported_image_url).toBe('https://example.org/custom');
    expect((await report(5)).code).toBe(409);
    db.prepare("UPDATE streamers SET is_image_banned=1 WHERE channel_id='channel'").run();
    expect((await report(3)).code).toBe(400);
    db.prepare("UPDATE streamers SET is_image_banned=0 WHERE channel_id='channel'").run();
    await addUserImageBlind('channel','https://example.org/custom');
    expect((await report(3)).code).toBe(400);
    expect(await streamerRepository.findById('channel')).toBeTruthy();
  });
});

describe('Lite draw pool', () => {
  it('assigns equal index intervals and handles zero and one candidate', () => {
    expect(pickUniformStreamer([],()=>0)).toBeUndefined();
    expect(pickUniformStreamer(['a'],()=>0.9999)).toBe('a');
    expect([0,.2499,.25,.4999,.5,.7499,.75,.9999].map(x => pickUniformStreamer(['a','b','c','d'],()=>x)))
      .toEqual(['a','a','b','b','c','c','d','d']);
  });
  it('keeps balances on a stale channel then uses reset, bonus and points in the same multi-draw', async () => {
    db.exec("UPDATE users SET free_draw_tickets=1,bonus_free_draw_tickets=1,last_free_draw='2099-01-01'");
    const stale=await userCardRepository.drawAtomic('registrar','retired',10000,new Date().toISOString(),new Date().toISOString(),1,24);
    expect(stale.reason).toBe('CHANNEL_NOT_FOUND');
    expect(balance('registrar')).toMatchObject({point:100000,bonus_free_draw_tickets:1});
    const registered=(await streamerRepository.findById('channel'))!;
    vi.spyOn(streamerRepository,'findAll').mockResolvedValue([{...registered,channel_id:'retired'},registered]);
    vi.spyOn(Math,'random').mockReturnValue(0);
    const single=response();
    await drawCard({user:{id:'registrar'}} as any,single);
    expect(single.data).toMatchObject({ free_draw_source:'reset',card:{channel_id:'channel'} });
    const multi=response();
    await drawCards({user:{id:'registrar'},body:{count:10}} as any,multi);
    expect(multi.data).toMatchObject({count:10,free_count:1,paid_count:9,points_left:10000});
  });
});

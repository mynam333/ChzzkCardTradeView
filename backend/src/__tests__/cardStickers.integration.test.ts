import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { __setSqliteDbForTest } from '../services/db';
import { initRepositories } from '../repositories';
import { buyItem } from '../services/shopService';
import { getStickerDrawer, getStickersByCard, saveCardStickers } from '../services/cardStickers';
import { getUserCards, getUserProfile } from '../controllers/playController';
import { updateCardStickers } from '../controllers/cardStickersController';
import { claimCoupon, createCoupon } from '../controllers/couponController';
import { createAchievement, claimAchievementReward, evaluateUserAchievements } from '../services/achievementService';

const art = '/uploads/stickers/' + 'a'.repeat(64) + '.webp';
const sheet = {
  stickers: [
    { id: 'sky', name: '하늘', image_url: art, effect: 'hologram', animated: true },
    { id: 'star', name: '별', image_url: art, effect: 'stardust' }
  ]
};
const sky = { item_id: 74, sticker_id: 'sky', copy_no: 1, x: 14.5, y: 88.75, size: 34, rotation: -98 };
const star = { ...sky, sticker_id: 'star' };
const response = () => ({
  statusCode: 0, body: null as any,
  set() { return this; },
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; }
});

describe('Sticker ownership and placement', () => {
  let db: Database.Database;
  beforeEach(async () => {
    db = new Database(':memory:');
    db.exec(readFileSync(path.join(__dirname, '../../../init-db.sql'), 'utf8'));
    db.pragma('foreign_keys = ON');
    __setSqliteDbForTest(db);
    initRepositories();
    db.exec(`
      INSERT INTO users(id,username,point) VALUES ('owner','Owner',1000), ('other','Other',50);
      INSERT INTO streamers(channel_id,name) VALUES ('channel','Channel');
      INSERT INTO user_cards(id,user_id,channel_id,serial_number) VALUES
        (1,'owner','channel',1), (2,'owner','channel',2), (3,'other','channel',3);
    `);
    db.prepare('INSERT INTO shop_items(id,type,name,price,style_json) VALUES (74,?,?,?,?)')
      .run('sticker_pack', 'Night sky', 200, JSON.stringify(sheet));
    expect(await buyItem('owner', 74)).toMatchObject({ ok: true });
  });
  afterEach(() => {
    __setSqliteDbForTest(null);
    db.close();
  });

  it('grants one of each per copy, rolls back conflicts and returns stickers on removal or card deletion', async () => {
    expect(await getStickerDrawer('owner')).toEqual({
      packs: [{ item_id: 74, name: 'Night sky', quantity: 1, ...sheet }], used: []
    });
    expect(await saveCardStickers('owner', 1, [sky], [])).toMatchObject({ ok: true });
    expect(await saveCardStickers('owner', 2, [star], [])).toMatchObject({ ok: true });
    const res = response();
    await updateCardStickers({ user: { id: 'owner' }, params: { card_id: '2' },
      body: { stickers: [sky], expected: [star] } } as any, res as any);
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ error: 'STICKER_IN_USE', stickers: [{ ...star, effect: 'stardust' }] });
    const second = { ...sky, copy_no: 2 };
    expect(await saveCardStickers('owner', 2, [second], [star])).toEqual({ ok: false, reason: 'STICKER_NOT_OWNED' });
    expect(await buyItem('owner', 74)).toMatchObject({ ok: true });
    expect(db.prepare("SELECT point FROM users WHERE id='owner'").get()).toEqual({ point: 600 });
    db.exec('UPDATE shop_items SET active=0 WHERE id=74');
    expect(await saveCardStickers('owner', 2, [second, star], [star])).toMatchObject({ ok: true });
    expect((await getStickerDrawer('owner')).used).toHaveLength(3);
    expect(await saveCardStickers('owner', 1, [], [sky])).toEqual({ ok: true, stickers: [] });
    expect(await saveCardStickers('owner', 2, [sky, second], [second, star])).toMatchObject({ ok: true });
    db.exec('DELETE FROM user_cards WHERE id=2');
    expect((await getStickerDrawer('owner')).used).toEqual([]);
    expect(await saveCardStickers('owner', 1, [sky, second], [])).toMatchObject({ ok: true });
  });

  it('rejects unauthorized edits, unknown stickers, invalid coordinates, duplicate copies, and stale layouts', async () => {
    expect(await saveCardStickers('owner', 3, [sky], [])).toEqual({ ok: false, reason: 'CARD_NOT_FOUND' });
    expect(await saveCardStickers('other', 3, [sky], [])).toEqual({ ok: false, reason: 'STICKER_NOT_OWNED' });
    expect(await saveCardStickers('owner', 1, [{ ...sky, sticker_id: 'missing' }], [])).toEqual({ ok: false, reason: 'STICKER_NOT_OWNED' });
    for (const invalid of [[sky, sky], [{ ...sky, x: -1 }], [{ ...sky, y: Infinity }],
      [{ ...sky, size: 81 }], [{ ...sky, rotation: 182 }], [{ ...sky, copy_no: 0 }], Array(25).fill(sky)]) {
      expect(await saveCardStickers('owner', 1, invalid, [])).toEqual({ ok: false, reason: 'INVALID_LAYOUT' });
    }
    const saved = await saveCardStickers('owner', 1, [{ ...sky, image_url: 'forged', effect: 'forged' }], []);
    expect(saved).toMatchObject({ ok: true, stickers: [{ ...sky, image_url: art, effect: 'hologram', animated: true }] });
    expect(await saveCardStickers('owner', 1, [sky], [])).toEqual(saved);
    expect(await saveCardStickers('owner', 1, [], [])).toEqual({ ok: false, reason: 'STALE_LAYOUT' });
    expect((await getStickersByCard('owner')).get(1)).toMatchObject([sky]);
  });

  it('redeems sticker packs once per user and adds usable copies to a purchased pack', async () => {
    const code = 'NIGHT-SKY';
    const reward = { type: 'cosmetic', item_id: 74, quantity: 2 };
    const created = response();
    await createCoupon({ body: { code, coupon_type: 'multi', rewards: [reward] } } as any, created as any);
    expect(created.statusCode).toBe(201);
    expect(created.body.rewards).toMatchObject([reward]);

    const redeem = async (id: string) => {
      const res = response();
      await claimCoupon({ user: { id }, body: { code } } as any, res as any);
      return res;
    };
    const claimed = await redeem('owner');
    expect(claimed.statusCode).toBe(200);
    expect(claimed.body).toMatchObject({ reward_type: 'cosmetic', rewards: [reward], new_points: 800 });
    expect((await redeem('owner')).statusCode).toBe(409);
    expect((await getStickerDrawer('owner')).packs).toEqual([{ item_id: 74, name: 'Night sky', quantity: 3, ...sheet }]);
    expect(await saveCardStickers('owner', 1, [sky, { ...sky, copy_no: 2 }, { ...sky, copy_no: 3 }], []))
      .toMatchObject({ ok: true });

    expect((await redeem('other')).statusCode).toBe(200);
    expect((await getStickerDrawer('other')).packs).toMatchObject([{ item_id: 74, quantity: 2 }]);
    expect(db.prepare('SELECT used_count FROM coupons WHERE code = ?').get(code)).toEqual({ used_count: 2 });
  });

  it('removes revoked reward stickers while retaining purchased copies on locked cards', async () => {
    const reward = await createAchievement({
      code: 'sticker_reward', name: 'Reward', category: 'collection',
      criteria_json: { type: 'stat', metric: 'inventory.card_count', target: 2 },
      rewards_json: [{ type: 'cosmetic', item_id: 74, quantity: 1, revoke_when_unmet: true }]
    }, null);
    if (!reward.ok) throw new Error(reward.message);
    await evaluateUserAchievements('owner');
    expect(await claimAchievementReward('owner', reward.achievement.id)).toMatchObject({ ok: true });
    db.exec('UPDATE user_cards SET is_locked=1 WHERE id=1');
    expect(await saveCardStickers('owner', 1, [{ ...sky, copy_no: 2 }, sky], [])).toMatchObject({ ok: true });
    db.exec('DELETE FROM user_cards WHERE id=2');
    await evaluateUserAchievements('owner');
    expect((await getStickerDrawer('owner')).used).toEqual([{ card_id: 1, item_id: 74, sticker_id: 'sky', copy_no: 1 }]);
    expect(await saveCardStickers('owner', 1, [], [sky])).toEqual({ ok: true, stickers: [] });
  });

  it('keeps layer order in legacy inventory, compact inventory, and the visible representative card', async () => {
    const original = [star, sky];
    expect(await saveCardStickers('owner', 1, original, [])).toMatchObject({ ok: true });
    for (const format of ['legacy', 'compact']) {
      const res = response();
      await getUserCards({ user: { id: 'owner' }, query: { format } } as any, res as any);
      expect(res.statusCode).toBe(200);
      const cards = format === 'compact' ? res.body.cards : res.body;
      expect(cards.find((c: any) => c.id === 1).stickers).toMatchObject(original);
      expect(cards.find((c: any) => c.id === 2).stickers).toBeUndefined();
    }
    const profile = response();
    await getUserProfile({ params: { user_id: 'owner' } } as any, profile as any);
    expect(profile.body.representative_card.stickers).toMatchObject(original);
    const save = response();
    await updateCardStickers({ user: { id: 'owner' }, params: { card_id: '1' },
      body: { stickers: [star], expected: original } } as any, save as any);
    expect(save.statusCode).toBe(200);
    await getUserProfile({ params: { user_id: 'owner' } } as any, profile as any);
    expect(profile.body.representative_card.stickers).toMatchObject([star]);
    expect(await getStickersByCard('other')).toEqual(new Map());
  });
});

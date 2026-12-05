import { getMysqlDb } from '../../services/db';
import { recordMysqlPointLedger } from '../../services/pointLedger';
import { recordMysqlAssetEvent } from '../../services/assetEventLog';
import { ICouponRepository, Coupon, CouponRedeemResult } from '../interfaces';
import { couponToRewards, parseCouponRewards, rewardsToJson } from '../../utils/couponRewards';

export class MysqlCouponRepository implements ICouponRepository {
  private getDb() {
    return getMysqlDb();
  }

  private async nextSerialNumber(
    tx: { run: (...args: any[]) => Promise<any>; get: <T = any>(sql: string, ...args: any[]) => Promise<T | undefined> },
    channelId: string
  ): Promise<number> {
    await tx.run(
      `INSERT INTO user_card_serials (channel_id, last_serial)
       SELECT ?, COALESCE(MAX(serial_number), 0) + 1
         FROM user_cards
        WHERE channel_id = ?
       ON DUPLICATE KEY UPDATE last_serial = GREATEST(last_serial + 1, VALUES(last_serial))`,
      channelId,
      channelId
    );
    const row = await tx.get<{ last_serial: number }>('SELECT last_serial FROM user_card_serials WHERE channel_id = ?', channelId);
    return Number(row?.last_serial || 1);
  }

  private mapCoupon(row: any): Coupon {
    return {
      id: row.id,
      code: row.code,
      coupon_type: row.coupon_type as 'single' | 'multi',
      reward_type: (row.reward_type || 'point') as Coupon['reward_type'],
      points: Number(row.points || 0),
      reward_channel_id: row.reward_channel_id ?? null,
      reward_item_id: row.reward_item_id ?? null,
      reward_quantity: Number(row.reward_quantity || 0),
      rewards: parseCouponRewards(row.rewards),
      max_uses: Number(row.max_uses || 0),
      used_count: Number(row.used_count || 0),
      expires_at: row.expires_at,
      created_at: row.created_at
    };
  }

  async findByCode(code: string): Promise<Coupon | null> {
    const row = await this.getDb().get('SELECT * FROM coupons WHERE LOWER(code) = LOWER(?)', code);
    return row ? this.mapCoupon(row) : null;
  }

  async create(coupon: Coupon): Promise<Coupon> {
    const rewards = couponToRewards(coupon);
    const result = await this.getDb().run(
      `INSERT INTO coupons (code, coupon_type, reward_type, points, reward_channel_id, reward_item_id, reward_quantity, rewards, max_uses, used_count, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      coupon.code,
      coupon.coupon_type,
      coupon.reward_type,
      coupon.points,
      coupon.reward_channel_id,
      coupon.reward_item_id ?? null,
      coupon.reward_quantity,
      rewardsToJson(rewards),
      coupon.max_uses,
      coupon.used_count,
      coupon.expires_at
    );
    coupon.id = Number(result.insertId);
    return coupon;
  }

  async expire(couponId: number): Promise<string | null> {
    return this.getDb().transaction(async (tx) => {
      const row = await tx.get('SELECT expires_at FROM coupons WHERE id = ? FOR UPDATE', couponId);
      if (!row) return null;
      const now = new Date();
      if (row.expires_at && new Date(row.expires_at).getTime() <= now.getTime()) {
        return new Date(row.expires_at).toISOString();
      }
      const expiresAt = now.toISOString();
      await tx.run('UPDATE coupons SET expires_at = ? WHERE id = ?', expiresAt, couponId);
      return expiresAt;
    });
  }

  async incrementUsedCount(couponId: number): Promise<void> {
    await this.getDb().run('UPDATE coupons SET used_count = used_count + 1 WHERE id = ?', couponId);
  }

  async findAll(): Promise<Coupon[]> {
    const rows = await this.getDb().all('SELECT * FROM coupons ORDER BY id DESC');
    return rows.map((row) => this.mapCoupon(row));
  }

  async checkCouponRedeemed(couponId: number, userId: string): Promise<boolean> {
    const row = await this.getDb().get('SELECT 1 FROM coupon_logs WHERE coupon_id = ? AND user_id = ?', couponId, userId);
    return !!row;
  }

  async logCouponRedeem(couponId: number, userId: string): Promise<boolean> {
    const result = await this.getDb().run(
      'INSERT IGNORE INTO coupon_logs (coupon_id, user_id) VALUES (?, ?)',
      couponId,
      userId
    );
    return Number(result.changes || result.affectedRows || 0) > 0;
  }

  async redeemAtomic(couponId: number, userId: string): Promise<CouponRedeemResult> {
    return this.getDb().transaction(async (tx) => {
      const couponRow = await tx.get('SELECT * FROM coupons WHERE id = ? FOR UPDATE', couponId);
      if (!couponRow) return { ok: false, reason: 'NOT_FOUND' };
      const coupon = this.mapCoupon(couponRow);
      if (coupon.expires_at && new Date(coupon.expires_at).getTime() <= Date.now()) return { ok: false, reason: 'EXPIRED' };
      if (coupon.coupon_type === 'single' && coupon.used_count >= coupon.max_uses) return { ok: false, reason: 'SOLD_OUT' };
      const rewards = couponToRewards(coupon);
      if (rewards.length === 0) return { ok: false, reason: 'INVALID_REWARD' };
      for (const reward of rewards) {
        const quantity = Number(reward.quantity || 0);
        if (reward.type === 'point' && Number(reward.points || 0) <= 0) return { ok: false, reason: 'INVALID_REWARD' };
        if (reward.type === 'card' && (!reward.channel_id || quantity <= 0)) return { ok: false, reason: 'INVALID_REWARD' };
        if (reward.type === 'cosmetic' && (!reward.item_id || quantity <= 0)) return { ok: false, reason: 'INVALID_REWARD' };
        if (reward.type === 'title' && !reward.title_id) return { ok: false, reason: 'INVALID_REWARD' };
        if ((reward.type === 'minigame_ticket' || reward.type === 'free_draw_ticket') && quantity <= 0) {
          return { ok: false, reason: 'INVALID_REWARD' };
        }
      }

      const logResult = await tx.run(
        'INSERT IGNORE INTO coupon_logs (coupon_id, user_id) VALUES (?, ?)',
        couponId,
        userId
      );
      if (Number(logResult.changes || logResult.affectedRows || 0) === 0) {
        return { ok: false, reason: 'DUPLICATE' };
      }

      await tx.run('UPDATE coupons SET used_count = used_count + 1 WHERE id = ?', couponId);

      let pointsAdded = 0;
      for (const reward of rewards) {
        if (reward.type === 'point') {
          const points = Number(reward.points || 0);
          await tx.run('UPDATE users SET point = point + ? WHERE id = ?', points, userId);
          pointsAdded += points;
          await recordMysqlPointLedger(tx, {
            userId,
            amount: points,
            sourceType: 'coupon',
            sourceId: couponId,
            reason: 'coupon_redeem',
            description: `쿠폰 ${coupon.code} 사용 보상`,
            metadata: { coupon_id: couponId, coupon_code: coupon.code }
          });
        } else if (reward.type === 'card') {
          const quantity = Number(reward.quantity || 0);
          for (let i = 0; i < quantity; i++) {
            const serialNumber = await this.nextSerialNumber(tx, reward.channel_id as string);
            const result = await tx.run('INSERT INTO user_cards (user_id, channel_id, serial_number, star) VALUES (?, ?, ?, 0)', userId, reward.channel_id, serialNumber);
            await recordMysqlAssetEvent(tx, {
              userId,
              assetType: 'card',
              action: 'add',
              quantity: 1,
              sourceType: 'coupon',
              sourceId: couponId,
              reason: 'coupon_card_reward',
              description: `쿠폰 ${coupon.code} 카드 보상`,
              cardId: Number(result.insertId),
              channelId: reward.channel_id,
              serialNumber,
              star: 0,
              metadata: { coupon_id: couponId, coupon_code: coupon.code, reward_quantity: quantity }
            });
          }
        } else if (reward.type === 'cosmetic') {
          await tx.run(`
            INSERT INTO user_cosmetics (user_id, item_id, quantity) VALUES (?, ?, ?)
            ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity)
          `, userId, reward.item_id, Number(reward.quantity || 0));
          await recordMysqlAssetEvent(tx, {
            userId,
            assetType: 'cosmetic',
            action: 'add',
            quantity: Number(reward.quantity || 0),
            sourceType: 'coupon',
            sourceId: couponId,
            reason: 'coupon_cosmetic_reward',
            description: `쿠폰 ${coupon.code} 코스메틱 보상`,
            itemId: Number(reward.item_id),
            metadata: { coupon_id: couponId, coupon_code: coupon.code }
          });
        } else if (reward.type === 'minigame_ticket') {
          const now = new Date().toISOString();
          await tx.run(`
            INSERT INTO user_minigame_tickets (user_id, current_tickets, bonus_tickets, last_charged_at, updated_at)
            VALUES (?, 5, ?, ?, ?)
            ON DUPLICATE KEY UPDATE bonus_tickets = bonus_tickets + VALUES(bonus_tickets), updated_at = VALUES(updated_at)
          `, userId, Number(reward.quantity || 0), now, now);
          await recordMysqlAssetEvent(tx, {
            userId,
            assetType: 'ticket',
            action: 'add',
            quantity: Number(reward.quantity || 0),
            sourceType: 'coupon',
            sourceId: couponId,
            reason: 'coupon_minigame_ticket_reward',
            description: `쿠폰 ${coupon.code} 미니게임 티켓 보상`,
            itemType: 'minigame_ticket',
            metadata: { coupon_id: couponId, coupon_code: coupon.code }
          });
        } else if (reward.type === 'free_draw_ticket') {
          const quantity = Number(reward.quantity || 0);
          await tx.run('UPDATE users SET bonus_free_draw_tickets = COALESCE(bonus_free_draw_tickets, 0) + ? WHERE id = ?', quantity, userId);
          await recordMysqlAssetEvent(tx, {
            userId,
            assetType: 'ticket',
            action: 'add',
            quantity,
            sourceType: 'coupon',
            sourceId: couponId,
            reason: 'coupon_free_draw_ticket_reward',
            description: `쿠폰 ${coupon.code} 추가 무료 소환 티켓 보상`,
            itemType: 'free_draw_ticket',
            metadata: { coupon_id: couponId, coupon_code: coupon.code }
          });
        } else if (reward.type === 'title') {
          const result = await tx.run('INSERT IGNORE INTO user_titles (user_id, title_id, grant_source) VALUES (?, ?, ?)', userId, reward.title_id, 'coupon');
          if (Number(result.changes || result.affectedRows || 0) > 0) {
            await recordMysqlAssetEvent(tx, {
              userId,
              assetType: 'title',
              action: 'add',
              quantity: 1,
              sourceType: 'coupon',
              sourceId: couponId,
              reason: 'coupon_title_reward',
              description: `쿠폰 ${coupon.code} 칭호 보상`,
              itemId: Number(reward.title_id),
              metadata: { coupon_id: couponId, coupon_code: coupon.code }
            });
          }
        }
      }

      const updated = await tx.get('SELECT point FROM users WHERE id = ?', userId);
      return { ok: true, reason: 'OK', reward_type: rewards[0]?.type, points_added: pointsAdded, new_points: updated?.point ?? pointsAdded, rewards };
    });
  }
}

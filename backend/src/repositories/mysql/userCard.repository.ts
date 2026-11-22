import { getMysqlDb, getSqlDialect } from '../../services/db';
import { recordMysqlPointLedger } from '../../services/pointLedger';
import { recordMysqlAssetEvent, recordMysqlAssetEvents } from '../../services/assetEventLog';
import { IUserCardRepository, UserCardBulkSetting, UserCardBulkSettingUpdate } from '../interfaces';
import { formatUploadUrl } from '../../services/imageService';
import { parseMysqlDateTimeMs, toSqlDateTime } from './dateUtils';

export class MysqlUserCardRepository implements IUserCardRepository {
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

  async create(card: any): Promise<any> {
    const result = await this.getDb().run(
      'INSERT INTO user_cards (user_id, channel_id, serial_number, star) VALUES (?, ?, ?, ?)',
      card.user_id, card.channel_id, card.serial_number, card.star ?? 0
    );
    card.id = Number(result.insertId);
    return card;
  }

  async drawAtomic(
    userId: string,
    channelId: string,
    drawCost: number,
    _nowIso: string,
    segmentStartIso: string | null,
    maxFreeTickets: number,
    intervalHours: number
  ): Promise<{
    ok: boolean;
    reason: string;
    card?: any;
    is_free?: boolean;
    free_draw_source?: 'unlimited' | 'reset' | 'bonus' | 'point';
    points_left?: number;
    free_draw_tickets_left?: number;
    bonus_free_draw_tickets_left?: number;
  }> {
    const safeMaxFreeTickets = Math.max(1, Math.floor(maxFreeTickets || 1));
    return this.getDb().transaction(async (tx) => {
      const user = await tx.get('SELECT id, point, last_free_draw, free_draw_tickets, bonus_free_draw_tickets FROM users WHERE id = ? FOR UPDATE', userId);
      if (!user) return { ok: false, reason: 'USER_NOT_FOUND' };

      let nextPoint = Number(user.point || 0);
      let nextFreeTickets = Number(user.free_draw_tickets || 0);
      let nextBonusTickets = Number(user.bonus_free_draw_tickets || 0);
      let freeDrawSource: 'unlimited' | 'reset' | 'bonus' | 'point' = 'point';

      if (segmentStartIso !== null) {
        const lastFreeDrawMs = parseMysqlDateTimeMs(user.last_free_draw);
        const segmentStartMs = parseMysqlDateTimeMs(segmentStartIso);
        const shouldGrant = !user.last_free_draw || (
          Number.isFinite(lastFreeDrawMs) &&
          Number.isFinite(segmentStartMs) &&
          lastFreeDrawMs < segmentStartMs
        );
        if (shouldGrant) {
          const diffMs = user.last_free_draw && Number.isFinite(lastFreeDrawMs) && Number.isFinite(segmentStartMs)
            ? segmentStartMs - lastFreeDrawMs
            : 0;
          const intervalMs = Math.max(1, Number(intervalHours || 1)) * 60 * 60 * 1000;
          const grantCount = user.last_free_draw ? Math.max(1, Math.floor(diffMs / intervalMs)) : 1;
          nextFreeTickets = Math.min(safeMaxFreeTickets, nextFreeTickets + grantCount);
          const refreshed = await tx.run('UPDATE users SET free_draw_tickets = ?, last_free_draw = ? WHERE id = ?', nextFreeTickets, toSqlDateTime(segmentStartIso, getSqlDialect()), userId);
          if (refreshed.changes !== 1) throw new Error('FREE_TICKET_REFRESH_FAILED');
          if (grantCount > 0) {
            await recordMysqlAssetEvent(tx, {
              userId,
              assetType: 'ticket',
              action: 'add',
              quantity: grantCount,
              sourceType: 'gacha_draw',
              reason: 'free_draw_ticket_refresh',
              description: '무료 소환 티켓 충전',
              metadata: { channel_id: channelId, segment_start: segmentStartIso, max_free_tickets: safeMaxFreeTickets }
            });
          }
        }
      }

      if (nextFreeTickets > 0) {
        nextFreeTickets -= 1;
        freeDrawSource = 'reset';
        const spent = await tx.run('UPDATE users SET free_draw_tickets = ? WHERE id = ? AND free_draw_tickets > 0', nextFreeTickets, userId);
        if (spent.changes !== 1) throw new Error('FREE_TICKET_SPEND_FAILED');
        await recordMysqlAssetEvent(tx, {
          userId,
          assetType: 'ticket',
          action: 'spend',
          quantity: 1,
          sourceType: 'gacha_draw',
          reason: 'free_draw_ticket_spend',
          description: '무료 소환 티켓 사용',
          metadata: { channel_id: channelId, tickets_left: nextFreeTickets }
        });
      } else if (nextBonusTickets > 0) {
        nextBonusTickets -= 1;
        freeDrawSource = 'bonus';
        const spent = await tx.run('UPDATE users SET bonus_free_draw_tickets = ? WHERE id = ? AND bonus_free_draw_tickets > 0', nextBonusTickets, userId);
        if (spent.changes !== 1) throw new Error('BONUS_FREE_TICKET_SPEND_FAILED');
        await recordMysqlAssetEvent(tx, {
          userId,
          assetType: 'ticket',
          action: 'spend',
          quantity: 1,
          sourceType: 'gacha_draw',
          reason: 'bonus_free_draw_ticket_spend',
          description: '추가 무료 소환 티켓 사용',
          metadata: { channel_id: channelId, bonus_tickets_left: nextBonusTickets }
        });
      } else {
        const deducted = await tx.run('UPDATE users SET point = point - ? WHERE id = ? AND point >= ?', drawCost, userId, drawCost);
        if (deducted.changes === 0) return { ok: false, reason: 'INSUFFICIENT_POINT' };
        nextPoint -= drawCost;
        await recordMysqlPointLedger(tx, {
          userId,
          amount: -drawCost,
          balanceAfter: nextPoint,
          sourceType: 'gacha_draw',
          reason: 'gacha_draw_paid',
          description: '유료 카드 소환 포인트 차감',
          metadata: { channel_id: channelId, draw_cost: drawCost }
        });
      }

      const serialNumber = await this.nextSerialNumber(tx, channelId);
      const result = await tx.run('INSERT INTO user_cards (user_id, channel_id, serial_number, star) VALUES (?, ?, ?, 0)', userId, channelId, serialNumber);
      await recordMysqlAssetEvent(tx, {
        userId,
        assetType: 'card',
        action: 'add',
        quantity: 1,
        sourceType: 'gacha_draw',
        reason: 'gacha_draw_card_add',
        description: '카드 소환 획득',
        cardId: Number(result.insertId),
        channelId,
        serialNumber,
        star: 0,
        metadata: { channel_id: channelId, free_draw_source: freeDrawSource }
      });
      const balance = await tx.get<{ point: number; free_draw_tickets: number; bonus_free_draw_tickets: number }>(
        'SELECT point, free_draw_tickets, bonus_free_draw_tickets FROM users WHERE id = ?',
        userId
      );
      return {
        ok: true,
        reason: 'OK',
        is_free: freeDrawSource !== 'point',
        free_draw_source: freeDrawSource,
        points_left: Number(balance?.point ?? nextPoint),
        free_draw_tickets_left: Number(balance?.free_draw_tickets ?? nextFreeTickets),
        bonus_free_draw_tickets_left: Number(balance?.bonus_free_draw_tickets ?? nextBonusTickets),
        card: { id: Number(result.insertId), user_id: userId, channel_id: channelId, serial_number: serialNumber, star: 0 }
      };
    });
  }

  async fuse(
    userId: string,
    channelId: string,
    star: number,
    materials: { star: number; count: number }[] = [{ star: 0, count: 1 }],
    reservedByStar: Record<string, number> = {}
  ): Promise<{ ok: boolean; reason: string; newStar?: number }> {
    if (star >= 5) return { ok: false, reason: 'MAX_STAR' };
    const normalizedMaterials = materials
      .map((m) => ({ star: Math.floor(Number(m.star)), count: Math.floor(Number(m.count)) }))
      .filter((m) => m.star >= 0 && m.star <= 4 && m.count > 0);
    if (normalizedMaterials.length === 0) return { ok: false, reason: 'INVALID_MATERIALS' };
    const gain = normalizedMaterials.reduce((sum, m) => sum + ((m.star + 1) * m.count), 0);
    const newStar = star + gain;
    if (newStar > 5) return { ok: false, reason: 'EXCEEDS_MAX_STAR' };
    try {
      await this.getDb().transaction(async (tx) => {
        const reservedCount = (st: number) => Math.max(0, Math.floor(Number(reservedByStar[`${channelId}#${st}`] || 0)));
        const selectAvailableIds = async (st: number, count: number, excludeIds: number[] = []) => {
          const rows = await tx.all<{ id: number; serial_number: number; star: number }>(
            `SELECT uc.id, uc.serial_number, COALESCE(uc.star, 0) AS star
               FROM user_cards uc
              WHERE uc.user_id = ? AND uc.channel_id = ? AND COALESCE(uc.star, 0) = ?
                AND COALESCE(uc.is_locked, 0) = 0
                AND NOT EXISTS (SELECT 1 FROM market_listings ml WHERE ml.user_card_id = uc.id AND ml.status = 'PENDING')
              ORDER BY uc.id ASC
              FOR UPDATE`,
            userId, channelId, st
          );
          const excluded = new Set(excludeIds.map((id) => Number(id)));
          return rows
            .slice(reservedCount(st))
            .filter((row) => !excluded.has(Number(row.id)))
            .slice(0, count);
        };

        const [target] = await selectAvailableIds(star, 1);
        if (!target) throw new Error('NO_TARGET');

        const materialRows: { id: number; serial_number: number; star: number }[] = [];
        for (const material of normalizedMaterials) {
          const excludedIds = [target.id, ...materialRows.map((row) => row.id)];
          const rows = await selectAvailableIds(material.star, material.count, excludedIds);
          if (rows.length < material.count) throw new Error('NO_FODDER');
          materialRows.push(...rows.map((row) => ({ id: Number(row.id), serial_number: Number(row.serial_number), star: Number(row.star || 0) })));
        }

        if (materialRows.length === 0) throw new Error('NO_FODDER');
        const materialIds = materialRows.map((row) => row.id);
        const affectedIds = [Number(target.id), ...materialIds];
        const affectedPlaceholders = affectedIds.map(() => '?').join(',');
        const equippedRows = await tx.all<{ id: number; border_item_id: number | null; name_effect_item_id: number | null }>(
          `SELECT id, border_item_id, name_effect_item_id
             FROM user_cards
            WHERE id IN (${affectedPlaceholders})
              AND user_id = ?
            FOR UPDATE`,
          ...affectedIds,
          userId
        );
        for (const row of equippedRows) {
          for (const itemId of [row.border_item_id, row.name_effect_item_id]) {
            if (!itemId) continue;
            await tx.run(`
              INSERT INTO user_cosmetics (user_id, item_id, quantity) VALUES (?, ?, 1)
              ON DUPLICATE KEY UPDATE quantity = quantity + 1
            `, userId, itemId);
            await recordMysqlAssetEvent(tx, {
              userId,
              assetType: 'cosmetic',
              action: 'add',
              quantity: 1,
              sourceType: 'card_fuse',
              sourceId: target.id,
              reason: 'card_fuse_cosmetic_return',
              description: '카드 합성으로 장착 코스메틱 반환',
              cardId: Number(row.id),
              channelId,
              itemId: Number(itemId),
              metadata: { target_card_id: target.id, material_card_ids: materialIds }
            });
          }
        }
        await tx.run(`UPDATE user_cards SET border_item_id = NULL, name_effect_item_id = NULL WHERE id IN (${affectedPlaceholders}) AND user_id = ?`, ...affectedIds, userId);

        const deletePlaceholders = materialIds.map(() => '?').join(',');
        await tx.run('UPDATE user_cards SET star = ? WHERE id = ?', newStar, target.id);
        await tx.run(`DELETE FROM user_cards WHERE id IN (${deletePlaceholders})`, ...materialIds);
        await recordMysqlAssetEvent(tx, {
          userId,
          assetType: 'card',
          action: 'update',
          quantity: 1,
          sourceType: 'card_fuse',
          sourceId: target.id,
          reason: 'card_fuse_upgrade',
          description: '카드 합성 별 등급 상승',
          cardId: Number(target.id),
          channelId,
          serialNumber: Number(target.serial_number),
          star: newStar,
          metadata: { previous_star: star, new_star: newStar, material_card_ids: materialIds }
        });
        await recordMysqlAssetEvents(tx, materialRows.map((row) => ({
          userId,
          assetType: 'card',
          action: 'delete',
          quantity: 1,
          sourceType: 'card_fuse',
          sourceId: target.id,
          reason: 'card_fuse_material_delete',
          description: '카드 합성 재료 소모',
          cardId: row.id,
          channelId,
          serialNumber: row.serial_number,
          star: row.star,
          metadata: { target_card_id: target.id, new_star: newStar }
        })));
      });
      return { ok: true, reason: 'OK', newStar };
    } catch (err: any) {
      return { ok: false, reason: err.message || 'FAILED' };
    }
  }

  private mapCardRow(row: any, borders: Map<string, object>, nameEffects: Map<string, object>): any {
    return {
      id: Number(row.id),
      user_id: row.user_id,
      channel_id: row.channel_id,
      serial_number: row.serial_number,
      star: row.star ?? 0,
      border_item_id: row.border_item_id ?? null,
      name_effect_item_id: row.name_effect_item_id ?? null,
      is_hidden: row.is_hidden === 1 || row.is_hidden === true,
      is_locked: row.is_locked === 1 || row.is_locked === true,
      favorite_order: row.favorite_order ?? null,
      favorite_at: row.favorite_at ?? null,
      border: borders.get(String(row.border_item_id)) ?? null,
      name_effect: nameEffects.get(String(row.name_effect_item_id)) ?? null,
      acquired_at: row.acquired_at,
      streamer: {
        channel_id: row.channel_id,
        name: row.streamer_name,
        logo_url: row.streamer_logo,
        custom_image_url: formatUploadUrl(row.streamer_custom_image),
        custom_images: [
          formatUploadUrl(row.streamer_custom_image) ?? null,
          formatUploadUrl(row.sci1) ?? null,
          formatUploadUrl(row.sci2) ?? null,
          formatUploadUrl(row.sci3) ?? null,
          formatUploadUrl(row.sci4) ?? null,
          formatUploadUrl(row.sci5) ?? null
        ],
        base_value: row.streamer_base_value,
        follower_count: row.streamer_follower,
        is_image_banned: row.streamer_is_image_banned === 1 || row.streamer_is_image_banned === true,
        activity_score: 0,
        is_active: row.streamer_is_active === 1 || row.streamer_is_active === true,
        serial_number: row.streamer_serial || undefined
      }
    };
  }

  async findByUserId(userId: string): Promise<any[]> {
    const rows = await this.getDb().all(`
      SELECT uc.*, s.name as streamer_name, s.logo_url as streamer_logo, s.custom_image_url as streamer_custom_image,
             s.custom_image_url_1 as sci1, s.custom_image_url_2 as sci2, s.custom_image_url_3 as sci3,
             s.custom_image_url_4 as sci4, s.custom_image_url_5 as sci5,
             s.base_value as streamer_base_value, s.follower_count as streamer_follower,
             s.is_active as streamer_is_active, s.is_image_banned as streamer_is_image_banned,
             s.serial_number as streamer_serial
      FROM user_cards uc
      JOIN streamers s ON uc.channel_id = s.channel_id
      WHERE uc.user_id = ?
      ORDER BY CASE WHEN uc.favorite_order IS NULL THEN 1 ELSE 0 END, uc.favorite_order ASC, uc.id DESC
    `, userId);
    // A single equipped frame can be larger than the rest of the inventory combined.
    const itemIds = new Set<string>();
    for (const row of rows) {
      if (row.border_item_id != null) itemIds.add(String(row.border_item_id));
      if (row.name_effect_item_id != null) itemIds.add(String(row.name_effect_item_id));
    }
    const borders = new Map<string, object>();
    const nameEffects = new Map<string, object>();
    if (itemIds.size) {
      const placeholders = [...itemIds].map(() => '?').join(', ');
      const items = await this.getDb().all(`SELECT id, name, style_json, font_url, font_family FROM shop_items WHERE id IN (${placeholders})`, ...itemIds);
      for (const item of items) {
        const cosmetic = { id: item.id, name: item.name ?? null, style_json: item.style_json };
        borders.set(String(item.id), cosmetic);
        nameEffects.set(String(item.id), { ...cosmetic, font_url: item.font_url, font_family: item.font_family });
      }
    }
    return rows.map((row) => this.mapCardRow(row, borders, nameEffects));
  }

  async findInventoryGroupsByUserId(userId: string): Promise<any[]> {
    const rows = await this.getDb().all(`
      SELECT
        uc.channel_id,
        COALESCE(uc.star, 0) AS star,
        COUNT(*) AS count,
        SUM(CASE WHEN uc.border_item_id IS NULL AND uc.name_effect_item_id IS NULL THEN 1 ELSE 0 END) AS plain_count,
        SUM(CASE WHEN COALESCE(uc.is_hidden, 0) = 1 THEN 1 ELSE 0 END) AS hidden_count,
        SUM(CASE WHEN COALESCE(uc.is_locked, 0) = 1 THEN 1 ELSE 0 END) AS locked_count,
        SUM(CASE WHEN uc.border_item_id IS NULL AND uc.name_effect_item_id IS NULL AND COALESCE(uc.is_locked, 0) = 1 THEN 1 ELSE 0 END) AS plain_locked_count,
        SUM(CASE WHEN uc.favorite_order IS NOT NULL THEN 1 ELSE 0 END) AS favorite_count,
        MIN(uc.id) AS first_card_id,
        MIN(uc.favorite_order) AS favorite_order,
        s.name as streamer_name, s.logo_url as streamer_logo, s.custom_image_url as streamer_custom_image,
        s.custom_image_url_1 as sci1, s.custom_image_url_2 as sci2, s.custom_image_url_3 as sci3,
        s.custom_image_url_4 as sci4, s.custom_image_url_5 as sci5,
        s.base_value as streamer_base_value, s.follower_count as streamer_follower,
        s.is_active as streamer_is_active, s.is_image_banned as streamer_is_image_banned,
        s.serial_number as streamer_serial
      FROM user_cards uc
      JOIN streamers s ON uc.channel_id = s.channel_id
      WHERE uc.user_id = ?
      GROUP BY
        uc.channel_id, COALESCE(uc.star, 0),
        s.name, s.logo_url, s.custom_image_url, s.custom_image_url_1, s.custom_image_url_2,
        s.custom_image_url_3, s.custom_image_url_4, s.custom_image_url_5,
        s.base_value, s.follower_count, s.is_active, s.is_image_banned, s.serial_number
      ORDER BY CASE WHEN MIN(uc.favorite_order) IS NULL THEN 1 ELSE 0 END, MIN(uc.favorite_order) ASC, MAX(uc.id) DESC
    `, userId);
    return rows.map((row: any) => ({
      channel_id: row.channel_id,
      star: Number(row.star || 0),
      count: Number(row.count || 0),
      plain_count: Number(row.plain_count || 0),
      hidden_count: Number(row.hidden_count || 0),
      locked_count: Number(row.locked_count || 0),
      plain_locked_count: Number(row.plain_locked_count || 0),
      favorite_count: Number(row.favorite_count || 0),
      first_card_id: row.first_card_id == null ? null : Number(row.first_card_id),
      favorite_order: row.favorite_order == null ? null : Number(row.favorite_order),
      streamer: {
        channel_id: row.channel_id,
        name: row.streamer_name,
        logo_url: row.streamer_logo,
        custom_image_url: formatUploadUrl(row.streamer_custom_image),
        custom_images: [
          formatUploadUrl(row.streamer_custom_image) ?? null,
          formatUploadUrl(row.sci1) ?? null,
          formatUploadUrl(row.sci2) ?? null,
          formatUploadUrl(row.sci3) ?? null,
          formatUploadUrl(row.sci4) ?? null,
          formatUploadUrl(row.sci5) ?? null
        ],
        base_value: row.streamer_base_value,
        follower_count: row.streamer_follower,
        is_image_banned: row.streamer_is_image_banned === 1 || row.streamer_is_image_banned === true,
        activity_score: 0,
        is_active: row.streamer_is_active === 1 || row.streamer_is_active === true,
        serial_number: row.streamer_serial || undefined
      }
    }));
  }

  async findLatestSerialNumber(channelId: string): Promise<number> {
    const row = await this.getDb().get('SELECT MAX(serial_number) as max_sn FROM user_cards WHERE channel_id = ?', channelId);
    return row && row.max_sn ? Number(row.max_sn) : 0;
  }

  async findAllocatedSerialNumbers(channelId: string): Promise<number[]> {
    const rows = await this.getDb().all('SELECT serial_number FROM user_cards WHERE channel_id = ? ORDER BY serial_number ASC', channelId);
    return rows.map((r: any) => Number(r.serial_number));
  }

  async updateVisibility(userId: string, cardId: number, hidden: boolean): Promise<boolean> {
    const result = await this.getDb().run('UPDATE user_cards SET is_hidden = ? WHERE id = ? AND user_id = ?', hidden ? 1 : 0, cardId, userId);
    return result.changes > 0;
  }

  async updateVisibilityByGroup(userId: string, channelId: string, star: number, hidden: boolean): Promise<number> {
    const result = await this.getDb().run(
      'UPDATE user_cards SET is_hidden = ? WHERE user_id = ? AND channel_id = ? AND COALESCE(star, 0) = ?',
      hidden ? 1 : 0,
      userId,
      channelId,
      star
    );
    return result.changes || 0;
  }

  async setFavorite(userId: string, cardId: number, favorite: boolean): Promise<boolean> {
    if (!favorite) {
      const result = await this.getDb().run('UPDATE user_cards SET favorite_order = NULL, favorite_at = NULL WHERE id = ? AND user_id = ?', cardId, userId);
      return result.changes > 0;
    }
    const maxRow = await this.getDb().get('SELECT COALESCE(MAX(favorite_order), 0) AS max_order FROM user_cards WHERE user_id = ?', userId);
    const result = await this.getDb().run(
      'UPDATE user_cards SET favorite_order = ?, favorite_at = UTC_TIMESTAMP() WHERE id = ? AND user_id = ?',
      Number(maxRow?.max_order || 0) + 1,
      cardId,
      userId
    );
    return result.changes > 0;
  }

  async setLocked(userId: string, cardId: number, locked: boolean): Promise<boolean> {
    const result = await this.getDb().run('UPDATE user_cards SET is_locked = ? WHERE id = ? AND user_id = ?', locked ? 1 : 0, cardId, userId);
    return result.changes > 0;
  }

  async updateSettingsBulk(
    userId: string,
    setting: UserCardBulkSetting,
    updates: readonly UserCardBulkSettingUpdate[]
  ): Promise<number[]> {
    if (updates.length === 0) return [];

    return this.getDb().transaction(async (tx) => {
      const ids = updates.map((update) => update.card_id);
      const placeholders = ids.map(() => '?').join(',');
      const pendingSelect = setting === 'locked'
        ? ", CASE WHEN EXISTS (SELECT 1 FROM market_listings ml WHERE ml.user_card_id = uc.id AND ml.status = 'PENDING') THEN 1 ELSE 0 END AS pending_market"
        : '';
      const ownedRows = await tx.all<{ id: number; favorite_order: number | null; pending_market?: number | boolean }>(`
        SELECT uc.id, uc.favorite_order${pendingSelect}
          FROM user_cards uc
         WHERE uc.user_id = ? AND uc.id IN (${placeholders})
         FOR UPDATE
      `, userId, ...ids);
      const ownedById = new Map(ownedRows.map((row) => [Number(row.id), row]));
      const allowed = updates.filter((update) => {
        const row = ownedById.get(update.card_id);
        if (!row) return false;
        return !(setting === 'locked' && update.value && !!row.pending_market);
      });
      if (allowed.length === 0) return [];

      if (setting === 'hidden' || setting === 'locked') {
        const column = setting === 'hidden' ? 'is_hidden' : 'is_locked';
        for (const value of [false, true]) {
          const valueIds = allowed.filter((update) => update.value === value).map((update) => update.card_id);
          if (valueIds.length === 0) continue;
          const valuePlaceholders = valueIds.map(() => '?').join(',');
          await tx.run(
            `UPDATE user_cards SET ${column} = ? WHERE user_id = ? AND id IN (${valuePlaceholders})`,
            value ? 1 : 0,
            userId,
            ...valueIds
          );
        }
        return allowed.map((update) => update.card_id);
      }

      const favoriteRows = await tx.all<{ id: number; favorite_order: number }>(`
        SELECT id, favorite_order
          FROM user_cards
         WHERE user_id = ? AND favorite_order IS NOT NULL
         ORDER BY favorite_order DESC, id DESC
         FOR UPDATE
      `, userId);
      const removedFavoriteIds = new Set<number>();
      let favoriteCursor = 0;
      let nextAssignedOrder: number | null = null;
      const assignedOrders = new Map<number, number>();

      for (const update of allowed) {
        if (!update.value) {
          removedFavoriteIds.add(update.card_id);
          continue;
        }
        while (favoriteCursor < favoriteRows.length && removedFavoriteIds.has(Number(favoriteRows[favoriteCursor].id))) {
          favoriteCursor += 1;
        }
        const currentMax: number = nextAssignedOrder !== null
          ? nextAssignedOrder
          : Number(favoriteRows[favoriteCursor]?.favorite_order || 0);
        const assignedOrder = currentMax + 1;
        nextAssignedOrder = assignedOrder;
        assignedOrders.set(update.card_id, assignedOrder);
      }

      const disabledIds = allowed.filter((update) => !update.value).map((update) => update.card_id);
      if (disabledIds.length > 0) {
        await tx.run(
          `UPDATE user_cards SET favorite_order = NULL, favorite_at = NULL WHERE user_id = ? AND id IN (${disabledIds.map(() => '?').join(',')})`,
          userId,
          ...disabledIds
        );
      }

      if (assignedOrders.size > 0) {
        const entries = Array.from(assignedOrders.entries());
        const caseSql = entries.map(() => 'WHEN ? THEN ?').join(' ');
        const trueIds = entries.map(([cardId]) => cardId);
        const params = entries.flatMap(([cardId, order]) => [cardId, order]);
        await tx.run(
          `UPDATE user_cards
              SET favorite_order = CASE id ${caseSql} ELSE favorite_order END,
                  favorite_at = UTC_TIMESTAMP()
            WHERE user_id = ? AND id IN (${trueIds.map(() => '?').join(',')})`,
          ...params,
          userId,
          ...trueIds
        );
      }

      return allowed.map((update) => update.card_id);
    });
  }

  async deleteCards(userId: string, channelId: string, count: number): Promise<number> {
    const rows = await this.getDb().all<{ id: number }>(
      'SELECT id FROM user_cards WHERE user_id = ? AND channel_id = ? AND COALESCE(is_locked, 0) = 0 ORDER BY id ASC LIMIT ?',
      userId, channelId, count
    );
    if (rows.length === 0) return 0;
    const ids = rows.map((r) => r.id);
    const placeholders = ids.map(() => '?').join(',');
    const result = await this.getDb().run(`DELETE FROM user_cards WHERE id IN (${placeholders})`, ids);
    return result.changes;
  }

  async count(): Promise<number> {
    const row = await this.getDb().get('SELECT COUNT(*) AS c FROM user_cards');
    return Number(row?.c || 0);
  }

  async findByChannel(channelId: string): Promise<{ user_id: string; star: number; id?: number; serial_number?: number; border_item_id?: number | null; name_effect_item_id?: number | null }[]> {
    const rows = await this.getDb().all('SELECT id, user_id, serial_number, COALESCE(star, 0) AS star, border_item_id, name_effect_item_id FROM user_cards WHERE channel_id = ?', channelId);
    return rows.map((r: any) => ({
      id: Number(r.id),
      user_id: r.user_id,
      serial_number: r.serial_number == null ? undefined : Number(r.serial_number),
      star: Number(r.star || 0),
      border_item_id: r.border_item_id ?? null,
      name_effect_item_id: r.name_effect_item_id ?? null
    }));
  }

  async countByChannelIds(channelIds: string[]): Promise<Record<string, { card_count: number; affected_users: number }>> {
    const uniqueIds = Array.from(new Set(channelIds.filter(Boolean)));
    if (uniqueIds.length === 0) return {};
    const result: Record<string, { card_count: number; affected_users: number }> = {};
    for (let i = 0; i < uniqueIds.length; i += 500) {
      const group = uniqueIds.slice(i, i + 500);
      const placeholders = group.map(() => '?').join(',');
      const rows = await this.getDb().all(`
        SELECT channel_id, COUNT(*) AS card_count, COUNT(DISTINCT user_id) AS affected_users
        FROM user_cards
        WHERE channel_id IN (${placeholders})
        GROUP BY channel_id
      `, group);
      rows.forEach((row: any) => {
        result[row.channel_id] = {
          card_count: Number(row.card_count || 0),
          affected_users: Number(row.affected_users || 0)
        };
      });
    }
    return result;
  }

  async deleteByChannel(channelId: string): Promise<number> {
    return this.getDb().transaction(async (tx) => {
      const rows = await tx.all<{
        id: number;
        user_id: string;
        channel_id: string;
        serial_number: number;
        star: number;
        border_item_id: number | null;
        name_effect_item_id: number | null;
      }>(
        'SELECT id, user_id, channel_id, serial_number, COALESCE(star, 0) AS star, border_item_id, name_effect_item_id FROM user_cards WHERE channel_id = ? FOR UPDATE',
        channelId
      );
      const result = await tx.run('DELETE FROM user_cards WHERE channel_id = ?', channelId);
      await recordMysqlAssetEvents(tx, rows.flatMap((row) => {
        const events: any[] = [{
          userId: row.user_id,
          assetType: 'card',
          action: 'delete',
          quantity: 1,
          sourceType: 'admin_streamer_delete',
          sourceId: channelId,
          reason: 'streamer_card_delete',
          description: '관리자 스트리머 카드 일괄 삭제',
          cardId: Number(row.id),
          channelId: row.channel_id,
          serialNumber: Number(row.serial_number),
          star: Number(row.star || 0)
        }];
        for (const itemId of [row.border_item_id, row.name_effect_item_id]) {
          if (!itemId) continue;
          events.push({
            userId: row.user_id,
            assetType: 'cosmetic',
            action: 'delete',
            quantity: 1,
            sourceType: 'admin_streamer_delete',
            sourceId: channelId,
            reason: 'streamer_card_equipped_cosmetic_delete',
            description: '관리자 카드 일괄 삭제로 장착 코스메틱 제거',
            cardId: Number(row.id),
            channelId: row.channel_id,
            itemId: Number(itemId)
          });
        }
        return events;
      }));
      return result.changes;
    });
  }

  async sellCardsAtomic(userId: string, actions: { channelId: string; star: number; count: number; baseValue: number }[]): Promise<number> {
    return this.getDb().transaction(async (tx) => {
      let total = 0;
      for (const action of actions) {
        const rows = await tx.all<{
          id: number;
          channel_id: string;
          serial_number: number;
          star: number;
          border_item_id: number | null;
          name_effect_item_id: number | null;
        }>(
          `SELECT uc.id, uc.channel_id, uc.serial_number, COALESCE(uc.star, 0) AS star,
                  uc.border_item_id, uc.name_effect_item_id
            FROM user_cards uc
            WHERE uc.user_id = ? AND uc.channel_id = ? AND COALESCE(uc.star, 0) = ?
              AND COALESCE(uc.is_locked, 0) = 0
              AND uc.border_item_id IS NULL AND uc.name_effect_item_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM market_listings ml WHERE ml.user_card_id = uc.id AND ml.status = 'PENDING')
            ORDER BY uc.id ASC
            LIMIT ?
            FOR UPDATE`,
          userId, action.channelId, action.star, action.count
        );
        if (rows.length < action.count) throw new Error('CARD_SHORTAGE');
        for (const row of rows) total += Math.round(action.baseValue * (1 + (row.star || 0) * 0.8));
        const placeholders = rows.map(() => '?').join(',');
        await tx.run(`DELETE FROM user_cards WHERE id IN (${placeholders})`, rows.map((r) => r.id));
        await recordMysqlAssetEvents(tx, rows.flatMap((row) => {
          const events: any[] = [{
            userId,
            assetType: 'card',
            action: 'delete',
            quantity: 1,
            sourceType: 'card_sell',
            sourceId: row.id,
            reason: 'card_sell_delete',
            description: '보유 카드 판매 삭제',
            cardId: Number(row.id),
            channelId: row.channel_id,
            serialNumber: Number(row.serial_number),
            star: Number(row.star || 0),
            metadata: { base_value: action.baseValue }
          }];
          for (const itemId of [row.border_item_id, row.name_effect_item_id]) {
            if (!itemId) continue;
            events.push({
              userId,
              assetType: 'cosmetic',
              action: 'delete',
              quantity: 1,
              sourceType: 'card_sell',
              sourceId: row.id,
              reason: 'card_sell_equipped_cosmetic_delete',
              description: '카드 판매로 장착 코스메틱 제거',
              cardId: Number(row.id),
              channelId: row.channel_id,
              itemId: Number(itemId)
            });
          }
          return events;
        }));
      }
      if (total > 0) {
        await tx.run('UPDATE users SET point = point + ? WHERE id = ?', total, userId);
        await recordMysqlPointLedger(tx, {
          userId,
          amount: total,
          sourceType: 'card_sell',
          reason: 'card_sell',
          description: '보유 카드 판매 보상',
          metadata: { actions }
        });
      }
      return total;
    });
  }
}

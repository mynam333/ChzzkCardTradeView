import { getSqliteDb } from "../../services/db";
import { 
  IUserRepository, 
  IStreamerRepository, 
  ICouponRepository, 
  IReportRepository,
  IAnnouncementRepository,
  IUserCardRepository,
  INotificationRepository,
  ISystemConfigRepository,
  User,
  Streamer,
  StreamerLiveStatus,
  StreamerScheduleResult,
  Coupon,
  CardReport,
  Announcement,
  AppNotification
} from '../interfaces';
import { STAR_IMAGE_COLUMNS, extractStarImages } from "./shared";
import { formatUploadUrl } from "../../services/imageService";
import { randomUUID } from 'node:crypto';

export class SqliteStreamerRepository implements IStreamerRepository {

  private getDb() {
    return getSqliteDb();
  }

  private toSqliteUtcString(date: Date): string {
    return date.toISOString().replace('T', ' ').replace('Z', '+00:00');
  }

  private normalizeSqliteUtcString(value: string): string {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    return this.toSqliteUtcString(parsed);
  }

  async findAll(): Promise<Streamer[]> {
    const rows = this.getDb().prepare('SELECT * FROM streamers ORDER BY channel_id').all();
    return rows.map((row: any) => ({
      channel_id: row.channel_id,
      name: row.name,
      logo_url: row.logo_url,
      custom_image_url: formatUploadUrl(row.custom_image_url),
      custom_images: extractStarImages(row),
      is_image_banned: row.is_image_banned === 1,
      follower_count: row.follower_count,
      is_active: row.is_active === 1,
      serial_number: row.serial_number || undefined,
      broadcast_count: row.broadcast_count || 0,
      broadcast_minutes: row.broadcast_minutes || 0,
      last_broadcast_at: row.last_broadcast_at ?? null,
      registered_by: row.registered_by || null,
      lifecycle_id: row.lifecycle_id || undefined,
      updated_at: row.updated_at
    }));
  }

  async findLiveStatuses(): Promise<StreamerLiveStatus[]> {
    const rows = this.getDb()
      .prepare('SELECT channel_id, is_active FROM streamers ORDER BY channel_id ASC')
      .all() as { channel_id: string; is_active: number }[];
    return rows.map((row) => ({
      channel_id: row.channel_id,
      is_active: row.is_active === 1
    }));
  }

  async findById(channelId: string): Promise<Streamer | null> {
    const row = this.getDb().prepare('SELECT * FROM streamers WHERE channel_id = ?').get(channelId) as any;
    if (!row) return null;
    return {
      channel_id: row.channel_id,
      name: row.name,
      logo_url: row.logo_url,
      custom_image_url: formatUploadUrl(row.custom_image_url),
      custom_images: extractStarImages(row),
      is_image_banned: row.is_image_banned === 1,
      follower_count: row.follower_count,
      is_active: row.is_active === 1,
      serial_number: row.serial_number || undefined,
      broadcast_count: row.broadcast_count || 0,
      broadcast_minutes: row.broadcast_minutes || 0,
      last_broadcast_at: row.last_broadcast_at ?? null,
      registered_by: row.registered_by || null,
      lifecycle_id: row.lifecycle_id || undefined,
      updated_at: row.updated_at
    };
  }

  async findByIds(channelIds: string[]): Promise<Streamer[]> {
    if (channelIds.length === 0) return [];
    const placeholders = channelIds.map(() => '?').join(',');
    const rows = this.getDb().prepare(`SELECT * FROM streamers WHERE channel_id IN (${placeholders})`).all(...channelIds) as any[];
    return rows.map((row: any) => ({
      channel_id: row.channel_id,
      name: row.name,
      logo_url: row.logo_url,
      custom_image_url: formatUploadUrl(row.custom_image_url),
      custom_images: extractStarImages(row),
      is_image_banned: row.is_image_banned === 1,
      follower_count: row.follower_count,
      is_active: row.is_active === 1,
      serial_number: row.serial_number || undefined,
      broadcast_count: row.broadcast_count || 0,
      broadcast_minutes: row.broadcast_minutes || 0,
      last_broadcast_at: row.last_broadcast_at ?? null,
      registered_by: row.registered_by || null,
      lifecycle_id: row.lifecycle_id || undefined,
      updated_at: row.updated_at
    }));
  }

  async save(streamer: Streamer): Promise<void> {
    const db = this.getDb();
    const lifecycleId = streamer.lifecycle_id || randomUUID();
    const transaction = db.transaction(() => {
      const existing = db.prepare('SELECT 1 FROM streamers WHERE channel_id = ? LIMIT 1')
        .get(streamer.channel_id);
      if (existing) throw new Error('STREAMER_ALREADY_EXISTS');

      const blocked = db.prepare('SELECT 1 FROM streamer_registration_blocks WHERE channel_id = ? LIMIT 1')
        .get(streamer.channel_id);
      const isSelfRegistration = Boolean(streamer.registered_by) && streamer.registered_by === streamer.channel_id;
      if (blocked && !isSelfRegistration) throw new Error('STREAMER_REGISTRATION_BLOCKED');

      db.prepare(`
        INSERT INTO streamers
          (channel_id, name, logo_url, follower_count, is_active,
           serial_number, broadcast_count,
           last_broadcast_at, registered_by, lifecycle_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        streamer.channel_id,
        streamer.name,
        streamer.logo_url,
        streamer.follower_count,
        streamer.is_active ? 1 : 0,
        streamer.serial_number || null,
        streamer.broadcast_count || 0,
        streamer.last_broadcast_at || null,
        streamer.registered_by || null,
        lifecycleId
      );
    });
    transaction.immediate();
  }

  async updateCustomImage(channelId: string, imageUrl: string | null, star: number = 0): Promise<void> {
    const idx = Math.max(0, Math.min(5, Math.floor(star || 0)));
    const col = STAR_IMAGE_COLUMNS[idx];
    this.getDb().prepare(`UPDATE streamers SET ${col} = ?, updated_at = datetime('now') WHERE channel_id = ?`)
      .run(imageUrl, channelId);
  }
  async resetAllCustomImages(channelId: string): Promise<void> {
    const setClause = STAR_IMAGE_COLUMNS.map((c) => `${c} = NULL`).join(', ');
    this.getDb().prepare(`UPDATE streamers SET ${setClause}, updated_at = datetime('now') WHERE channel_id = ?`)
      .run(channelId);
  }
  async delete(channelId: string): Promise<void> {
    // 연관 user_cards/value_history/card_reports 는 FK ON DELETE CASCADE 로 함께 삭제됩니다.
    this.getDb().prepare('DELETE FROM streamers WHERE channel_id = ?').run(channelId);
  }
  async updateImageBanStatus(channelId: string, isBanned: boolean): Promise<void> {
    this.getDb().prepare('UPDATE streamers SET is_image_banned = ?, updated_at = datetime(\'now\') WHERE channel_id = ?')
      .run(isBanned ? 1 : 0, channelId);
  }

  async isRegistrationBlocked(channelId: string): Promise<boolean> {
    const row = this.getDb().prepare('SELECT 1 FROM streamer_registration_blocks WHERE channel_id = ? LIMIT 1').get(channelId);
    return !!row;
  }

  async blockRegistration(channelId: string, reason: string, blockedBy?: string | null): Promise<void> {
    this.getDb().prepare(`
      INSERT INTO streamer_registration_blocks (channel_id, reason, blocked_by, created_at)
      VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(channel_id) DO UPDATE SET
        reason = excluded.reason,
        blocked_by = excluded.blocked_by,
        created_at = datetime('now')
    `).run(channelId, reason, blockedBy || null);
  }

  async findStreamerIndex(channelId: string): Promise<number> {
    const rows = this.getDb().prepare('SELECT channel_id FROM streamers ORDER BY channel_id').all() as { channel_id: string }[];
    const index = rows.findIndex(r => r.channel_id === channelId);
    return index !== -1 ? index + 1 : 1;
  }

  async findMaxSerialNumber(): Promise<number> {
    const row = this.getDb().prepare('SELECT MAX(serial_number) as max_sn FROM streamers').get() as any;
    return row && row.max_sn ? row.max_sn : 0;
  }

  async findAllocatedStreamerSerialNumbers(): Promise<number[]> {
    const rows = this.getDb().prepare('SELECT serial_number FROM streamers WHERE serial_number IS NOT NULL ORDER BY serial_number ASC').all() as any[];
    return rows.map(r => r.serial_number);
  }

  async updateLiveStatus(channelId: string, isActive: boolean, followerCount: number): Promise<void> {
    this.getDb().prepare('UPDATE streamers SET is_active = ?, follower_count = ?, last_broadcast_at = CASE WHEN ? = 1 THEN datetime(\'now\') ELSE last_broadcast_at END, updated_at = datetime(\'now\') WHERE channel_id = ?')
      .run(isActive ? 1 : 0, followerCount, isActive ? 1 : 0, channelId);
  }

  async count(): Promise<number> {
    const row = this.getDb().prepare('SELECT COUNT(*) AS c FROM streamers').get() as any;
    return row?.c || 0;
  }

  async bulkApplyScheduleResults(results: StreamerScheduleResult[]): Promise<void> {
    if (results.length === 0) return;
    const db = this.getDb();
    const update = db.prepare(`UPDATE streamers SET
      is_active = ?, follower_count = ?, name = COALESCE(NULLIF(TRIM(?), ''), name), logo_url = ?,
      last_broadcast_at = ?, broadcast_minutes = broadcast_minutes + ?,
      broadcast_count = broadcast_count + ?, updated_at = datetime('now') WHERE channel_id = ?`);
    db.transaction(() => {
      for (const r of results) update.run(Number(r.is_active), r.follower_count, r.name ?? null, r.logo_url ?? null,
        r.last_broadcast_at ?? null, r.add_minutes, r.add_broadcast_count, r.channel_id);
    })();
  }
}
// 3. SQLite 쿠폰 레포지토리

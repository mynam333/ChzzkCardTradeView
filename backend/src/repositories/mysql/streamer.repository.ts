import { getMysqlDb, getSqlDialect } from '../../services/db';
import { IStreamerRepository, Streamer, StreamerLiveStatus, StreamerScheduleResult } from '../interfaces';
import { STAR_IMAGE_COLUMNS, extractStarImages } from './shared';
import { formatUploadUrl } from '../../services/imageService';
import { lockEconomyChannels } from '../../services/economyChannelLock';
import { randomUUID } from 'node:crypto';

export class MysqlStreamerRepository implements IStreamerRepository {
  private static readonly SCHEDULE_UPDATE_CHUNK_SIZE = Math.max(25, Number(process.env.STREAMER_SCHEDULE_UPDATE_CHUNK_SIZE || 100));

  private getDb() {
    return getMysqlDb();
  }

  private toUtcString(date: Date): string {
    return date.toISOString().replace('T', ' ').replace('Z', '+00:00');
  }

  private normalizeUtcString(value: string): string {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    return this.toUtcString(parsed);
  }

  private chunk<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      chunks.push(items.slice(i, i + size));
    }
    return chunks;
  }

  private caseExpr<T extends StreamerScheduleResult>(
    rows: T[],
    getValue: (row: T) => any,
    fallback: string
  ): { sql: string; params: any[] } {
    const params: any[] = [];
    const cases = rows.map((row) => {
      params.push(row.channel_id, getValue(row));
      return 'WHEN ? THEN ?';
    }).join(' ');
    return {
      sql: `CASE channel_id ${cases} ELSE ${fallback} END`,
      params
    };
  }

  private async applyScheduleUpdateChunk(rows: StreamerScheduleResult[]): Promise<void> {
    if (rows.length === 0) return;
    const assignments: string[] = [];
    const params: any[] = [];
    const addCase = (
      column: string,
      getValue: (row: StreamerScheduleResult) => any,
      fallback = column
    ) => {
      const expr = this.caseExpr(rows, getValue, fallback);
      assignments.push(`${column} = ${expr.sql}`);
      params.push(...expr.params);
    };
    const addIncrementCase = (
      column: string,
      getValue: (row: StreamerScheduleResult) => any
    ) => {
      const expr = this.caseExpr(rows, getValue, '0');
      assignments.push(`${column} = ${column} + ${expr.sql}`);
      params.push(...expr.params);
    };

    addIncrementCase('broadcast_minutes', (row) => row.add_minutes);
    addIncrementCase('broadcast_count', (row) => row.add_broadcast_count);
      // PostgreSQL은 CASE 결과를 BOOLEAN으로 추론한 뒤 드라이버의 boolean
      // serializer를 사용하므로 0/1이 아니라 실제 boolean을 전달해야 합니다.
      addCase('is_active', (row) => row.is_active);
      addCase('follower_count', (row) => row.follower_count);
      const nameExpr = this.caseExpr(rows, (row) => row.name?.trim() || null, 'name');
      assignments.push(`name = COALESCE(NULLIF(TRIM(${nameExpr.sql}), ''), name)`);
      params.push(...nameExpr.params);
      addCase('logo_url', (row) => row.logo_url ?? null);
      addCase('last_broadcast_at', (row) => row.last_broadcast_at ? this.normalizeUtcString(row.last_broadcast_at) : null);

    assignments.push('updated_at = UTC_TIMESTAMP()');
    const ids = rows.map((row) => row.channel_id);
    await this.getDb().run(
      `UPDATE streamers
          SET ${assignments.join(',\n              ')}
        WHERE channel_id IN (${ids.map(() => '?').join(',')})`,
      ...params,
      ...ids
    );
  }

  private mapRow(row: any): Streamer {
    return {
      channel_id: row.channel_id,
      name: row.name,
      logo_url: row.logo_url,
      custom_image_url: formatUploadUrl(row.custom_image_url),
      custom_images: extractStarImages(row),
      is_image_banned: row.is_image_banned === 1 || row.is_image_banned === true,
      follower_count: Number(row.follower_count || 0),
      is_active: row.is_active === 1 || row.is_active === true,
      serial_number: row.serial_number || undefined,
      broadcast_count: Number(row.broadcast_count || 0),
      broadcast_minutes: Number(row.broadcast_minutes || 0),
      last_broadcast_at: row.last_broadcast_at ?? null,
      registered_by: row.registered_by || null,
      lifecycle_id: row.lifecycle_id || undefined,
      updated_at: row.updated_at
    };
  }

  async findAll(): Promise<Streamer[]> {
    const rows = await this.getDb().all('SELECT * FROM streamers ORDER BY channel_id');
    return rows.map((row) => this.mapRow(row));
  }

  async findLiveStatuses(): Promise<StreamerLiveStatus[]> {
    const rows = await this.getDb().all<{ channel_id: string; is_active: number | boolean }>(
      'SELECT channel_id, is_active FROM streamers ORDER BY channel_id ASC'
    );
    return rows.map((row) => ({
      channel_id: row.channel_id,
      is_active: row.is_active === true || Number(row.is_active) === 1
    }));
  }

  async findById(channelId: string): Promise<Streamer | null> {
    const row = await this.getDb().get('SELECT * FROM streamers WHERE channel_id = ?', channelId);
    return row ? this.mapRow(row) : null;
  }

  async findByIds(channelIds: string[]): Promise<Streamer[]> {
    if (channelIds.length === 0) return [];
    const placeholders = channelIds.map(() => '?').join(',');
    const rows = await this.getDb().all(`SELECT * FROM streamers WHERE channel_id IN (${placeholders})`, channelIds);
    return rows.map((row) => this.mapRow(row));
  }

  async save(streamer: Streamer): Promise<void> {
    const lifecycleId = streamer.lifecycle_id || randomUUID();
    await this.getDb().transaction(async (tx) => {
      const existingChannels = await lockEconomyChannels(tx, [streamer.channel_id]);
      if (existingChannels.includes(streamer.channel_id)) throw new Error('STREAMER_ALREADY_EXISTS');

      const blocked = await tx.get(
        'SELECT 1 AS blocked FROM streamer_registration_blocks WHERE channel_id = ? LIMIT 1',
        streamer.channel_id
      );
      const isSelfRegistration = Boolean(streamer.registered_by) && streamer.registered_by === streamer.channel_id;
      if (blocked && !isSelfRegistration) throw new Error('STREAMER_REGISTRATION_BLOCKED');

      await tx.run(`
        INSERT INTO streamers
          (channel_id, name, logo_url, follower_count, is_active,
           serial_number, broadcast_count,
           last_broadcast_at, registered_by, lifecycle_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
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
  }

  async updateCustomImage(channelId: string, imageUrl: string | null, star: number = 0): Promise<void> {
    const idx = Math.max(0, Math.min(5, Math.floor(star || 0)));
    const col = STAR_IMAGE_COLUMNS[idx];
    await this.getDb().run(`UPDATE streamers SET ${col} = ?, updated_at = UTC_TIMESTAMP() WHERE channel_id = ?`, imageUrl, channelId);
  }

  async resetAllCustomImages(channelId: string): Promise<void> {
    const setClause = STAR_IMAGE_COLUMNS.map((c) => `${c} = NULL`).join(', ');
    await this.getDb().run(`UPDATE streamers SET ${setClause}, updated_at = UTC_TIMESTAMP() WHERE channel_id = ?`, channelId);
  }

  async delete(channelId: string): Promise<void> {
    await this.getDb().run('DELETE FROM streamers WHERE channel_id = ?', channelId);
  }

  async updateImageBanStatus(channelId: string, isBanned: boolean): Promise<void> {
    await this.getDb().run('UPDATE streamers SET is_image_banned = ?, updated_at = UTC_TIMESTAMP() WHERE channel_id = ?', isBanned ? 1 : 0, channelId);
  }

  async isRegistrationBlocked(channelId: string): Promise<boolean> {
    const row = await this.getDb().get('SELECT 1 FROM streamer_registration_blocks WHERE channel_id = ? LIMIT 1', channelId);
    return !!row;
  }

  async blockRegistration(channelId: string, reason: string, blockedBy?: string | null): Promise<void> {
    await this.getDb().run(`
      INSERT INTO streamer_registration_blocks (channel_id, reason, blocked_by, created_at)
      VALUES (?, ?, ?, UTC_TIMESTAMP())
      ON DUPLICATE KEY UPDATE reason = VALUES(reason), blocked_by = VALUES(blocked_by), created_at = UTC_TIMESTAMP()
    `, channelId, reason, blockedBy || null);
  }

  async findStreamerIndex(channelId: string): Promise<number> {
    const rows = await this.getDb().all<{ channel_id: string }>('SELECT channel_id FROM streamers ORDER BY channel_id');
    const index = rows.findIndex((r) => r.channel_id === channelId);
    return index !== -1 ? index + 1 : 1;
  }

  async findMaxSerialNumber(): Promise<number> {
    const row = await this.getDb().get('SELECT MAX(serial_number) as max_sn FROM streamers');
    return row && row.max_sn ? Number(row.max_sn) : 0;
  }

  async findAllocatedStreamerSerialNumbers(): Promise<number[]> {
    const rows = await this.getDb().all('SELECT serial_number FROM streamers WHERE serial_number IS NOT NULL ORDER BY serial_number ASC');
    return rows.map((r: any) => Number(r.serial_number));
  }

  async updateLiveStatus(channelId: string, isActive: boolean, followerCount: number): Promise<void> {
    await this.getDb().run(
      'UPDATE streamers SET is_active = ?, follower_count = ?, last_broadcast_at = CASE WHEN ? = 1 THEN UTC_TIMESTAMP() ELSE last_broadcast_at END, updated_at = UTC_TIMESTAMP() WHERE channel_id = ?',
      isActive ? 1 : 0, followerCount, isActive ? 1 : 0, channelId
    );
  }

  async count(): Promise<number> {
    const row = await this.getDb().get('SELECT COUNT(*) AS c FROM streamers');
    return Number(row?.c || 0);
  }

  async bulkApplyScheduleResults(results: StreamerScheduleResult[]): Promise<void> {
    if (results.length === 0) return;
    const orderedResults = [...results].sort((a, b) => a.channel_id.localeCompare(b.channel_id));
    for (const chunk of this.chunk(orderedResults, MysqlStreamerRepository.SCHEDULE_UPDATE_CHUNK_SIZE)) {
      await this.applyScheduleUpdateChunk(chunk);
    }
  }
}

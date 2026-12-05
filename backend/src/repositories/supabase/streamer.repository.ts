import { getSupabaseClient } from "../../services/db";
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
import { STAR_IMAGE_COLUMNS, withStarImages } from "./shared";
import { randomUUID } from 'node:crypto';

export class SupabaseStreamerRepository implements IStreamerRepository {
  private static readonly SCHEDULE_APPLY_CHUNK_SIZE = 80;
  private static readonly CHAT_COUNT_INCREMENT_CHUNK_SIZE = Math.max(
    20,
    Number(process.env.CHAT_COUNT_INCREMENT_CHUNK_SIZE || 200)
  );

  private getClient() {
    return getSupabaseClient();
  }

  private chunk<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      chunks.push(items.slice(i, i + size));
    }
    return chunks;
  }

  private sleep(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
  }

  async findAll(): Promise<Streamer[]> {
    const streamers: Streamer[] = [];
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await this.getClient().from('streamers')
        .select('*').order('channel_id').range(offset, offset + pageSize - 1);
      if (error) throw error;
      streamers.push(...(data || []).map(withStarImages));
      if (!data || data.length < pageSize) return streamers;
    }
  }

  async findLiveStatuses(): Promise<StreamerLiveStatus[]> {
    const statuses: StreamerLiveStatus[] = [];
    const pageSize = 1000;

    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await this.getClient()
        .from('streamers')
        .select('channel_id, is_active')
        .order('channel_id', { ascending: true })
        .range(offset, offset + pageSize - 1);
      if (error) throw error;

      const page = data || [];
      statuses.push(...page.map((row: any) => ({
        channel_id: row.channel_id,
        is_active: row.is_active === true
      })));
      if (page.length < pageSize) break;
    }

    return statuses;
  }

  async findById(channelId: string): Promise<Streamer | null> {
    const { data, error } = await this.getClient()
      .from('streamers')
      .select('*')
      .eq('channel_id', channelId)
      .single();

    if (error || !data) return null;
    return withStarImages(data);
  }

  async findByIds(channelIds: string[]): Promise<Streamer[]> {
    if (channelIds.length === 0) return [];
    const { data, error } = await this.getClient().from('streamers').select('*').in('channel_id', channelIds);
    if (error || !data) return [];
    return data.map(withStarImages);
  }

  async save(streamer: Streamer): Promise<void> {
    const { error } = await this.getClient()
      .from('streamers')
      .insert({ ...streamer, lifecycle_id: streamer.lifecycle_id || randomUUID() });
    if (error?.code === '23505') throw new Error('STREAMER_ALREADY_EXISTS');

    if (error) throw error;
  }

  async updateCustomImage(channelId: string, imageUrl: string | null, star: number = 0): Promise<void> {
    const idx = Math.max(0, Math.min(5, Math.floor(star || 0)));
    const col = STAR_IMAGE_COLUMNS[idx];
    const { error } = await this.getClient()
      .from('streamers')
      .update({ [col]: imageUrl, updated_at: new Date().toISOString() })
      .eq('channel_id', channelId);

    if (error) throw error;
  }
  async resetAllCustomImages(channelId: string): Promise<void> {
    const patch: Record<string, any> = { updated_at: new Date().toISOString() };
    for (const c of STAR_IMAGE_COLUMNS) patch[c] = null;
    const { error } = await this.getClient()
      .from('streamers')
      .update(patch)
      .eq('channel_id', channelId);

    if (error) throw error;
  }
  async delete(channelId: string): Promise<void> {
    // 연관 user_cards/value_history/card_reports 는 FK ON DELETE CASCADE 로 함께 삭제됩니다.
    const { error } = await this.getClient()
      .from('streamers')
      .delete()
      .eq('channel_id', channelId);
    if (error) throw error;
  }
  async updateImageBanStatus(channelId: string, isBanned: boolean): Promise<void> {
    const { error } = await this.getClient()
      .from('streamers')
      .update({ is_image_banned: isBanned, updated_at: new Date().toISOString() })
      .eq('channel_id', channelId);

    if (error) throw error;
  }

  async isRegistrationBlocked(channelId: string): Promise<boolean> {
    const { count, error } = await this.getClient()
      .from('streamer_registration_blocks')
      .select('*', { count: 'exact', head: true })
      .eq('channel_id', channelId);
    if (error) {
      console.warn('[Supabase Streamer Repo] registration block check failed:', error.message);
      return false;
    }
    return (count || 0) > 0;
  }

  async blockRegistration(channelId: string, reason: string, blockedBy?: string | null): Promise<void> {
    const { error } = await this.getClient()
      .from('streamer_registration_blocks')
      .upsert({
        channel_id: channelId,
        reason,
        blocked_by: blockedBy || null,
        created_at: new Date().toISOString()
      }, { onConflict: 'channel_id' });
    if (error) throw error;
  }

  async findStreamerIndex(channelId: string): Promise<number> {
    const { data, error } = await this.getClient()
      .from('streamers')
      .select('channel_id')
      .order('channel_id', { ascending: true });

    if (error || !data) return 1;
    const index = data.findIndex(r => r.channel_id === channelId);
    return index !== -1 ? index + 1 : 1;
  }

  async findMaxSerialNumber(): Promise<number> {
    const { data, error } = await this.getClient()
      .from('streamers')
      .select('serial_number')
      .order('serial_number', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error || !data) return 0;
    return (data.serial_number as number) || 0;
  }

  async findAllocatedStreamerSerialNumbers(): Promise<number[]> {
    const { data, error } = await this.getClient()
      .from('streamers')
      .select('serial_number')
      .not('serial_number', 'is', null)
      .order('serial_number', { ascending: true });

    if (error || !data) return [];
    return data.map(r => r.serial_number as number);
  }

  async updateLiveStatus(channelId: string, isActive: boolean, followerCount: number): Promise<void> {
    const { error } = await this.getClient()
      .from('streamers')
      .update({
        is_active: isActive,
        follower_count: followerCount,
        updated_at: new Date().toISOString()
      })
      .eq('channel_id', channelId);

    if (error) throw error;
  }

  async count(): Promise<number> {
    const { count, error } = await this.getClient()
      .from('streamers')
      .select('*', { count: 'exact', head: true });
    if (error) return 0;
    return count || 0;
  }

  async bulkApplyScheduleResults(results: StreamerScheduleResult[]): Promise<void> {
    if (results.length === 0) return;
    const client = this.getClient();
    // 너무 큰 JSONB 루프 RPC는 Supabase statement_timeout에 걸릴 수 있어 작은 묶음으로 반영합니다.
    for (const group of this.chunk(results, SupabaseStreamerRepository.SCHEDULE_APPLY_CHUNK_SIZE)) {
      const { error } = await client.rpc('bulk_apply_streamer_schedule', { p_updates: group });
      if (error) throw error;
    }
  }
}
// 3. Supabase 쿠폰 레포지토리

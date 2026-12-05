import { getSupabaseClient } from "../../services/db";
import { fuzzyScore, isExactSearchMatch } from "../../utils/search";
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
  DeletedUserAccount,
  Streamer,
  StreamerScheduleResult,
  Coupon,
  CardReport,
  Announcement,
  AppNotification
} from '../interfaces';

const isActiveBan = (user: Pick<User, 'banned_until'>): boolean => {
  if (!user.banned_until) return false;
  const expiresAt = new Date(user.banned_until).getTime();
  return Number.isFinite(expiresAt) && expiresAt > Date.now();
};

export class SupabaseUserRepository implements IUserRepository {
  private getClient() {
    return getSupabaseClient();
  }

  async findById(id: string): Promise<User | null> {
    const { data, error } = await this.getClient()
      .from('users')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error) throw error;
    return data as User | null;
  }

  async findByIds(ids: string[]): Promise<User[]> {
    if (ids.length === 0) return [];
    const { data, error } = await this.getClient().from('users').select('*').in('id', ids);
    if (error || !data) return [];
    return data as User[];
  }

  async findByUsername(username: string): Promise<User | null> {
    const { data, error } = await this.getClient()
      .from('users')
      .select('*')
      .eq('username', username)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (error || !data) return null;
    return data as User;
  }

  async searchByUsername(keyword: string, limit: number): Promise<User[]> {
    const kw = (keyword || '').trim();
    if (!kw) return [];
    // 초성/띄어쓰기 무시 유사도 검색.
    // 1) 직접 부분일치(ilike) — 후보 풀 밖(오래된) 유저도 포착
    // 2) 최근 유저 후보 풀 — 초성/띄어쓰기 유사 매칭용 (PostgREST max-rows 보호 위해 캡)
    const POOL_CAP = 2000;
    const safeLike = kw.replace(/[,()%]/g, ' ');
    const [exactRes, likeRes, poolRes] = await Promise.all([
      this.getClient().from('users').select('*').ilike('username', kw).limit(limit),
      this.getClient().from('users').select('*').ilike('username', `%${safeLike}%`).limit(limit),
      this.getClient().from('users').select('*').order('created_at', { ascending: false }).limit(POOL_CAP)
    ]);

    const byId = new Map<string, any>();
    const exactUsers = (exactRes.data || [])
      .filter((u) => isExactSearchMatch(u.username || '', kw))
      .sort((a, b) => String(a.username).localeCompare(String(b.username)) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
    if (exactUsers.length > 0) return exactUsers.slice(0, limit) as User[];

    for (const u of (likeRes.data || [])) byId.set(u.id, u);
    for (const u of (poolRes.data || [])) if (!byId.has(u.id)) byId.set(u.id, u);

    return Array.from(byId.values())
      .map((u) => ({ u, score: fuzzyScore(u.username || '', kw) }))
      .filter((x): x is { u: any; score: number } => x.score !== null)
      .sort((a, b) => a.score - b.score || String(a.u.username).localeCompare(String(b.u.username)))
      .slice(0, limit)
      .map((x) => x.u as User);
  }

  async listUsers(keyword: string, limit: number, offset: number): Promise<{ users: User[]; total: number }> {
    const kw = (keyword || '').trim();
    const safe = kw.replace(/[,()]/g, ' ');
    let query = this.getClient()
      .from('users')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);
    if (kw) {
      // 닉네임 또는 ID 부분일치 (특수문자 escape: 콤마/괄호는 or 필터 구문 충돌 방지)
      query = query.or(`username.ilike.%${safe}%,id.ilike.%${safe}%`);
    }
    const deletedQueryBase = this.getClient()
      .from('deleted_user_accounts')
      .select('user_id, deleted_at, username_snapshot, avatar_url_snapshot, point_at_deletion')
      .order('deleted_at', { ascending: false })
      .range(offset, offset + limit - 1);
    const deletedQuery = kw
      ? deletedQueryBase.or(`username_snapshot.ilike.%${safe}%,user_id.ilike.%${safe}%`)
      : deletedQueryBase;

    const [{ data, error, count }, deletedResult] = await Promise.all([query, deletedQuery]);
    if (error || !data) return { users: [], total: 0 };

    let deletedRows = deletedResult.data || [];
    if (deletedResult.error) {
      console.warn('[Supabase] deleted_user_accounts 목록 조회 실패:', deletedResult.error.message);
      deletedRows = [];
    }
    const deletedIds = deletedRows.map((row: any) => row.user_id).filter(Boolean);
    const currentIdSet = new Set<string>((data as User[]).map((user) => user.id));
    if (deletedIds.length > 0) {
      const { data: existingUsers } = await this.getClient()
        .from('users')
        .select('id')
        .in('id', deletedIds);
      for (const existing of existingUsers || []) currentIdSet.add(existing.id);
    }

    const currentUsers = (data as User[]).map((user) => ({
      ...user,
      identity_source: deletedRows.some((row: any) => row.user_id === user.id) ? 'rejoined' : 'current',
      is_deleted: false
    } as User));
    const deletedUsers = deletedRows
      .filter((row: any) => !currentIdSet.has(row.user_id))
      .map((row: any) => ({
        id: row.user_id,
        username: row.username_snapshot || '탈퇴 유저',
        avatar_url: row.avatar_url_snapshot || null,
        role: 'USER',
        point: Number(row.point_at_deletion || 0),
        last_free_draw: null,
        free_draw_tickets: 0,
        bonus_free_draw_tickets: 0,
        banned_until: null,
        ban_reason: null,
        created_at: row.deleted_at,
        deleted_at: row.deleted_at,
        is_deleted: true,
        identity_source: 'deleted_snapshot'
      } as User));
    const users = [...currentUsers, ...deletedUsers]
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')) || String(a.id).localeCompare(String(b.id)))
      .slice(0, limit * 2);
    return { users, total: count || 0 };
  }

  async listBannedUsers(keyword: string, sortBy: string, sortOrder: 'asc' | 'desc', limit: number, offset: number): Promise<{ users: User[]; total: number }> {
    const kw = (keyword || '').trim();

    // 허용 정렬 컬럼 화이트리스트
    const validSortColumns = ['banned_until', 'username', 'id', 'created_at'];
    const orderCol = validSortColumns.includes(sortBy) ? sortBy : 'banned_until';
    const ascending = sortOrder === 'asc';

    let query = this.getClient()
      .from('users')
      .select('*', { count: 'exact' })
      .not('banned_until', 'is', null)
      .gt('banned_until', new Date().toISOString())
      .order(orderCol, { ascending })
      .range(offset, offset + limit - 1);

    if (kw) {
      const safe = kw.replace(/[,()]/g, ' ');
      query = query.or(`username.ilike.%${safe}%,id.ilike.%${safe}%`);
    }

    const { data, error, count } = await query;
    if (error || !data) return { users: [], total: 0 };
    return { users: data as User[], total: count || 0 };
  }

  async create(user: User): Promise<User> {
    const payload = { ...user, last_seen_at: user.last_seen_at || new Date().toISOString() };
    const { data, error } = await this.getClient()
      .from('users')
      .insert([payload])
      .select()
      .single();

    if (error) throw error;
    return data as User;
  }

  async updatePoint(id: string, point: number): Promise<void> {
    const { error } = await this.getClient()
      .from('users')
      .update({ point })
      .eq('id', id);

    if (error) throw error;
  }

  async incrementPoint(id: string, delta: number): Promise<void> {
    // 원자적 증감 RPC 우선, 미배포 시 read-modify-write로 폴백
    const { error } = await this.getClient().rpc('increment_user_point', { p_id: id, p_delta: delta });
    if (error) {
      console.warn('[Supabase] increment_user_point RPC 실패, 폴백 사용:', error.message);
      const current = await this.findById(id);
      if (!current) throw new Error('포인트를 증감할 사용자를 찾을 수 없습니다.');
      const { error: updErr } = await this.getClient().from('users').update({ point: current.point + delta }).eq('id', id);
      if (updErr) throw updErr;
    }
  }

  async tryDeductPoint(id: string, amount: number): Promise<boolean> {
    // 잔액 충분 시에만 차감하는 원자적 RPC. boolean 반환.
    const { data, error } = await this.getClient().rpc('deduct_user_point', { p_id: id, p_amount: amount });
    if (error) {
      console.warn('[Supabase] deduct_user_point RPC 실패, 폴백 사용:', error.message);
      const current = await this.findById(id);
      if (!current || current.point < amount) return false;
      const { error: updErr } = await this.getClient().from('users').update({ point: current.point - amount }).eq('id', id).gte('point', amount);
      if (updErr) throw updErr;
      return true;
    }
    return data === true;
  }

  async updateBanStatus(id: string, bannedUntil: string | null, reason?: string | null): Promise<void> {
    const { error } = await this.getClient()
      .from('users')
      .update({ banned_until: bannedUntil, ban_reason: bannedUntil === null ? null : (reason || null) })
      .eq('id', id);

    if (error) throw error;
  }

  async claimFreeDrawIfEligible(id: string, nowIso: string, segmentStartIso: string | null): Promise<boolean> {
    const { data, error } = await this.getClient().rpc('claim_free_draw', { p_id: id, p_now: nowIso, p_segment_start: segmentStartIso });
    if (error) {
      console.warn('[Supabase] claim_free_draw RPC 실패, 폴백 사용:', error.message);
      const current = await this.findById(id);
      if (!current) return false;
      let eligible = true;
      if (segmentStartIso !== null && current.last_free_draw) {
        eligible = new Date(current.last_free_draw).getTime() < new Date(segmentStartIso).getTime();
      }
      if (!eligible) return false;
      const { error: updErr } = await this.getClient().from('users').update({ last_free_draw: nowIso }).eq('id', id);
      if (updErr) throw updErr;
      return true;
    }
    return data === true;
  }

  async syncFreeDrawTickets(id: string, segmentStartIso: string | null, maxStack: number, intervalHours: number): Promise<User | null> {
    const safeMaxStack = Math.max(1, Math.floor(maxStack || 1));
    const { data, error } = await this.getClient().rpc('sync_free_draw_tickets', {
      p_id: id,
      p_segment_start: segmentStartIso,
      p_max_stack: safeMaxStack,
      p_interval_hours: Math.max(0, Number(intervalHours || 0))
    });

    if (error) {
      console.warn('[Supabase] sync_free_draw_tickets RPC 실패, 폴백 사용:', error.message);
      const current = await this.findById(id);
      if (!current) return null;

      if (segmentStartIso !== null) {
        const currentTickets = Number(current.free_draw_tickets || 0);
        const shouldGrant = !current.last_free_draw || new Date(current.last_free_draw).getTime() < new Date(segmentStartIso).getTime();
        if (shouldGrant) {
          const diffMs = current.last_free_draw
            ? new Date(segmentStartIso).getTime() - new Date(current.last_free_draw).getTime()
            : 0;
          const intervalMs = Math.max(1, Number(intervalHours || 1)) * 60 * 60 * 1000;
          const grantCount = current.last_free_draw ? Math.max(1, Math.floor(diffMs / intervalMs)) : 1;
          const nextTickets = Math.min(safeMaxStack, currentTickets + grantCount);
          const { error: updErr } = await this.getClient()
            .from('users')
            .update({ free_draw_tickets: nextTickets, last_free_draw: segmentStartIso })
            .eq('id', id);
          if (updErr) throw updErr;
          return { ...current, free_draw_tickets: nextTickets, last_free_draw: segmentStartIso };
        }
      }
      return current;
    }

    const row = Array.isArray(data) ? data[0] : data;
    return row ? row as User : null;
  }

  async addBonusFreeDrawTickets(id: string, amount: number): Promise<void> {
    const qty = Math.max(0, Math.floor(amount || 0));
    if (qty <= 0) return;

    const { error } = await this.getClient().rpc('add_bonus_free_draw_tickets', {
      p_user_id: id,
      p_amount: qty
    });
    if (error) {
      console.warn('[Supabase] add_bonus_free_draw_tickets RPC 실패, 폴백 사용:', error.message);
      const current = await this.findById(id);
      if (!current) throw new Error('무료 소환 티켓을 지급할 사용자를 찾을 수 없습니다.');
      const { error: updErr } = await this.getClient()
        .from('users')
        .update({ bonus_free_draw_tickets: Number(current.bonus_free_draw_tickets || 0) + qty })
        .eq('id', id);
      if (updErr) throw updErr;
    }
  }

  async deleteAccount(id: string): Promise<void> {
    const { error } = await this.getClient().rpc('delete_user_account', { p_user_id: id });
    if (!error) return;

    console.warn('[Supabase] delete_user_account RPC 실패, 폴백 사용:', error.message);
    const client = this.getClient();
    const { data: deletingUser } = await client
      .from('users')
      .select('username, avatar_url, point')
      .eq('id', id)
      .maybeSingle();
    const deleteEq = async (table: string, column: string) => {
      const { error: deleteError } = await client.from(table).delete().eq(column, id);
      if (deleteError) throw deleteError;
    };

    await client.from('deleted_user_accounts').upsert({
      user_id: id,
      deleted_at: new Date().toISOString(),
      username_snapshot: deletingUser?.username || null,
      avatar_url_snapshot: deletingUser?.avatar_url || null,
      point_at_deletion: deletingUser?.point ?? null
    }).then(({ error }) => {
      if (!error) return;
      console.warn('[Supabase] deleted_user_accounts 스냅샷 기록 실패, 기본 tombstone으로 재시도:', error.message);
      return client.from('deleted_user_accounts').upsert({
        user_id: id,
        deleted_at: new Date().toISOString()
      }).then(({ error: fallbackError }) => {
        if (fallbackError) console.warn('[Supabase] deleted_user_accounts 기록 실패:', fallbackError.message);
      });
    });

    await client.from('market_listings').update({ buyer_id: null }).eq('buyer_id', id);
    await deleteEq('market_listings', 'seller_id');
    await client.from('trades').delete().or(`sender_id.eq.${id},receiver_id.eq.${id}`);
    await client.from('user_blocks').delete().or(`blocker_id.eq.${id},blocked_id.eq.${id}`);
    await client.from('friend_requests').delete().or(`requester_id.eq.${id},receiver_id.eq.${id}`);
    await client.from('friendships').delete().or(`user_a_id.eq.${id},user_b_id.eq.${id}`);
    await client.from('chat_rooms').update({
      closed_at: new Date().toISOString(),
      closed_by_user_id: id,
      deleted_for_a: true,
      updated_at: new Date().toISOString()
    }).eq('user_a_id', id);
    await client.from('chat_rooms').update({
      closed_at: new Date().toISOString(),
      closed_by_user_id: id,
      deleted_for_b: true,
      updated_at: new Date().toISOString()
    }).eq('user_b_id', id);
    await deleteEq('notifications', 'user_id');
    await deleteEq('push_subscriptions', 'user_id');
    await deleteEq('coupon_logs', 'user_id');
    await deleteEq('card_reports', 'reporter_id');
    await deleteEq('user_titles', 'user_id');
    await deleteEq('user_cosmetics', 'user_id');
    await deleteEq('shop_purchases', 'user_id');
    await deleteEq('user_minigame_tickets', 'user_id');
    await deleteEq('minigame_sessions', 'user_id');
    await deleteEq('user_cards', 'user_id');
    await client.from('streamers').update({ registered_by: null }).eq('registered_by', id);

    const { error: userDeleteError } = await client.from('users').delete().eq('id', id);
    if (userDeleteError) throw userDeleteError;
  }

  async findDeletedAccount(id: string): Promise<DeletedUserAccount | null> {
    const { data, error } = await this.getClient()
      .from('deleted_user_accounts')
      .select('user_id, deleted_at, username_snapshot, avatar_url_snapshot, point_at_deletion')
      .eq('user_id', id)
      .maybeSingle();
    if (error) {
      console.warn('[Supabase] deleted_user_accounts 조회 실패:', error.message);
      return null;
    }
    return data as DeletedUserAccount | null;
  }

  async updateLastFreeDraw(id: string, time: string): Promise<void> {
    const { error } = await this.getClient()
      .from('users')
      .update({ last_free_draw: time })
      .eq('id', id);

    if (error) throw error;
  }

  async updateProfile(id: string, username: string, avatarUrl: string | null, accessToken?: string | null, refreshToken?: string | null): Promise<void> {
    const updatePayload: any = { username, avatar_url: avatarUrl };
    if (accessToken !== undefined) updatePayload.access_token = accessToken;
    if (refreshToken !== undefined) updatePayload.refresh_token = refreshToken;

    const { error } = await this.getClient()
      .from('users')
      .update(updatePayload)
      .eq('id', id);

    if (error) throw error;
  }

  async updateTokens(id: string, accessToken: string | null, refreshToken: string | null, tokenExpiresAt: string | null): Promise<void> {
    const { error } = await this.getClient()
      .from('users')
      .update({ access_token: accessToken, refresh_token: refreshToken, token_expires_at: tokenExpiresAt })
      .eq('id', id);
    if (error) throw error;
  }

  async updateLastSeen(id: string, seenAt: string): Promise<void> {
    const { error } = await this.getClient()
      .from('users')
      .update({ last_seen_at: seenAt })
      .eq('id', id);
    if (error) throw error;
  }

  async updateRepresentativeCard(id: string, channelId: string | null, star: number | null): Promise<void> {
    const { error } = await this.getClient()
      .from('users')
      .update({ representative_card_channel_id: channelId, representative_card_star: star })
      .eq('id', id);
    if (error) throw error;
  }

  async updateStatusMessage(id: string, message: string | null): Promise<void> {
    const { error } = await this.getClient()
      .from('users')
      .update({ status_message: message })
      .eq('id', id);
    if (error) throw error;
  }

  async count(): Promise<number> {
    const { count, error } = await this.getClient()
      .from('users')
      .select('*', { count: 'exact', head: true });
    if (error) return 0;
    return count || 0;
  }

  // ---- 유저 차단 ----
  async blockUser(blockerId: string, blockedId: string): Promise<void> {
    const { error } = await this.getClient()
      .from('user_blocks')
      .upsert({ blocker_id: blockerId, blocked_id: blockedId }, { onConflict: 'blocker_id,blocked_id' });
    if (error) throw error;
  }
  async unblockUser(blockerId: string, blockedId: string): Promise<void> {
    const { error } = await this.getClient()
      .from('user_blocks')
      .delete()
      .eq('blocker_id', blockerId)
      .eq('blocked_id', blockedId);
    if (error) throw error;
  }
  async getBlockedUsers(blockerId: string): Promise<User[]> {
    const { data, error } = await this.getClient()
      .from('user_blocks')
      .select('created_at, blocked:users!user_blocks_blocked_id_fkey(*)')
      .eq('blocker_id', blockerId)
      .order('created_at', { ascending: false });
    if (error || !data) return [];
    return data.map((r: any) => r.blocked).filter(Boolean) as User[];
  }
  async isBlocked(blockerId: string, blockedId: string): Promise<boolean> {
    const { data, error } = await this.getClient()
      .from('user_blocks')
      .select('blocker_id', { head: false })
      .eq('blocker_id', blockerId)
      .eq('blocked_id', blockedId)
      .limit(1);
    if (error || !data) return false;
    return data.length > 0;
  }
}

// 별(0~5성)별 커스텀 이미지 컬럼명 (인덱스 0 = 0성 = custom_image_url)

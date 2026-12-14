import { Request, Response } from 'express';
import {
  userRepository,
  streamerRepository,
  userCardRepository,
  systemConfigRepository,
  titleRepository
} from '../repositories';
import { IS_PRODUCTION } from '../config';
import { fuzzyScore } from '../utils/search';
import { fetchChzzkChannelProfile, getValidUserAccessToken, fetchChzzkUserProfile, isPlaceholderProfileImageUrl } from '../services/chzzkService';
import { clearSessionCookie } from '../services/sessionCookie';
import { getActiveAccountInteractionRestriction } from '../services/accountInteractionRestriction';
import { syncUserSubscriptionTitles } from '../services/subscriptionTitleService';
import { createUserSessionEnrichment } from '../services/userSessionEnrichment';
import { recordAchievementEvent } from '../services/achievementService';
import { compactUserCards } from '../services/userCardsCompactService';
import { getStickersByCard } from '../services/cardStickers';

const DRAW_LOCKS = new Set<string>();
const userCardsInFlight = new Map<string, Promise<any[]>>();
const userCardGroupsInFlight = new Map<string, Promise<any[]>>();

type StreamerLiveStatusesPayload = {
  statuses: Record<string, boolean>;
  updated_at: string;
};

const requestedLiveStatusCacheTtl = Number(process.env.LIVE_STATUS_CACHE_TTL_MS || 12_000);
const LIVE_STATUS_CACHE_TTL_MS = Number.isFinite(requestedLiveStatusCacheTtl)
  ? Math.min(15_000, Math.max(10_000, requestedLiveStatusCacheTtl))
  : 12_000;
let liveStatusCache: { data: StreamerLiveStatusesPayload; expiresAt: number } | null = null;
let liveStatusInFlight: Promise<StreamerLiveStatusesPayload> | null = null;
let liveStatusCacheRevision = 0;

const loadStreamerLiveStatuses = (): Promise<StreamerLiveStatusesPayload> => {
  const now = Date.now();
  if (liveStatusCache && liveStatusCache.expiresAt > now) {
    return Promise.resolve(liveStatusCache.data);
  }
  if (liveStatusInFlight) return liveStatusInFlight;

  const requestRevision = liveStatusCacheRevision;
  const request = streamerRepository.findLiveStatuses()
    .then((rows) => {
      const statuses = Object.fromEntries(
        rows.map((row) => [row.channel_id, row.is_active] as const)
      );
      const data = { statuses, updated_at: new Date().toISOString() };
      if (liveStatusCacheRevision === requestRevision) {
        liveStatusCache = { data, expiresAt: Date.now() + LIVE_STATUS_CACHE_TTL_MS };
      }
      return data;
    })
    .finally(() => {
      if (liveStatusInFlight === request) liveStatusInFlight = null;
    });
  liveStatusInFlight = request;
  return request;
};

export const clearStreamerLiveStatusCache = () => {
  liveStatusCacheRevision++;
  liveStatusCache = null;
  liveStatusInFlight = null;
};

/**
 * 보관함·상점 등 이미 카드 데이터가 있는 화면에서 방송 배지만 덧씌우기 위한 경량 API입니다.
 * 브라우저/프록시에는 저장하지 않고 프로세스 내부에서만 짧게 합쳐 DB 반복 조회를 막습니다.
 */
export const getStreamerLiveStatuses = async (_req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store');
  try {
    return res.status(200).json(await loadStreamerLiveStatuses());
  } catch (err: any) {
    console.error('[PlayController] getStreamerLiveStatuses 에러:', err?.message || err);
    return res.status(500).json({
      error: 'InternalServerError',
      message: '방송 상태를 불러오지 못했습니다.'
    });
  }
};

// getUserMe는 /play/me 호출마다 치지직 외부 API로 프로필을 동기화해 왔습니다(외부 HTTP + DB write).
// 닉네임/프로필 이미지는 실시간성이 낮으므로 유저당 일정 주기에 1회만 동기화해 외부 호출을 절감합니다.
const PROFILE_SYNC_THROTTLE_MS = Math.max(60_000, Number(process.env.PROFILE_SYNC_THROTTLE_MS || 10 * 60_000));
const PROFILE_SYNC_CACHE_RETENTION_MS = Math.max(PROFILE_SYNC_THROTTLE_MS, Number(process.env.PROFILE_SYNC_CACHE_RETENTION_MS || 24 * 60 * 60_000));
const profileSyncAt = new Map<string, number>();
let drawPoolInFlight: Promise<any[]> | null = null;

const isDbStatementTimeout = (err: any): boolean => {
  return err?.code === '57014' || /statement timeout/i.test(String(err?.message || ''));
};

const findUserCardsCoalesced = (userId: string): Promise<any[]> => {
  const existing = userCardsInFlight.get(userId);
  if (existing) return existing;

  const request = userCardRepository.findByUserId(userId).then(async cards => {
    if (!cards.length) return cards;
    const placements = await getStickersByCard(userId);
    if (!placements.size) return cards;
    return cards.map(card => {
      const stickers = placements.get(Number(card.id));
      return stickers ? { ...card, stickers } : card;
    });
  }).finally(() => {
    if (userCardsInFlight.get(userId) === request) {
      userCardsInFlight.delete(userId);
    }
  });
  userCardsInFlight.set(userId, request);
  return request;
};

const findUserCardGroupsCoalesced = (userId: string): Promise<any[]> => {
  const existing = userCardGroupsInFlight.get(userId);
  if (existing) return existing;

  const request = userCardRepository.findInventoryGroupsByUserId(userId).finally(() => {
    if (userCardGroupsInFlight.get(userId) === request) {
      userCardGroupsInFlight.delete(userId);
    }
  });
  userCardGroupsInFlight.set(userId, request);
  return request;
};

export const clearUserCardsInFlight = (userId: string) => {
  userCardsInFlight.delete(userId);
  userCardGroupsInFlight.delete(userId);
  publicProfileCache.delete(userId);
  publicProfileInFlight.delete(userId);
};

const loadDrawPool = async (): Promise<any[]> => {
  if (drawPoolInFlight) return drawPoolInFlight;
  const request = streamerRepository.findAll().finally(() => {
    if (drawPoolInFlight === request) drawPoolInFlight = null;
  });
  drawPoolInFlight = request;
  return request;
};

export const clearDrawPoolCache = () => {
  drawPoolInFlight = null;
};

const pruneProfileSyncCache = (now = Date.now()) => {
  if (profileSyncAt.size < 1000) return;
  for (const [userId, syncedAt] of profileSyncAt) {
    if (now - syncedAt > PROFILE_SYNC_CACHE_RETENTION_MS) {
      profileSyncAt.delete(userId);
    }
  }
};

export const getPlayControllerStats = () => ({
  drawLocks: DRAW_LOCKS.size,
  userCardsInFlight: userCardsInFlight.size,
  userCardGroupsInFlight: userCardGroupsInFlight.size,
  profileSyncCache: profileSyncAt.size,
  drawPoolInFlight: !!drawPoolInFlight
});

const withUserDrawLock = async <T>(userId: string, task: () => Promise<T>): Promise<T> => {
  if (DRAW_LOCKS.has(userId)) {
    throw new Error('DRAW_IN_PROGRESS');
  }
  DRAW_LOCKS.add(userId);
  try {
    return await task();
  } finally {
    DRAW_LOCKS.delete(userId);
  }
};

const computeFreeDrawSegment = (intervalHours: number): { segmentStartIso: string | null; nextFreeDrawAt: string | null } => {
  if (!Number.isFinite(intervalHours) || intervalHours <= 0) {
    return { segmentStartIso: null, nextFreeDrawAt: null };
  }

  const now = new Date();
  const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const kstDate = new Date(now.getTime() + KST_OFFSET_MS);
  const kstYear = kstDate.getUTCFullYear();
  const kstMonth = kstDate.getUTCMonth();
  const kstDay = kstDate.getUTCDate();
  const midnightKstUtcMs = Date.UTC(kstYear, kstMonth, kstDay, 0, 0, 0) - KST_OFFSET_MS;
  const diffMs = now.getTime() - midnightKstUtcMs;
  const intervalMs = intervalHours * 60 * 60 * 1000;
  const count = Math.floor(diffMs / intervalMs);

  return {
    segmentStartIso: new Date(midnightKstUtcMs + count * intervalMs).toISOString(),
    nextFreeDrawAt: new Date(midnightKstUtcMs + (count + 1) * intervalMs).toISOString()
  };
};

const normalizeFreeDrawIntervalHours = (value: string, fallback = 24): number => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const isInactiveForThreeMonths = (lastLiveAt?: string | null): boolean => {
  if (!lastLiveAt) return false;
  const lastLiveMs = new Date(lastLiveAt).getTime();
  if (Number.isNaN(lastLiveMs)) return false;
  return lastLiveMs <= Date.now() - 90 * 24 * 60 * 60 * 1000;
};

const getDrawSettings = async () => {
  const drawCostStr = await systemConfigRepository.get('draw_cost', '10000');
  const drawCost = Math.max(0, parseInt(drawCostStr, 10) || 10000);
  const intervalStr = await systemConfigRepository.get('free_draw_interval', '24');
  const intervalHours = normalizeFreeDrawIntervalHours(intervalStr);
  const maxStackStr = await systemConfigRepository.get('free_draw_max_stack', '1');
  const freeDrawMaxStack = Math.max(1, parseInt(maxStackStr, 10) || 1);
  const { segmentStartIso } = computeFreeDrawSegment(intervalHours);
  return { drawCost, intervalHours, freeDrawMaxStack, segmentStartIso };
};

export function pickUniformStreamer<T>(streamers: T[], random = Math.random): T | undefined {
  return streamers[Math.floor(random() * streamers.length)];
}

async function drawFromPool(userId: string, streamers: any[], settings: Awaited<ReturnType<typeof getDrawSettings>>) {
  // A channel can disappear between reading the pool and acquiring its database lock.
  // Remove that candidate and draw uniformly from the remaining channels.
  const candidates = streamers.slice();
  while (candidates.length) {
    const streamer = pickUniformStreamer(candidates)!;
    const { segmentStartIso } = computeFreeDrawSegment(settings.intervalHours);
    const draw = await userCardRepository.drawAtomic(userId, streamer.channel_id, settings.drawCost,
      new Date().toISOString(), segmentStartIso, settings.freeDrawMaxStack, settings.intervalHours);
    if (draw.reason !== 'CHANNEL_NOT_FOUND') return { streamer, draw };
    candidates.splice(candidates.indexOf(streamer), 1);
  }
  return null;
}

function publicStreamer(streamer: any) {
  if (!streamer) return streamer;
  const { base_value, prev_value, activity_score, broadcast_multiplier, ...profile } = streamer;
  return profile;
}

const publicCard = (card: any) => card.streamer ? { ...card, streamer: publicStreamer(card.streamer) } : card;

const toDrawCardPayload = (draw: any, streamer: any) => ({
  id: draw.card?.id,
  channel_id: streamer.channel_id,
  serial_number: draw.card?.serial_number,
  acquired_at: new Date().toISOString(),
  streamer: publicStreamer(streamer)
});

// 유저당 throttle 주기 내 1회만 치지직 프로필을 동기화합니다(외부 HTTP + DB write 절감).
// user 객체를 제자리에서 갱신하므로 호출 측 응답에 최신 닉네임/이미지가 반영됩니다.
const maybeSyncChzzkProfile = async (userId: string, user: any): Promise<void> => {
  pruneProfileSyncCache();
  const last = profileSyncAt.get(userId) || 0;
  if (Date.now() - last < PROFILE_SYNC_THROTTLE_MS) return;
  // 동시 요청이 중복 동기화하지 않도록 시도 전에 낙관적으로 기록
  profileSyncAt.set(userId, Date.now());
  try {
    const accessToken = await getValidUserAccessToken(userId);
    if (!accessToken) return;
    const profile = await fetchChzzkUserProfile(userId, accessToken);
    if (!profile) return;
    const { nickname } = profile;
    const profileImageUrl = profile.profileImageUrl === undefined ? user.avatar_url : profile.profileImageUrl;
    if (user.username !== nickname || user.avatar_url !== profileImageUrl) {
      await userRepository.updateProfile(userId, nickname, profileImageUrl);
      user.username = nickname;
      user.avatar_url = profileImageUrl;
      console.log(`[PlayController] 유저 정보 업데이트 완료 (ID: ${userId}, 닉네임: ${nickname})`);
    }
  } catch (syncErr: any) {
    console.warn(`[PlayController] 유저 정보 로그인 동기화 실패 (기존 정보 사용):`, syncErr.message);
  }
};

const scheduleUserSessionEnrichment = createUserSessionEnrichment(async (userId, user: any) => {
  const results = await Promise.allSettled([
    maybeSyncChzzkProfile(userId, user),
    syncUserSubscriptionTitles(userId)
  ]);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}, error => console.warn('[UserSession] 프로필 동기화 실패:', error instanceof Error ? error.message : String(error)));

/**
 * 1. 현재 사용자 최신 세션 정보 반환 (포인트 동기화)
 */
export const getUserMe = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  }

  try {
    const user = await userRepository.findById(userId);
    if (!user) {
      return res.status(404).json({ error: 'NotFound', message: '사용자를 찾을 수 없습니다.' });
    }

    // 기존 프로필/칭호로 세션을 즉시 제공하고, 외부 서비스 동기화는 별도로 처리합니다.
    // 포인트와 무료 티켓은 아래에서 계속 최신 DB 값으로 계산합니다.
    scheduleUserSessionEnrichment(userId, user);
    const [[intervalStr, maxStackStr, drawCostStr], ownedTitles] = await Promise.all([
      Promise.all([
        systemConfigRepository.get('free_draw_interval', '24'),
        systemConfigRepository.get('free_draw_max_stack', '1'),
        systemConfigRepository.get('draw_cost', '10000')
      ]),
      titleRepository.findByUserId(userId)
    ]);

    const intervalHours = normalizeFreeDrawIntervalHours(intervalStr);
    const freeDrawMaxStack = Math.max(1, parseInt(maxStackStr, 10) || 1);
    const drawCost = Math.max(0, parseInt(drawCostStr, 10) || 10000);

    const { segmentStartIso, nextFreeDrawAt } = computeFreeDrawSegment(intervalHours);
    const syncedUser = await userRepository.syncFreeDrawTickets(user.id, segmentStartIso, freeDrawMaxStack, intervalHours);
    const effectiveUser = syncedUser || user;
    const freeDrawTickets = Number(effectiveUser.free_draw_tickets || 0);
    const bonusFreeDrawTickets = Number(effectiveUser.bonus_free_draw_tickets || 0);
    const isFreeDrawEligible = segmentStartIso === null || freeDrawTickets + bonusFreeDrawTickets > 0;

    const [deletedAccount] = await Promise.all([
      userRepository.findDeletedAccount(user.id)
    ]);
    const interactionRestrictedUntil = getActiveAccountInteractionRestriction(deletedAccount);
    const titles = ownedTitles.filter((title) => title.is_equipped);
    const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
    const kstDate = `${kst.getUTCFullYear()}-${String(kst.getUTCMonth() + 1).padStart(2, '0')}-${String(kst.getUTCDate()).padStart(2, '0')}`;
    recordAchievementEvent({
      eventKey: `login:daily:${user.id}:${kstDate}`,
      userId: user.id,
      eventType: 'login.daily',
      sourceType: 'auth',
      sourceId: kstDate,
      value: 1,
      metadata: { kst_date: kstDate },
      stats: { 'login.count': 1, 'login.daily.count': 1 },
      refreshSnapshots: true
    }).catch(() => undefined);

    return res.status(200).json({
      id: user.id,
      username: user.username,
      avatarUrl: user.avatar_url || `https://api.dicebear.com/10.x/fun-emoji/png?seed=${user.id}`,
      role: user.role,
      statusMessage: user.status_message || null,
      titles,
      ownedTitles,
      point: user.point,
      lastFreeDraw: effectiveUser.last_free_draw,
      freeDrawTickets,
      bonusFreeDrawTickets,
      ticketFragments: Number(effectiveUser.ticket_fragments ?? user.ticket_fragments ?? 0),
      freeDrawMaxStack,
      representativeCardChannelId: user.representative_card_channel_id || null,
      representativeCardStar: user.representative_card_star ?? null,
      drawCost,
      freeDrawInterval: intervalHours,
      isFreeDrawEligible,
      nextFreeDrawAt,
      interactionRestrictedUntil: interactionRestrictedUntil?.toISOString() || null
    });
  } catch (err: any) {
    console.error('[PlayController] getUserMe 에러:', err);
    return res.status(500).json({ error: 'InternalServerError', message: '서버 내부 오류가 발생했습니다.', details: IS_PRODUCTION ? undefined : err.message });
  }
};

export const deleteMyAccount = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  }

  const user = await userRepository.findById(userId);
  if (!user) {
    clearSessionCookie(res);
    return res.status(404).json({ error: 'NotFound', message: '이미 삭제되었거나 존재하지 않는 계정입니다.' });
  }

  const {
    confirmationText,
    userIdConfirm,
    irreversible,
    interactionRestrictionAccepted,
    rejoinCooldownAccepted
  } = req.body || {};
  const acceptedInteractionRestriction = interactionRestrictionAccepted === true || rejoinCooldownAccepted === true;
  if (
    confirmationText !== '회원 탈퇴'
    || userIdConfirm !== user.id
    || irreversible !== true
    || !acceptedInteractionRestriction
  ) {
    return res.status(400).json({
      error: 'BadRequest',
      message: '탈퇴 확인 문구, 계정 ID, 복구 불가 동의, 24시간 상호작용 제한 동의를 모두 정확히 입력해야 합니다.'
    });
  }

  try {
    await userRepository.deleteAccount(user.id);
    clearSessionCookie(res);
    return res.status(200).json({ message: '회원 탈퇴가 완료되었습니다. 계정 데이터가 삭제되었습니다.' });
  } catch (err: any) {
    console.error('[PlayController] deleteMyAccount 에러:', err);
    return res.status(500).json({ error: 'InternalServerError', message: '회원 탈퇴 처리 중 오류가 발생했습니다.', details: IS_PRODUCTION ? undefined : err.message });
  }
};

/**
 * 닉네임으로 유저 검색
 */
export const searchUsers = async (req: Request, res: Response) => {
  const keyword = String(req.query.keyword || '').trim();
  const selfId = (req as any).user?.id;
  if (keyword.length < 1) {
    return res.status(400).json({ error: 'BadRequest', message: '검색어가 필요합니다.' });
  }
  try {
    const users = await userRepository.searchByUsername(keyword, 12);
    const mapped = users
      .filter((u) => u.id !== selfId) // 자기 자신 제외
      .map((u) => ({
        id: u.id,
        username: u.username,
        avatar_url: u.avatar_url || `https://api.dicebear.com/10.x/fun-emoji/png?seed=${u.id}`
      }));
    return res.status(200).json(mapped);
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '유저 검색 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

/**
 * 특정 유저의 보유 카드 컬렉션(channel_id별 묶음) 조회
 */
export const getUserCollection = async (req: Request, res: Response) => {
  const { user_id } = req.params;
  if (!user_id) {
    return res.status(400).json({ error: 'BadRequest', message: '유저 ID가 필요합니다.' });
  }
  try {
    const cards = await userCardRepository.findByUserId(user_id);
    const requesterId = (req as any).user?.id;
    const visibleCards = requesterId === user_id ? cards : cards.filter((card: any) => !card.is_hidden);
    // 같은 스트리머라도 별(0~5성)별로 분리해 묶음
    const map: { [key: string]: any } = {};
    for (const c of visibleCards) {
      const star = c.star || 0;
      const key = `${c.channel_id}#${star}`;
      if (!map[key]) {
        map[key] = {
          channel_id: c.channel_id,
          star,
          count: 0,
          available_count: 0,
          streamer: publicStreamer(c.streamer)
        };
      }
      map[key].count += 1;
      if (!c.is_locked) map[key].available_count += 1;
    }
    // 채널명 → 별 오름차순 정렬
    const list = Object.values(map).sort((a: any, b: any) => {
      const an = a.streamer?.name || '', bn = b.streamer?.name || '';
      return an === bn ? a.star - b.star : an.localeCompare(bn);
    });
    res.set('Cache-Control', 'private, no-store');
    return res.status(200).json(list);
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '컬렉션 조회 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

/**
 * 차단 목록 조회
 */
export const getMyBlocks = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  try {
    const users = await userRepository.getBlockedUsers(userId);
    return res.status(200).json(users.map((u) => ({
      id: u.id,
      username: u.username,
      avatar_url: u.avatar_url || `https://api.dicebear.com/10.x/fun-emoji/png?seed=${u.id}`
    })));
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '차단 목록 조회 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

/**
 * 유저 차단 (닉네임으로 검색하여 차단)
 * Body: { user_id?: string, username?: string }
 */
export const blockUser = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  const { user_id, username } = req.body;
  if (!user_id && !(username && String(username).trim())) {
    return res.status(400).json({ error: 'BadRequest', message: '차단할 사용자를 지정해 주세요.' });
  }
  try {
    const target = user_id
      ? await userRepository.findById(String(user_id))
      : await userRepository.findByUsername(String(username).trim());
    if (!target) {
      return res.status(404).json({ error: 'NotFound', message: '해당 사용자를 찾을 수 없습니다.' });
    }
    if (target.id === userId) {
      return res.status(400).json({ error: 'BadRequest', message: '자기 자신은 차단할 수 없습니다.' });
    }
    await userRepository.blockUser(userId, target.id);
    return res.status(200).json({
      message: `${target.username}님을 차단했습니다. 해당 사용자는 회원님에게 친구 신청을 보낼 수 없습니다.`,
      blocked: { id: target.id, username: target.username }
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '차단 처리 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

/**
 * 유저 차단 해제
 */
export const unblockUser = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  const targetId = req.params.user_id;
  if (!targetId) return res.status(400).json({ error: 'BadRequest', message: '대상 사용자 ID가 필요합니다.' });
  try {
    await userRepository.unblockUser(userId, targetId);
    return res.status(200).json({ message: '차단을 해제했습니다.' });
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '차단 해제 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

/**
 * 유저 공개 프로필 조회 — 프로필 모달(닉네임/포인트/대표 카드/보유 카드 요약/총자산)
 */
const PUBLIC_PROFILE_CACHE_TTL = 30_000;
const publicProfileCache = new Map<string, { data: any; expiresAt: number }>();
const publicProfileInFlight = new Map<string, Promise<any>>();

export const getUserProfile = async (req: Request, res: Response) => {
  const { user_id } = req.params;
  if (!user_id) {
    return res.status(400).json({ error: 'BadRequest', message: '유저 ID가 필요합니다.' });
  }
  try {
    const now = Date.now();
    const cached = publicProfileCache.get(user_id);
    if (cached && cached.expiresAt > now) {
      res.set('Cache-Control', 'public, max-age=30');
      return res.status(200).json(cached.data);
    }
    const existing = publicProfileInFlight.get(user_id);
    if (existing) {
      const data = await existing;
      res.set('Cache-Control', 'public, max-age=30');
      return res.status(200).json(data);
    }

    const request = (async () => {
    const user = await userRepository.findById(user_id);
    if (!user) {
      return null;
    }
    const allCards = await findUserCardsCoalesced(user_id);
    const cards = allCards.filter((card: any) => !card.is_hidden);

    // 채널과 별 등급별로 수집 현황을 묶는다.
    const map: { [key: string]: any } = {};
    for (const c of cards) {
      const star = c.star || 0;
      const key = `${c.channel_id}#${star}`;
      if (!map[key]) {
        map[key] = {
          channel_id: c.channel_id,
          star,
          count: 0,
          streamer: publicStreamer(c.streamer)
        };
      }
      map[key].count += 1;
    }
    const collection = Object.values(map).sort((a: any, b: any) =>
      b.star - a.star || a.channel_id.localeCompare(b.channel_id)
    );

    // 대표 카드: 채널+별을 함께 식별. 레거시 데이터는 지정 채널 중 가장 높은 별을 사용.
    let repCard: any = null;
    const repChannel = user.representative_card_channel_id;
    const repStar = user.representative_card_star;
    const pool = repChannel
      ? cards.filter((c) =>
          c.channel_id === repChannel
          && (repStar == null || (c.star || 0) === repStar)
        )
      : cards;
    const candidates = (pool.length ? pool : cards).slice();
    candidates.sort((a, b) => {
      const sa = a.star || 0, sb = b.star || 0;
      if (sb !== sa) return sb - sa;
      return a.channel_id.localeCompare(b.channel_id)
        || Number(Boolean(b.stickers?.length)) - Number(Boolean(a.stickers?.length));
    });
    if (candidates.length) {
      const c = candidates[0];
      repCard = {
        channel_id: c.channel_id,
        star: c.star || 0,
        serial_number: c.streamer?.serial_number ?? null,
        streamer: publicStreamer(c.streamer),
        border: c.border || null,
        name_effect: c.name_effect || null,
        stickers: c.stickers || []
      };
    }

    const titles = (await titleRepository.findByUserId(user_id)).filter((title) => title.is_equipped);

    return {
      id: user.id,
      username: user.username,
      role: user.role,
      status_message: user.status_message || null,
      titles,
      avatar_url: user.avatar_url || `https://api.dicebear.com/10.x/fun-emoji/png?seed=${user.id}`,
      point: user.point,
      card_count: cards.length,
      unique_count: collection.length,
      representative_card: repCard,
      collection
    };
    })().then((data) => {
      if (data && publicProfileInFlight.get(user_id) === request) {
        publicProfileCache.set(user_id, { data, expiresAt: Date.now() + PUBLIC_PROFILE_CACHE_TTL });
        if (publicProfileCache.size > 300) {
          for (const [key, value] of publicProfileCache) {
            if (value.expiresAt <= Date.now()) publicProfileCache.delete(key);
          }
        }
      }
      return data;
    }).finally(() => {
      if (publicProfileInFlight.get(user_id) === request) publicProfileInFlight.delete(user_id);
    });
    publicProfileInFlight.set(user_id, request);
    const data = await request;
    if (!data) {
      return res.status(404).json({ error: 'NotFound', message: '사용자를 찾을 수 없습니다.' });
    }
    if (typeof res.set === 'function') {
      res.set('Cache-Control', 'public, max-age=30');
    } else if (typeof res.setHeader === 'function') {
      res.setHeader('Cache-Control', 'public, max-age=30');
    }
    return res.status(200).json(data);
  } catch (err: any) {
    console.error('[PlayController] getUserProfile 에러:', err);
    return res.status(500).json({ error: 'InternalServerError', message: '프로필 조회 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

export const getUserCards = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  }

  try {
    const cards = (await findUserCardsCoalesced(userId)).map(publicCard);
    res.set('Cache-Control', 'private, no-store');
    return res.status(200).json(req.query?.format === 'compact' ? compactUserCards(cards) : cards);
  } catch (err: any) {
    console.error('[PlayController] getUserCards 에러:', err);
    if (isDbStatementTimeout(err)) {
      res.set('Retry-After', '3');
      return res.status(503).json({
        error: 'DatabaseBusy',
        message: '카드 목록 조회가 지연되고 있습니다. 잠시 후 다시 시도해 주세요.',
        details: IS_PRODUCTION ? undefined : err.message
      });
    }
    return res.status(500).json({ error: 'InternalServerError', message: '서버 내부 오류가 발생했습니다.', details: IS_PRODUCTION ? undefined : err.message });
  }
};

export const getUserCardGroups = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  }

  try {
    const groups = (await findUserCardGroupsCoalesced(userId)).map(publicCard);
    res.set('Cache-Control', 'private, no-store');
    return res.status(200).json(groups);
  } catch (err: any) {
    console.error('[PlayController] getUserCardGroups 에러:', err);
    if (isDbStatementTimeout(err)) {
      res.set('Retry-After', '3');
      return res.status(503).json({
        error: 'DatabaseBusy',
        message: '카드 보관함 요약 조회가 지연되고 있습니다. 잠시 후 다시 시도해 주세요.',
        details: IS_PRODUCTION ? undefined : err.message
      });
    }
    return res.status(500).json({ error: 'InternalServerError', message: '서버 내부 오류가 발생했습니다.', details: IS_PRODUCTION ? undefined : err.message });
  }
};

export const updateMyStatusMessage = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  const message = typeof req.body?.status_message === 'string' ? req.body.status_message : '';
  if (message.length > 80) {
    return res.status(400).json({ error: 'BadRequest', message: '상태 메시지는 80자 이하로 입력해 주세요.' });
  }
  try {
    await userRepository.updateStatusMessage(userId, message);
    if (message.trim()) {
      recordAchievementEvent({
        eventKey: `profile:status:${userId}:${Date.now()}`,
        userId,
        eventType: 'profile.status_message.set',
        sourceType: 'profile',
        value: 1,
        stats: { 'profile.status_message.set': 1 },
        refreshSnapshots: true
      }).catch(() => undefined);
    }
    return res.status(200).json({ message: '상태 메시지를 저장했습니다.', status_message: message.trim() || null });
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '상태 메시지 저장 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

export const updateMyCardVisibility = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  const cardId = Number(req.params.card_id);
  if (!Number.isFinite(cardId)) return res.status(400).json({ error: 'BadRequest', message: '카드 ID가 올바르지 않습니다.' });
  try {
    clearUserCardsInFlight(userId);
    const ok = await userCardRepository.updateVisibility(userId, cardId, !!req.body?.hidden);
    if (!ok) return res.status(404).json({ error: 'NotFound', message: '보유 중인 카드를 찾을 수 없습니다.' });
    clearUserCardsInFlight(userId);
    recordAchievementEvent({
      eventKey: `card:visibility:${userId}:${cardId}:${req.body?.hidden ? 'hide' : 'show'}:${Date.now()}`,
      userId,
      eventType: 'card.visibility.update',
      sourceType: 'card',
      sourceId: cardId,
      value: 1,
      metadata: { hidden: !!req.body?.hidden },
      refreshSnapshots: true
    }).catch(() => undefined);
    return res.status(200).json({ message: req.body?.hidden ? '카드를 외부 공개에서 숨겼습니다.' : '카드 공개 숨김을 해제했습니다.' });
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '카드 숨김 설정 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

export const updateMyCardGroupVisibility = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });

  const channelId = typeof req.body?.channel_id === 'string' ? req.body.channel_id.trim() : '';
  const star = Number(req.body?.star ?? 0);
  const hidden = !!req.body?.hidden;
  if (!channelId) return res.status(400).json({ error: 'BadRequest', message: '스트리머 정보가 올바르지 않습니다.' });
  if (!Number.isInteger(star) || star < 0 || star > 5) {
    return res.status(400).json({ error: 'BadRequest', message: '카드 등급이 올바르지 않습니다.' });
  }

  try {
    clearUserCardsInFlight(userId);
    const updated = await userCardRepository.updateVisibilityByGroup(userId, channelId, star, hidden);
    if (updated <= 0) return res.status(404).json({ error: 'NotFound', message: '보유 중인 카드를 찾을 수 없습니다.' });
    clearUserCardsInFlight(userId);
    recordAchievementEvent({
      eventKey: `card:visibility-group:${userId}:${channelId}:${star}:${hidden ? 'hide' : 'show'}:${Date.now()}`,
      userId,
      eventType: 'card.visibility.update',
      sourceType: 'card_group',
      sourceId: `${channelId}#${star}`,
      value: updated,
      metadata: { channel_id: channelId, star, hidden },
      refreshSnapshots: true
    }).catch(() => undefined);
    return res.status(200).json({
      message: hidden
        ? `${updated}장의 카드를 외부 공개에서 숨겼습니다.`
        : `${updated}장의 카드 공개 숨김을 해제했습니다.`,
      updated
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '카드 숨김 설정 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

export const updateMyCardFavorite = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  const cardId = Number(req.params.card_id);
  if (!Number.isFinite(cardId)) return res.status(400).json({ error: 'BadRequest', message: '카드 ID가 올바르지 않습니다.' });
  try {
    clearUserCardsInFlight(userId);
    const ok = await userCardRepository.setFavorite(userId, cardId, !!req.body?.favorite);
    if (!ok) return res.status(404).json({ error: 'NotFound', message: '보유 중인 카드를 찾을 수 없습니다.' });
    clearUserCardsInFlight(userId);
    recordAchievementEvent({
      eventKey: `card:favorite:${userId}:${cardId}:${req.body?.favorite ? 'on' : 'off'}:${Date.now()}`,
      userId,
      eventType: 'card.favorite.update',
      sourceType: 'card',
      sourceId: cardId,
      value: 1,
      metadata: { favorite: !!req.body?.favorite },
      refreshSnapshots: true
    }).catch(() => undefined);
    return res.status(200).json({ message: req.body?.favorite ? '즐겨찾기에 고정했습니다.' : '즐겨찾기 고정을 해제했습니다.' });
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '즐겨찾기 설정 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

export const updateMyCardLock = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  const cardId = Number(req.params.card_id);
  if (!Number.isFinite(cardId)) return res.status(400).json({ error: 'BadRequest', message: '카드 ID가 올바르지 않습니다.' });
  try {
    const locked = !!req.body?.locked;
    clearUserCardsInFlight(userId);
    const ok = await userCardRepository.setLocked(userId, cardId, locked);
    if (!ok) return res.status(404).json({ error: 'NotFound', message: '보유 중인 카드를 찾을 수 없습니다.' });
    clearUserCardsInFlight(userId);
    recordAchievementEvent({
      eventKey: `card:lock:${userId}:${cardId}:${locked ? 'on' : 'off'}:${Date.now()}`,
      userId,
      eventType: 'card.lock.update',
      sourceType: 'card',
      sourceId: cardId,
      value: 1,
      metadata: { locked },
      refreshSnapshots: true
    }).catch(() => undefined);
    return res.status(200).json({ message: locked ? '카드를 잠갔습니다.' : '카드 잠금을 해제했습니다.', locked });
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '카드 잠금 설정 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

/**
 * 4. 카드 팩 1회 소환 (가챠 뽑기)
 */
export const drawCard = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  }

  try {
    return await withUserDrawLock(userId, async () => {
    const settings = await getDrawSettings();
    const { drawCost } = settings;
    const outcome = await drawFromPool(userId, await loadDrawPool(), settings);
    if (!outcome) return res.status(400).json({ error: 'EmptyPool', message: '소환할 스트리머가 없습니다.' });
    const { draw, streamer: luckyStreamer } = outcome;
    if (!draw.ok) {
      if (draw.reason === 'USER_NOT_FOUND') {
        return res.status(404).json({ error: 'NotFound', message: '사용자를 찾을 수 없습니다.' });
      }
      if (draw.reason === 'INSUFFICIENT_POINT') {
        return res.status(400).json({ error: 'BadRequest', message: `포인트가 부족합니다. (1회 뽑기: ${drawCost.toLocaleString()} P)` });
      }
      return res.status(500).json({ error: 'InternalServerError', message: '카드 뽑기 처리에 실패했습니다.' });
    }
    clearUserCardsInFlight(userId);
    recordAchievementEvent({
      eventKey: `card:draw:${userId}:${draw.card?.id || luckyStreamer.channel_id}`,
      userId,
      eventType: 'card.acquired',
      sourceType: 'gacha_draw',
      sourceId: draw.card?.id || luckyStreamer.channel_id,
      value: 1,
      metadata: { channel_id: luckyStreamer.channel_id, star: 0, free: !!draw.is_free },
      stats: { 'card.acquired.count': 1 },
      refreshSnapshots: true
    }).catch(() => undefined);

    return res.status(200).json({
      message: draw.is_free
        ? `무료 소환으로 ${luckyStreamer.name} 카드를 획득하였습니다!`
        : `${luckyStreamer.name} 카드를 획득하였습니다!`,
      points_left: draw.points_left,
      is_free: draw.is_free,
      free_draw_source: draw.free_draw_source,
      free_draw_tickets_left: draw.free_draw_tickets_left ?? 0,
      bonus_free_draw_tickets_left: draw.bonus_free_draw_tickets_left ?? 0,
      card: toDrawCardPayload(draw, luckyStreamer)
    });
    });
  } catch (err: any) {
    if (err.message === 'DRAW_IN_PROGRESS') {
      return res.status(429).json({ error: 'DrawInProgress', message: '이미 카드 소환이 진행 중입니다. 잠시 후 다시 시도해 주세요.' });
    }
    console.error('[PlayController] drawCard 에러:', err);
    return res.status(500).json({ error: 'InternalServerError', message: '서버 내부 오류가 발생했습니다.', details: IS_PRODUCTION ? undefined : err.message });
  }
};

export const drawCards = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  }

  const count = Math.max(1, Math.min(10, Math.floor(Number(req.body?.count || 10))));
  if (count !== 10) {
    return res.status(400).json({ error: 'BadRequest', message: '10연차는 정확히 10회 소환만 지원합니다.' });
  }

  try {
    return await withUserDrawLock(userId, async () => {
      const settings = await getDrawSettings();
      const { drawCost, intervalHours, freeDrawMaxStack } = settings;
      const streamers = await loadDrawPool();
      if (streamers.length === 0) {
        return res.status(400).json({ error: 'BadRequest', message: '소환할 스트리머 정보가 없습니다. DB를 점검해 주세요.' });
      }

      const { segmentStartIso: latestSegmentStartIso } = computeFreeDrawSegment(intervalHours);
      const syncedUser = await userRepository.syncFreeDrawTickets(userId, latestSegmentStartIso, freeDrawMaxStack, intervalHours);
      const user = syncedUser || await userRepository.findById(userId);
      if (!user) {
        return res.status(404).json({ error: 'NotFound', message: '사용자를 찾을 수 없습니다.' });
      }

      const availableTickets = Number(user.free_draw_tickets || 0) + Number(user.bonus_free_draw_tickets || 0);
      const paidDraws = latestSegmentStartIso === null ? 0 : Math.max(0, count - availableTickets);
      const requiredPoint = paidDraws * drawCost;
      if (Number(user.point || 0) < requiredPoint) {
        return res.status(400).json({
          error: 'BadRequest',
          message: `10연차에 필요한 재화가 부족합니다. (필요 포인트: ${requiredPoint.toLocaleString()} P 또는 무료 티켓 10장)`
        });
      }

      const cards: any[] = [];
      let pointsLeft = Number(user.point || 0);
      let freeTicketsLeft = Number(user.free_draw_tickets || 0);
      let bonusTicketsLeft = Number(user.bonus_free_draw_tickets || 0);
      let freeCount = 0;
      let paidCount = 0;

      for (let i = 0; i < count; i++) {
        const outcome = await drawFromPool(userId, streamers, settings);
        if (!outcome) {
          if (cards.length) break;
          return res.status(400).json({ error: 'EmptyPool', message: '소환할 스트리머가 없습니다.' });
        }
        const { draw, streamer: luckyStreamer } = outcome;
        if (!draw.ok) {
          if (cards.length) break;
          return res.status(409).json({ error: draw.reason, message: '소환 재화가 변경되었습니다. 보유 현황을 확인해 주세요.' });
        }
        if (draw.is_free) freeCount += 1;
        else paidCount += 1;
        pointsLeft = draw.points_left ?? pointsLeft;
        freeTicketsLeft = draw.free_draw_tickets_left ?? freeTicketsLeft;
        bonusTicketsLeft = draw.bonus_free_draw_tickets_left ?? bonusTicketsLeft;
        cards.push({
          ...toDrawCardPayload(draw, luckyStreamer),
          is_free: !!draw.is_free,
          free_draw_source: draw.free_draw_source
        });
      }
      clearUserCardsInFlight(userId);
      recordAchievementEvent({
        eventKey: `card:draw-many:${userId}:${Date.now()}:${cards.length}`,
        userId,
        eventType: 'card.acquired',
        sourceType: 'gacha_draw_many',
        value: cards.length,
        metadata: { quantity: cards.length, free_count: freeCount },
        stats: { 'card.acquired.count': cards.length },
        refreshSnapshots: true
      }).catch(() => undefined);

      return res.status(200).json({
        message: `10연차 소환으로 카드 ${cards.length}장을 획득했습니다!`,
        count: cards.length,
        free_count: freeCount,
        paid_count: paidCount,
        points_spent: paidCount * drawCost,
        points_left: pointsLeft,
        free_draw_tickets_left: freeTicketsLeft,
        bonus_free_draw_tickets_left: bonusTicketsLeft,
        cards
      });
    });
  } catch (err: any) {
    if (err.message === 'DRAW_IN_PROGRESS') {
      return res.status(429).json({ error: 'DrawInProgress', message: '이미 카드 소환이 진행 중입니다. 잠시 후 다시 시도해 주세요.' });
    }
    console.error('[PlayController] drawCards 에러:', err);
    return res.status(500).json({ error: 'InternalServerError', message: '10연차 소환 처리에 실패했습니다.', details: IS_PRODUCTION ? undefined : err.message });
  }
};

/**
 * 5. 치지직 스트리머명 검색 API (비공식 치지직 검색 API 연동)
 */
export const searchChzzkStreamer = async (req: Request, res: Response) => {
  const { keyword } = req.query;
  if (!keyword) {
    return res.status(400).json({ error: 'BadRequest', message: '검색 키워드(keyword)가 필요합니다.' });
  }

  try {
    // 치지직 내부 비공식 검색 API 호출
    const response = await fetch(`https://api.chzzk.naver.com/service/v1/search/channels?keyword=${encodeURIComponent(keyword as string)}&size=8`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });

    if (!response.ok) {
      throw new Error(`치지직 채널 검색 실패: ${response.status}`);
    }

    const data = (await response.json()) as any;
    const channels = data.content?.data || [];
    const channelIds = channels.map((item: any) => item.channel.channelId);
    const registered = channelIds.length ? await streamerRepository.findByIds(channelIds) : [];
    const registeredIds = new Set(registered.map(streamer => streamer.channel_id));

    // 이름 변경이나 동명이인과 관계없이 채널 ID로 등록 여부를 판별합니다.
    const mapped = channels.map((item: any) => ({
      channelId: item.channel.channelId,
      isRegistered: registeredIds.has(item.channel.channelId),
      channelName: item.channel.channelName,
      channelImageUrl: item.channel.channelImageUrl,
      followerCount: item.channel.followerCount || 0,
      hasProfileImage: !isPlaceholderProfileImageUrl(item.channel.channelImageUrl)
    }));

    return res.status(200).json(mapped);
  } catch (err: any) {
    console.error('[PlayController] searchChzzkStreamer 에러:', err);
    return res.status(500).json({ error: 'InternalServerError', message: '서버 내부 오류가 발생했습니다.', details: IS_PRODUCTION ? undefined : err.message });
  }
};

/**
 * 6. 사용자가 수동으로 새로운 스트리머를 카드로 등록
 *
 * 보안: 클라이언트가 보낸 팔로워 수/이름/이미지를 신뢰하지 않고, 서버에서 치지직 API로
 * 직접 조회한 치지직 프로필로 등록 자격을 확인합니다.
 */
export const registerStreamer = async (req: Request, res: Response) => {
  const channelId = String(req.body?.channelId || '').trim();

  if (!channelId) {
    return res.status(400).json({ error: 'BadRequest', message: '스트리머 채널 ID가 필요합니다.' });
  }

  try {
    const actorId = String((req as any).user?.id || '').trim();
    const isSelfRegistration = actorId === channelId;

    // 중복 체크
    const exists = await streamerRepository.findById(channelId);
    if (exists) {
      return res.status(400).json({ error: 'Conflict', message: '이미 카드로 등록되어 있는 스트리머입니다.' });
    }

    const registrationBlocked = await streamerRepository.isRegistrationBlocked(channelId);
    if (registrationBlocked && !isSelfRegistration) {
      return res.status(403).json({
        error: 'RegistrationBlocked',
        message: '본인 카드 삭제 요청에 따라 재등록이 제한된 스트리머입니다.'
      });
    }

    // 치지직 API로 권위 있는 프로필을 서버측에서 직접 조회 (실패 시 throw)
    let profile;
    try {
      profile = await fetchChzzkChannelProfile(channelId, true);
    } catch {
      return res.status(404).json({
        error: 'ChannelNotFound',
        message: '치지직에서 해당 채널 정보를 확인할 수 없습니다. 채널 ID를 다시 확인해 주세요.'
      });
    }

    const verifiedName = profile.name;
    const verifiedFollowerCount = profile.followerCount;
    const verifiedLogoUrl = profile.logoUrl;

    if (isPlaceholderProfileImageUrl(verifiedLogoUrl)) {
      return res.status(400).json({
        error: 'MissingProfileImage',
        message: '프로필 이미지가 설정되지 않은 스트리머는 카드로 등록할 수 없습니다.'
      });
    }

    if (!profile.openLive && isInactiveForThreeMonths(profile.lastLiveAt)) {
      return res.status(400).json({
        error: 'InactiveStreamer',
        message: '마지막 방송일이 3개월 이상 지난 스트리머는 카드로 등록할 수 없습니다.'
      });
    }

    // README 명세 기준 팔로워 150명 이상의 스트리머만 등록 가능하도록 서버 검증값으로 차단 필터 적용
    if (verifiedFollowerCount < 150) {
      return res.status(400).json({
        error: 'InsufficientFollowers',
        message: '치지직 카드 등록 정책에 따라 팔로워 수가 150명 이상인 스트리머만 카드로 등록할 수 있습니다.'
      });
    }

    // 스트리머용 시리얼 넘버 할당 (1 ~ 9999 중 비어있는 가장 작은 번호 자동 매칭)
    const allocatedStreamerSns = await streamerRepository.findAllocatedStreamerSerialNumbers();
    const allocatedSet = new Set(allocatedStreamerSns);
    let serialNumber = 1;
    for (let i = 1; i <= 9999; i++) {
      if (!allocatedSet.has(i)) {
        serialNumber = i;
        break;
      }
    }

    const newStreamer = {
      channel_id: channelId,
      name: verifiedName,
      logo_url: verifiedLogoUrl || null,
      custom_image_url: null,
      is_image_banned: false,
      follower_count: verifiedFollowerCount,
      is_active: profile.openLive,
      last_broadcast_at: profile.openLive ? new Date().toISOString() : (profile.lastLiveAt || null),
      serial_number: serialNumber,
      registered_by: actorId || null // 등록한 유저 ID 기록 (Null 가능)
    };
    await streamerRepository.save(newStreamer);
    clearDrawPoolCache();
    const achievementActorId = actorId || newStreamer.registered_by;
    if (achievementActorId) {
      recordAchievementEvent({
        eventKey: `streamer:register:${achievementActorId}:${newStreamer.channel_id}`,
        userId: achievementActorId,
        eventType: 'streamer.registered',
        sourceType: 'streamer',
        sourceId: newStreamer.channel_id,
        value: 1,
        metadata: { channel_id: newStreamer.channel_id }
      }).catch(() => undefined);
    }

    return res.status(200).json({
      message: `${verifiedName} 스트리머가 신규 카드 리스트로 성공적으로 등록되었습니다.`,
      streamer: publicStreamer(newStreamer)
    });
  } catch (err: any) {
    console.error('[PlayController] registerStreamer 에러:', err);
    if (err?.message === 'STREAMER_ALREADY_EXISTS') {
      return res.status(409).json({ error: 'Conflict', message: '이미 카드로 등록되어 있는 스트리머입니다.' });
    }
    if (err?.message === 'STREAMER_REGISTRATION_BLOCKED') {
      return res.status(403).json({
        error: 'RegistrationBlocked',
        message: '본인 카드 삭제 요청에 따라 재등록이 제한된 스트리머입니다.'
      });
    }
    return res.status(500).json({ error: 'InternalServerError', message: '서버 내부 오류가 발생했습니다.', details: IS_PRODUCTION ? undefined : err.message });
  }
};

/**
 * 7. 카드 판매 및 일괄 판매 처리 API
 * POST /api/cards/sell
 * Body: { request_id: string, items: Array<{ channelId: string, star: number, count: number }> }
 */
export const sellCards = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  }

  const { items, request_id: requestId } = req.body || {};
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(requestId)) {
    return res.status(400).json({ error: 'InvalidRequestId', message: '판매 요청 ID가 필요합니다.' });
  }
  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'BadRequest', message: '판매할 카드 목록(items)이 필요합니다.' });
  }

  try {
    // 동일 채널+별 항목을 먼저 합쳐 중복 입력의 반복 쿼리와 트랜잭션 중단을 막는다.
    const requestedByKey = new Map<string, { channelId: string; star: number; count: number }>();
    for (const item of items) {
      const channelId = typeof item?.channelId === 'string' ? item.channelId.trim() : '';
      const star = Number(item?.star);
      const count = item?.count;
      if (!channelId || !Number.isInteger(star) || star < 0 || star > 5 || !Number.isSafeInteger(count) || count <= 0) {
        return res.status(400).json({ error: 'BadRequest', message: '올바른 channelId, 별 등급(0~5), 수량이 필요합니다.' });
      }
      const key = `${channelId}#${star}`;
      const previous = requestedByKey.get(key);
      const nextCount = (previous?.count || 0) + count;
      if (!Number.isSafeInteger(nextCount)) {
        return res.status(400).json({ error: 'BadRequest', message: '판매 수량이 너무 큽니다.' });
      }
      requestedByKey.set(key, { channelId, star, count: nextCount });
    }

    const result = await userCardRepository.sellCardsAtomic(userId, requestId, [...requestedByKey.values()]);
    clearUserCardsInFlight(userId);
    await recordAchievementEvent({
      eventKey: `card:sell:${userId}:${requestId}`,
      userId,
      eventType: 'card.sold',
      sourceType: 'card_sell',
      sourceId: requestId,
      value: result.fragments_earned,
      metadata: { quantity: result.fragments_earned, ...result },
      stats: {
        'card.sold.count': result.fragments_earned,
        'card.sold.fragments': result.fragments_earned,
        'card.sold.tickets': result.tickets_granted
      },
      refreshSnapshots: true
    });
    return res.status(200).json({ message: `카드 ${result.fragments_earned}장을 판매했습니다.`, ...result });
  } catch (err: any) {
    if (err?.message === 'REQUEST_ID_CONFLICT') {
      return res.status(409).json({ error: 'RequestIdConflict', message: '다른 판매에 사용한 요청 ID입니다.' });
    }
    if (err?.message === 'USER_NOT_FOUND') {
      return res.status(404).json({ error: 'NotFound', message: '사용자를 찾을 수 없습니다.' });
    }
    // 검증 통과 후에도 보유 현황이 변경(경합/오래된 화면)되어 RPC가 CARD_SHORTAGE를 던질 수 있습니다.
    // 이 경우 500 대신 명확한 409로 안내합니다.
    if (err?.message === 'CARD_SHORTAGE') {
      return res.status(409).json({
        error: 'InsufficientCards',
        message: '판매하려는 카드의 수량이 부족합니다. 보유 현황이 변경되었을 수 있으니 새로고침 후 다시 시도해 주세요.'
      });
    }
    console.error('[PlayController] sellCards 에러:', err);
    return res.status(500).json({ error: 'InternalServerError', message: '서버 내부 오류가 발생했습니다.', details: IS_PRODUCTION ? undefined : err.message });
  }
};

/**
 * 카드 한계돌파: 대상 카드 별 상승 + 같은 스트리머 카드 재료 소모
 * POST /api/cards/fuse  Body: { channel_id, star, materials?: [{ star, count }] }
 */
export const fuseCards = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });

  const { channel_id, star, materials } = req.body;
  const starNum = Number(star) || 0;
  if (!channel_id) return res.status(400).json({ error: 'BadRequest', message: '합성할 카드(channel_id)가 필요합니다.' });
  if (starNum < 0 || starNum >= 5) return res.status(400).json({ error: 'BadRequest', message: '0~4성 카드만 합성할 수 있습니다.' });

  if (materials != null && !Array.isArray(materials)) {
    return res.status(400).json({ error: 'BadRequest', message: '한계돌파 재료 형식이 올바르지 않습니다.' });
  }

  const materialMap = new Map<number, number>();
  const rawMaterials = Array.isArray(materials) ? materials : [{ star: 0, count: 1 }];
  for (const material of rawMaterials) {
    const materialStar = Math.floor(Number(material?.star));
    const materialCount = Math.floor(Number(material?.count));
    if (!Number.isFinite(materialStar) || !Number.isFinite(materialCount) || materialStar < 0 || materialStar > 4 || materialCount <= 0 || materialCount > 1000) {
      return res.status(400).json({ error: 'BadRequest', message: '한계돌파 재료는 0~4성 카드와 1개 이상의 수량만 선택할 수 있습니다.' });
    }
    materialMap.set(materialStar, (materialMap.get(materialStar) || 0) + materialCount);
  }

  const normalizedMaterials = Array.from(materialMap.entries()).map(([materialStar, count]) => ({ star: materialStar, count }));
  const fuseGain = normalizedMaterials.reduce((sum, material) => sum + ((material.star + 1) * material.count), 0);
  const resultStar = starNum + fuseGain;
  if (fuseGain <= 0) {
    return res.status(400).json({ error: 'BadRequest', message: '한계돌파에 사용할 재료 카드를 선택해 주세요.' });
  }
  if (resultStar > 5) {
    return res.status(400).json({
      error: 'BadRequest',
      reason: 'EXCEEDS_MAX_STAR',
      message: `선택한 재료를 모두 합치면 ${resultStar}성이 되어 최고 등급(5성)을 초과합니다. 재료 수량을 줄여 주세요.`
    });
  }

  try {
    const result = await userCardRepository.fuse(userId, channel_id, starNum, normalizedMaterials);
    if (!result.ok) {
      let msg = '한계돌파에 실패했습니다.';
      if (result.reason === 'MAX_STAR') msg = '이미 최고 등급(5성)입니다.';
      else if (result.reason === 'NO_TARGET') msg = `${starNum}성 카드를 보유하고 있지 않습니다.`;
      else if (result.reason === 'NO_FODDER') msg = '한계돌파에 사용할 수 있는 재료 카드가 부족합니다. 잠근 카드는 사용할 수 없습니다.';
      else if (result.reason === 'INVALID_MATERIALS') msg = '한계돌파 재료 선택이 올바르지 않습니다.';
      else if (result.reason === 'EXCEEDS_MAX_STAR') msg = '선택한 재료를 모두 합치면 최고 등급(5성)을 초과합니다.';
      return res.status(400).json({ error: 'FuseFailed', reason: result.reason, message: msg });
    }
    clearUserCardsInFlight(userId);
    recordAchievementEvent({
      eventKey: `card:fuse:${userId}:${channel_id}:${starNum}:${Date.now()}`,
      userId,
      eventType: 'card.fused',
      sourceType: 'card_fuse',
      sourceId: channel_id,
      value: 1,
      metadata: { channel_id, previous_star: starNum, new_star: result.newStar || 0 },
      stats: {
        'card.fused.count': 1,
        ...(Number(result.newStar || 0) >= 5 ? { 'card.star.5.count': 1 } : {})
      },
      refreshSnapshots: true
    }).catch(() => undefined);
    return res.status(200).json({ message: `한계돌파 성공! ${result.newStar}성 카드가 되었습니다. ⭐`, new_star: result.newStar });
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '합성 처리 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

export const getStreamerDetail = async (req: Request, res: Response) => {
  try {
    const streamer = await streamerRepository.findById(req.params.channel_id);
    if (!streamer) return res.status(404).json({ error: 'NotFound', message: '스트리머 정보를 찾을 수 없습니다.' });
    res.set('Cache-Control', 'private, no-store');
    return res.status(200).json({ streamer: publicStreamer(streamer) });
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '스트리머 상세 조회에 실패했습니다.' });
  }
};

/**
 * 9. 대표 카드 설정/해제
 * POST /api/users/me/representative  Body: { channel_id: string | null, star: number | null }
 */
export const setRepresentativeCard = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  }

  const { channel_id } = req.body;
  const star = channel_id ? Number(req.body.star) : null;

  try {
    if (channel_id) {
      if (!Number.isInteger(star) || star! < 0 || star! > 5) {
        return res.status(400).json({ error: 'BadRequest', message: '대표 카드의 별 등급(0~5)이 필요합니다.' });
      }
      // 본인이 해당 스트리머의 해당 별 카드를 1장 이상 보유하고 있는지 검증
      const cards = await userCardRepository.findByUserId(userId);
      const owns = cards.some((c) => c.channel_id === channel_id && (c.star || 0) === star);
      if (!owns) {
        return res.status(400).json({ error: 'BadRequest', message: '보유하지 않은 카드는 대표 카드로 설정할 수 없습니다.' });
      }
      await userRepository.updateRepresentativeCard(userId, channel_id, star);
    } else {
      // null 전달 시 대표 카드 해제
      await userRepository.updateRepresentativeCard(userId, null, null);
    }
    if (channel_id) {
      recordAchievementEvent({
        eventKey: `profile:representative:${userId}:${channel_id}:${star}:${Date.now()}`,
        userId,
        eventType: 'profile.representative.set',
        sourceType: 'profile',
        sourceId: channel_id,
        value: 1,
        metadata: { channel_id, star },
        stats: { 'profile.representative.set': 1 },
        refreshSnapshots: true
      }).catch(() => undefined);
    }

    return res.status(200).json({
      message: channel_id ? '대표 카드가 설정되었습니다.' : '대표 카드가 해제되었습니다.',
      representative_card_channel_id: channel_id || null,
      representative_card_star: star
    });
  } catch (err: any) {
    console.error('[PlayController] setRepresentativeCard 에러:', err);
    return res.status(500).json({ error: 'InternalServerError', message: '대표 카드 설정에 실패했습니다.', details: IS_PRODUCTION ? undefined : err.message });
  }
};

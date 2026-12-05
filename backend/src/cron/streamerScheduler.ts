import cron from 'node-cron';
import { streamerRepository } from '../repositories';
import { sendPushToUser } from '../controllers/pushController';
import type { Streamer, StreamerScheduleResult } from '../repositories/interfaces';
import {
  fetchChzzkChannelProfile,
  fetchChzzkLiveStatus,
  ChzzkLiveStatus,
  ChzzkProfile,
} from '../services/chzzkService';
import { acquireSchedulerLock } from '../services/schedulerLock';
import { publishRealtimeEvent } from '../services/realtimeStream';
import {
  clearDrawPoolCache,
  clearStreamerLiveStatusCache
} from '../controllers/playController';
import {
  formatCardDeletionCompensationReward,
  formatCardDeletionCompensationSummary
} from '../services/cardDeletionCompensation';
import { settleStreamerCardDeletion } from '../services/cardDeletionSettlement';
import { createRealtimeNotification } from '../services/notificationDelivery';

// 스케줄러 실행 주기(분). 크론 '*/2 * * * *'와 일치해야 방송 시간 누적이 정확합니다.
const SCHEDULE_INTERVAL_MINUTES = 2;

const readPositiveIntegerEnv = (name: string, fallback: number): number => {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Math.floor(Number(raw));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

// 오프라인 스트리머는 매 주기 전부가 아니라 N개 샤드로 나눠 순회 폴링합니다.
// (라이브 중인 스트리머는 항상 매 주기 폴링) → HTTP 호출량 대폭 절감.
const OFFLINE_POLL_SHARDS = readPositiveIntegerEnv('OFFLINE_POLL_SHARDS', 10); // 기본 10주기(약 20분)에 걸쳐 오프라인 1회 폴링
// 전체 프로필 폴링 사이에도 방송 시작은 빠르게 감지하도록, 훨씬 가벼운 live-status API만 별도 순회합니다.
const OFFLINE_LIVE_PROBE_SHARDS = readPositiveIntegerEnv('OFFLINE_LIVE_PROBE_SHARDS', 2); // 기본 최대 약 4분 내 시작 감지
const POLL_JITTER_MS = 30;              // 호출 버스트 완화용 소량 지터(ms)
const INACTIVE_STREAMER_PRUNE_DAYS = 90;
const POLL_FAILURE_BACKOFF_BASE_MS = 2 * 60 * 1000;
const POLL_FAILURE_BACKOFF_MAX_MS = 30 * 60 * 1000;

// 이전 주기가 끝나기 전 다음 크론이 겹쳐 실행되는 것을 막는 가드(오버랩 방지)
let isSyncRunning = false;
let scheduleCycle = 0;
const pollFailures = new Map<string, { count: number; until: number }>();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// channel_id를 안정적으로 0..(shards-1)로 분배 (오프라인 샤드 순회 폴링용)
const shardOf = (channelId: string, shards: number): number => {
  let h = 0;
  for (let i = 0; i < channelId.length; i++) h = (h * 31 + channelId.charCodeAt(i)) >>> 0;
  return h % shards;
};

const isPollingBackedOff = (channelId: string, now: number) => {
  const failure = pollFailures.get(channelId);
  if (!failure) return false;
  if (failure.until <= now) return false;
  return true;
};

const clearPollingFailure = (channelId: string) => {
  pollFailures.delete(channelId);
};

const registerPollingFailure = (channelId: string) => {
  const prev = pollFailures.get(channelId);
  const count = Math.min((prev?.count || 0) + 1, 8);
  const delay = Math.min(POLL_FAILURE_BACKOFF_BASE_MS * (2 ** (count - 1)), POLL_FAILURE_BACKOFF_MAX_MS);
  pollFailures.set(channelId, { count, until: Date.now() + delay });
};

const isThreeMonthsInactive = (lastLiveAt?: string | null): boolean => {
  if (!lastLiveAt) return false;
  const lastLiveMs = new Date(lastLiveAt).getTime();
  if (Number.isNaN(lastLiveMs)) return false;
  return lastLiveMs <= Date.now() - INACTIVE_STREAMER_PRUNE_DAYS * 24 * 60 * 60 * 1000;
};

const rewardHoldersAndDeleteStreamer = async (streamer: Streamer, reason: 'inactive' | 'not_found', lastLiveAt?: string) => {
  const compensation = await settleStreamerCardDeletion(streamer);

  for (const userCompensation of compensation.users) {
    const title = '보유 카드 삭제 및 보상 지급';
    const reward = formatCardDeletionCompensationReward(userCompensation);
    const body = reason === 'not_found'
      ? `'${streamer.name}' 카드 정보를 더 이상 불러올 수 없어 보유 카드 ${userCompensation.deleted_count.toLocaleString()}장이 정리되었고 ${reward}이 지급되었습니다.`
      : `'${streamer.name}' 카드가 최근 방송 없음으로 정리되어 보유 카드 ${userCompensation.deleted_count.toLocaleString()}장이 삭제되었고 ${reward}이 지급되었습니다.`;
    sendPushToUser(userCompensation.user_id, title, body, '/shop').catch(() => { /* 푸시 실패는 정산을 되돌리지 않습니다. */ });
    createRealtimeNotification({
      user_id: userCompensation.user_id,
      title,
      body,
      link: 'shop'
    }).catch(() => { /* 알림 실패는 정리 작업을 막지 않음 */ });
  }

  console.log(
    `[LiveStatusScheduler] 스트리머 삭제: ${streamer.name}(${streamer.channel_id}), ` +
    `reason=${reason}, lastLiveAt=${lastLiveAt || '-'}, 보상 ${compensation.affected_users}명(${formatCardDeletionCompensationSummary(compensation)})`
  );
};

/**
 * 등록된 스트리머의 방송 상태·팔로워·시세를 1주기 갱신합니다.
 * - 라이브 스트리머: 매 주기 HTTP 폴링
 * - 오프라인 스트리머: N개 샤드로 나눠 순회 폴링
 * - 폴링하지 않은 오프라인 스트리머: 느린 감가 UX를 해치지 않는 선에서 M주기마다 계산/기록
 * - 모든 DB 반영은 단일 트랜잭션/RPC로 일괄 처리
 * - 이전 주기 미완 시 이번 틱은 건너뜀(오버랩 방지)
 */
export const syncAllStreamersLiveStatus = async () => {
  if (isSyncRunning) {
    console.warn('[LiveStatusScheduler] 이전 주기가 아직 진행 중이라 이번 틱을 건너뜁니다(오버랩 방지).');
    return;
  }
  isSyncRunning = true;
  // 락 획득(Supabase RPC)도 try 안에서 처리합니다. 네트워크 오류로 reject되더라도
  // 미처리 Promise 거부로 프로세스가 죽거나 isSyncRunning이 영구히 묶이지 않도록 보호합니다.
  let releaseLock: (() => Promise<void>) | null = null;
  try {
    releaseLock = await acquireSchedulerLock('scheduler:streamer-live-status', 4 * 60 * 1000);
    if (!releaseLock) {
      console.warn('[LiveStatusScheduler] 다른 인스턴스가 동기화를 수행 중이라 이번 틱을 건너뜁니다.');
      return;
    }
    const cycle = scheduleCycle++;
    const streamers = await streamerRepository.findAll();
    if (streamers.length === 0) {
      console.log('[LiveStatusScheduler] 등록된 스트리머가 없어 동기화를 건너뜁니다.');
      return;
    }

    const results: StreamerScheduleResult[] = [];
    const pruneTargets: { streamer: Streamer; lastLiveAt: string; reason?: 'inactive' | 'not_found' }[] = [];

    // 1) 전체 프로필 폴링 대상과 방송 상태 전용 probe 대상, 계산 전용 대상을 분리합니다.
    const pollTargets: Streamer[] = [];
    const probeTargets: Streamer[] = [];
    const activeShard = cycle % OFFLINE_POLL_SHARDS;
    const activeProbeShard = cycle % OFFLINE_LIVE_PROBE_SHARDS;
    const nowMs = Date.now();
    for (const s of streamers) {
      const isActive = Boolean(s.is_active);
      const isBackedOff = isPollingBackedOff(s.channel_id, nowMs);
      const shouldPoll = (isActive || shardOf(s.channel_id, OFFLINE_POLL_SHARDS) === activeShard)
        && !isBackedOff;
      if (shouldPoll) pollTargets.push(s);
      else {
        if (!isActive && !isBackedOff && shardOf(s.channel_id, OFFLINE_LIVE_PROBE_SHARDS) === activeProbeShard) {
          probeTargets.push(s);
        }
        // 마지막 확인 상태가 LIVE인 채널은 외부 API backoff 중 OFFLINE으로 추측 갱신하지 않습니다.
        // 정상 응답을 다시 받을 때까지 마지막 상태를 보존해야 일시 오류가 LIVE 배지를 끄지 않습니다.
      }
    }

    // 2) 전체 프로필 대상이 아닌 오프라인 채널은 live-status만 조회합니다.
    //    OPEN으로 확인된 채널은 같은 주기의 전체 프로필 폴링 대상으로 즉시 승격합니다.
    const prefetchedLiveStatuses = new Map<string, ChzzkLiveStatus>();
    const promotedChannelIds = new Set<string>();
    let probeFailCount = 0;
    const PROBE_CONCURRENCY = Math.min(16, Math.max(4, Math.ceil(probeTargets.length / 50)));
    let probeCursor = 0;
    const probeWorker = async () => {
      while (probeCursor < probeTargets.length) {
        const streamer = probeTargets[probeCursor++];
        try {
          const liveStatus = await fetchChzzkLiveStatus(streamer.channel_id, true);
          clearPollingFailure(streamer.channel_id);
          if (liveStatus.openLive) {
            prefetchedLiveStatuses.set(streamer.channel_id, liveStatus);
            promotedChannelIds.add(streamer.channel_id);
            pollTargets.push(streamer);
          }
        } catch (err: any) {
          registerPollingFailure(streamer.channel_id);
          probeFailCount++;
          console.warn(`[LiveStatusScheduler] 방송 상태 probe 실패 (ID: ${streamer.channel_id}):`, err?.message || err);
        }
        if (POLL_JITTER_MS > 0) await sleep(Math.random() * POLL_JITTER_MS);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(PROBE_CONCURRENCY, probeTargets.length) }, () => probeWorker())
    );

    let liveCount = 0;
    let failCount = 0;
    const CONCURRENCY = Math.min(16, Math.max(4, Math.ceil(pollTargets.length / 25)));
    let cursor = 0;
    const worker = async () => {
      while (cursor < pollTargets.length) {
        const streamer = pollTargets[cursor++];
        try {
          const profile = await fetchChzzkChannelProfile(
            streamer.channel_id,
            true,
            prefetchedLiveStatuses.get(streamer.channel_id),
            true
          );
          clearPollingFailure(streamer.channel_id);

          if (!profile.openLive && isThreeMonthsInactive(profile.lastLiveAt || streamer.last_broadcast_at || null)) {
            pruneTargets.push({ streamer, lastLiveAt: profile.lastLiveAt || streamer.last_broadcast_at! });
            continue;
          }

          results.push({
            channel_id: streamer.channel_id,
            is_active: profile.openLive,
            follower_count: profile.followerCount,
            name: profile.name?.trim() || null,
            logo_url: profile.logoUrl || null,
            last_broadcast_at: profile.lastLiveAt || streamer.last_broadcast_at || null,
            add_minutes: profile.openLive ? SCHEDULE_INTERVAL_MINUTES : 0,
            add_broadcast_count: Number(profile.openLive && !streamer.is_active)
          });
          if (profile.openLive) liveCount++;
        } catch (err: any) {
          if (err?.statusCode === 404 || err?.statusCode === 410 || /\b(404|410)\b/.test(String(err?.message || ''))) {
            pruneTargets.push({ streamer, lastLiveAt: new Date().toISOString(), reason: 'not_found' });
            continue;
          }
          registerPollingFailure(streamer.channel_id);
          failCount++;
          console.error(`[LiveStatusScheduler] 스트리머 폴링 실패 (ID: ${streamer.channel_id}):`, err.message);
        }
        // 소량 지터로 호출 버스트 완화 (Chzzk 레이트리밋/차단 회피)
        if (POLL_JITTER_MS > 0) await sleep(Math.random() * POLL_JITTER_MS);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, pollTargets.length) }, () => worker())
    );

    // 5) DB 일괄 반영. Supabase에서는 내부적으로 작은 배치로 나눠 statement_timeout을 피합니다.
    if (results.length > 0) {
      const previousLiveStatuses = new Map(
        streamers.map((streamer) => [streamer.channel_id, Boolean(streamer.is_active)] as const)
      );
      const changedLiveStatuses = results
        .filter((result) => previousLiveStatuses.get(result.channel_id) !== result.is_active)
        .map((result) => ({ channel_id: result.channel_id, is_active: result.is_active }));
      await streamerRepository.bulkApplyScheduleResults(results);
      clearStreamerLiveStatusCache();
      publishRealtimeEvent('live', {
        reason: 'streamer_sync',
        scope: 'streamers',
        affects: ['streamer_live', 'user_live'],
        streamers: streamers.length,
        polled: pollTargets.length,
        live: liveCount,
        live_statuses: changedLiveStatuses
      });
    } else {
      console.log('[LiveStatusScheduler] 갱신할 방송 정보가 없습니다.');
    }
    let successfulPrunes = 0;
    for (const target of pruneTargets) {
      await rewardHoldersAndDeleteStreamer(target.streamer, target.reason || 'inactive', target.lastLiveAt).then(() => {
        successfulPrunes += 1;
      }).catch((err: any) => {
        console.error(`[LiveStatusScheduler] 장기 미방송 스트리머 정리 실패 (${target.streamer.channel_id}):`, err.message);
      });
    }
    if (successfulPrunes > 0) {
      clearDrawPoolCache();
      clearStreamerLiveStatusCache();
      publishRealtimeEvent('live', {
        reason: 'streamer_prune',
        scope: 'streamers',
        affects: ['streamer_live', 'user_live'],
        deleted_streamers: successfulPrunes
      });
    }
    console.log(
      `[LiveStatusScheduler] 동기화 완료: 총 ${streamers.length}명 ` +
      `(프로필폴링 ${pollTargets.length} / 상태probe ${probeTargets.length}(승격 ${promotedChannelIds.size}) / 라이브 ${liveCount} / ` +
      `삭제대상 ${pruneTargets.length} / ` +
      `실패 ${failCount + probeFailCount}(프로필 ${failCount}, probe ${probeFailCount}), 동시성 ${CONCURRENCY})`
    );
  } catch (error: any) {
    console.error('[LiveStatusScheduler] 동기화 중 치명적인 에러 발생:', error?.message || error);
    if (error?.cause) console.error('[LiveStatusScheduler] 상세 원인(cause):', error.cause);
  } finally {
    if (releaseLock) await releaseLock().catch(() => undefined);
    isSyncRunning = false;
  }
};

/**
 * 치지직 실시간 상태 폴링 스케줄러를 구동합니다. (매 2분마다 실행)
 */
export const startStreamerLiveStatusScheduler = () => {
  console.log('[LiveStatusScheduler] 치지직 방송 상태 폴링 스케줄러가 백그라운드에서 구동되었습니다. (2분 간격)');
  
  // 서버 시작 시 최초 1회 즉시 실행
  syncAllStreamersLiveStatus();

  // 2분마다 주기적으로 크론 스케줄 가동
  cron.schedule('*/2 * * * *', async () => {
    await syncAllStreamersLiveStatus();
  });
};

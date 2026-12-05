import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { __setSqliteDbForTest } from '../services/db';
import {
  initRepositories,
  couponRepository,
  minigameRepository,
  notificationRepository,
  reportRepository,
  streamerRepository,
  systemConfigRepository,
  titleRepository,
  userCardRepository,
  userRepository
} from '../repositories';
import { claimCoupon, expireCoupon } from '../controllers/couponController';
import {
  clearStreamerLiveStatusCache,
  getStreamerDetail,
  getStreamerLiveStatuses,
  getUserCollection,
  getUserProfile,
  sellCards
} from '../controllers/playController';
import {
  getMinigameRewards as getAdminMinigameRewards,
  setMinigameRewards as setAdminMinigameRewards
} from '../controllers/adminController';
import {
  buyItem,
  createItem,
  equipCosmetic,
  getActiveItems,
  getAllItems,
  getUserCosmeticCounts,
  getUserPurchases,
  unequipCosmetic,
  updateItem
} from '../services/shopService';
import { accountInteractionRestrictionMiddleware } from '../middlewares/accountInteractionRestriction';
import { settleStreamerCardDeletion } from '../services/cardDeletionSettlement';
import { subscribeRealtimeStream } from '../services/realtimeStream';

/**
 * 실제 in-memory SQLite( better-sqlite3 )에 init-db.sql 스키마를 적재하여
 * 리포지토리·서비스 로직을 모킹 없이 통합 검증합니다.
 */
const loadSchema = (db: Database.Database) => {
  const sqlPath = path.join(__dirname, '../../../init-db.sql');
  db.exec(fs.readFileSync(sqlPath, 'utf8'));
};

const seedUser = (db: Database.Database, id: string, point = 0) => {
  db.prepare("INSERT INTO users (id, username, avatar_url, role, point) VALUES (?, ?, ?, 'USER', ?)")
    .run(id, `user_${id}`, null, point);
};

const seedStreamer = (db: Database.Database, channelId: string, name: string) => {
  db.prepare("INSERT INTO streamers (channel_id, name, logo_url, follower_count, activity_score, base_value, is_active) VALUES (?, ?, ?, 1000, 0, 1000, 0)")
    .run(channelId, name, 'https://example.com/logo.png');
};

const createJsonResponse = () => {
  const res: any = {
    statusCode: 0,
    body: undefined,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    set(name: string, value: string) {
      this.headers[name] = value;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    }
  };
  return res;
};

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  loadSchema(db);
  __setSqliteDbForTest(db);
  initRepositories();
  clearStreamerLiveStatusCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('관리자 쿠폰 만료', () => {
  it.each(['single', 'multi'] as const)('%s 쿠폰을 만료하면 이후 등록만 차단하고 재요청 시 만료 시각을 유지한다', async (type) => {
    seedUser(db, 'first');
    seedUser(db, 'second');
    const coupon = await couponRepository.create({
      code: 'EVENT', coupon_type: type, reward_type: 'point', points: 300,
      reward_channel_id: null, reward_quantity: 0, max_uses: type === 'single' ? 5 : 0, used_count: 0,
      expires_at: type === 'single' ? '2099-01-01T00:00:00Z' : null
    });
    const id = coupon.id!;
    expect((await couponRepository.redeemAtomic(id, 'first')).ok).toBe(true);

    const res = createJsonResponse();
    await expireCoupon({ params: { id: String(id) } } as any, res);
    expect(res.body.id).toBe(id);
    expect(Date.parse(res.body.expires_at)).toBeLessThanOrEqual(Date.now());
    expect(await couponRepository.expire(id)).toBe(res.body.expires_at);

    const claimRes = createJsonResponse();
    await claimCoupon({ user: { id: 'second' }, body: { code: coupon.code } } as any, claimRes);
    expect(claimRes.statusCode).toBe(410);
    expect(await couponRepository.redeemAtomic(id, 'second')).toEqual({ ok: false, reason: 'EXPIRED' });
    expect(await couponRepository.findByCode(coupon.code)).toMatchObject({ used_count: 1, expires_at: res.body.expires_at });
    expect(db.prepare('SELECT user_id FROM coupon_logs').all()).toEqual([{ user_id: 'first' }]);
    expect(db.prepare('SELECT point FROM users ORDER BY id').all()).toEqual([{ point: 300 }, { point: 0 }]);
  });

  it('이미 만료된 쿠폰은 원래 시각을 유지하고 없는 쿠폰은 404를 반환한다', async () => {
    const oldExpiry = '2020-01-01T00:00:00Z';
    const { lastInsertRowid } = db.prepare("INSERT INTO coupons (code, coupon_type, expires_at) VALUES ('OLD', 'multi', ?)").run(oldExpiry);
    expect(await couponRepository.expire(Number(lastInsertRowid))).toBe(oldExpiry);
    const res = createJsonResponse();
    await expireCoupon({ params: { id: '999' } } as any, res);
    expect(res.statusCode).toBe(404);
  });
});

describe('ReportRepository (신고 중복 방지 / 배치 조회)', () => {
  it('hasPendingReport는 동일 신고자·스트리머·별 조합의 pending 신고를 감지한다', async () => {
    seedUser(db, 'reporter1');
    seedStreamer(db, 'ch1', '스트리머1');

    expect(await reportRepository.hasPendingReport('reporter1', 'ch1', 2)).toBe(false);

    await reportRepository.create({
      reporter_id: 'reporter1', channel_id: 'ch1', reported_image_url: 'http://img/a.png',
      star: 2, reason: '부적절', status: 'pending'
    });

    // 같은 별(2성) → 중복 감지
    expect(await reportRepository.hasPendingReport('reporter1', 'ch1', 2)).toBe(true);
    // 다른 별(3성) → 중복 아님
    expect(await reportRepository.hasPendingReport('reporter1', 'ch1', 3)).toBe(false);
    // 다른 신고자 → 중복 아님
    expect(await reportRepository.hasPendingReport('reporter2', 'ch1', 2)).toBe(false);
  });

  it('resolved 처리된 신고는 중복으로 보지 않는다(재신고 허용)', async () => {
    seedUser(db, 'reporter1');
    seedStreamer(db, 'ch1', '스트리머1');
    const r = await reportRepository.create({
      reporter_id: 'reporter1', channel_id: 'ch1', reported_image_url: 'http://img/a.png',
      star: 0, reason: '부적절', status: 'pending'
    });
    await reportRepository.updateStatus(r.id as number, 'resolved');
    expect(await reportRepository.hasPendingReport('reporter1', 'ch1', 0)).toBe(false);
  });
});

describe('findByIds 배치 조회', () => {
  it('userRepository.findByIds는 ID 배열로 사용자들을 한 번에 반환한다', async () => {
    seedUser(db, 'u1');
    seedUser(db, 'u2');
    seedUser(db, 'u3');
    const users = await userRepository.findByIds(['u1', 'u3', 'unknown']);
    expect(users.map((u) => u.id).sort()).toEqual(['u1', 'u3']);
    expect(await userRepository.findByIds([])).toEqual([]);
  });

  it('streamerRepository.findByIds는 channel_id 배열로 스트리머들을 한 번에 반환한다', async () => {
    seedStreamer(db, 'c1', 'A');
    seedStreamer(db, 'c2', 'B');
    const streamers = await streamerRepository.findByIds(['c2', 'c1']);
    expect(streamers.map((s) => s.channel_id).sort()).toEqual(['c1', 'c2']);
  });

  it('streamerRepository.findLiveStatuses는 이미지 없이 채널별 방송 여부만 반환한다', async () => {
    seedStreamer(db, 'live-c1', '라이브 A');
    seedStreamer(db, 'live-c2', '오프라인 B');
    db.prepare("UPDATE streamers SET is_active = 1 WHERE channel_id = 'live-c1'").run();

    await expect(streamerRepository.findLiveStatuses()).resolves.toEqual([
      { channel_id: 'live-c1', is_active: true },
      { channel_id: 'live-c2', is_active: false }
    ]);
  });
});

describe('streamer profile schedule sync', () => {
  it('폴링 결과의 최신 채널명과 프로필 이미지를 함께 반영한다', async () => {
    seedStreamer(db, 'profile-sync', '기존 채널명');

    const baseUpdate = {
      channel_id: 'profile-sync',
      add_minutes: 0,
      add_broadcast_count: 0,
      is_active: true,
      follower_count: 1200,
      last_broadcast_at: '2026-08-18T00:00:00.000Z'
    };

    await streamerRepository.bulkApplyScheduleResults([{
      ...baseUpdate,
      name: '새 채널명',
      logo_url: 'https://example.com/new-logo.webp'
    }]);

    expect(db.prepare('SELECT name, logo_url FROM streamers WHERE channel_id = ?').get('profile-sync')).toEqual({
      name: '새 채널명',
      logo_url: 'https://example.com/new-logo.webp'
    });

    await streamerRepository.bulkApplyScheduleResults([{
      ...baseUpdate,
      name: '   ',
      logo_url: null
    }]);

    expect(db.prepare('SELECT name, logo_url FROM streamers WHERE channel_id = ?').get('profile-sync')).toEqual({
      name: '새 채널명',
      logo_url: null
    });
  });
});

describe('streamer live-status API', () => {
  it('동시 요청을 합쳐 경량 상태 맵을 반환하고 외부 캐시를 금지한다', async () => {
    seedStreamer(db, 'api-live', '라이브');
    seedStreamer(db, 'api-offline', '오프라인');
    db.prepare("UPDATE streamers SET is_active = 1 WHERE channel_id = 'api-live'").run();
    const findSpy = vi.spyOn(streamerRepository, 'findLiveStatuses');
    const first = createJsonResponse();
    const second = createJsonResponse();

    await Promise.all([
      getStreamerLiveStatuses({} as any, first as any),
      getStreamerLiveStatuses({} as any, second as any)
    ]);

    expect(findSpy).toHaveBeenCalledTimes(1);
    expect(first.statusCode).toBe(200);
    expect(first.headers['Cache-Control']).toBe('no-store');
    expect(first.body).toEqual({
      statuses: {
        'api-live': true,
        'api-offline': false
      },
      updated_at: expect.any(String)
    });
    expect(second.body).toEqual(first.body);
  });
});

describe('UserRepository searchByUsername', () => {
  it('닉네임을 정확히 입력하면 유사 닉네임을 제외하고 정확 일치 유저만 반환한다', async () => {
    db.prepare("INSERT INTO users (id, username, avatar_url, role, point) VALUES (?, ?, ?, 'USER', ?)")
      .run('search-exact', '치카포', null, 0);
    db.prepare("INSERT INTO users (id, username, avatar_url, role, point) VALUES (?, ?, ?, 'USER', ?)")
      .run('search-prefix', '치카포팬', null, 0);
    db.prepare("INSERT INTO users (id, username, avatar_url, role, point) VALUES (?, ?, ?, 'USER', ?)")
      .run('search-middle', '슈퍼치카포', null, 0);

    const users = await userRepository.searchByUsername('치카포', 12);

    expect(users.map((u) => u.id)).toEqual(['search-exact']);
  });

  it('정확 일치가 없으면 기존처럼 유사 검색을 반환한다', async () => {
    db.prepare("INSERT INTO users (id, username, avatar_url, role, point) VALUES (?, ?, ?, 'USER', ?)")
      .run('search-prefix', '치카포팬', null, 0);
    db.prepare("INSERT INTO users (id, username, avatar_url, role, point) VALUES (?, ?, ?, 'USER', ?)")
      .run('search-middle', '슈퍼치카포', null, 0);

    const users = await userRepository.searchByUsername('치카포', 12);

    expect(users.map((u) => u.id)).toEqual(['search-prefix', 'search-middle']);
  });
});

describe('UserRepository admin listUsers', () => {
  it('관리자 유저 목록에는 탈퇴 유저 스냅샷을 포함하지만 total은 현재 유저만 센다', async () => {
    seedUser(db, 'admin-list-active', 1000);
    seedUser(db, 'admin-list-deleted', 3000);
    await userRepository.deleteAccount('admin-list-deleted');

    const result = await userRepository.listUsers('', 20, 0);

    expect(result.total).toBe(1);
    expect(result.users).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'admin-list-active',
        is_deleted: false
      }),
      expect.objectContaining({
        id: 'admin-list-deleted',
        username: 'user_admin-list-deleted',
        point: 3000,
        is_deleted: true,
        deleted_at: expect.any(String),
        identity_source: 'deleted_snapshot'
      })
    ]));
  });

  it('관리자 유저 목록 검색에서도 탈퇴 유저 스냅샷을 찾을 수 있다', async () => {
    seedUser(db, 'admin-list-search-deleted', 1200);
    await userRepository.deleteAccount('admin-list-search-deleted');

    const result = await userRepository.listUsers('search-deleted', 20, 0);

    expect(result.total).toBe(0);
    expect(result.users).toEqual([
      expect.objectContaining({
        id: 'admin-list-search-deleted',
        is_deleted: true,
        identity_source: 'deleted_snapshot'
      })
    ]);
  });
});

describe('accountInteractionRestrictionMiddleware', () => {
  it('탈퇴 후 24시간 이내 재가입 계정의 상호작용 요청을 차단한다', async () => {
    seedUser(db, 'recent-rejoin-user');
    db.prepare(`
      INSERT INTO deleted_user_accounts (user_id, deleted_at)
      VALUES ('recent-rejoin-user', datetime('now', '-1 hour'))
    `).run();
    const res = createJsonResponse();
    let nextCalled = false;

    await accountInteractionRestrictionMiddleware(
      { user: { id: 'recent-rejoin-user' } } as any,
      res as any,
      (() => { nextCalled = true; }) as any
    );

    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({
      error: 'PostRejoinInteractionRestricted',
      interaction_restricted_until: expect.any(String)
    });
  });

  it('탈퇴 후 24시간이 지난 재가입 계정의 상호작용 요청은 허용한다', async () => {
    seedUser(db, 'old-rejoin-user');
    db.prepare(`
      INSERT INTO deleted_user_accounts (user_id, deleted_at)
      VALUES ('old-rejoin-user', datetime('now', '-25 hours'))
    `).run();
    const res = createJsonResponse();
    let nextCalled = false;

    await accountInteractionRestrictionMiddleware(
      { user: { id: 'old-rejoin-user' } } as any,
      res as any,
      (() => { nextCalled = true; }) as any
    );

    expect(nextCalled).toBe(true);
    expect(res.statusCode).toBe(0);
  });
});

describe('StreamerRepository registration blocks', () => {
  it('blocks a deleted streamer channel from being registered again', async () => {
    seedUser(db, 'admin-user');
    expect(await streamerRepository.isRegistrationBlocked('blocked-channel')).toBe(false);

    await streamerRepository.blockRegistration(
      'blocked-channel',
      '[본인 카드 삭제 요청] 권리자 요청에 따라 카드 재등록 금지',
      'admin-user'
    );

    expect(await streamerRepository.isRegistrationBlocked('blocked-channel')).toBe(true);
  });
});

describe('TitleRepository descriptions', () => {
  it('칭호 설명을 생성, 수정, 수여 조회까지 보존한다', async () => {
    seedUser(db, 'title-user');

    const created = await titleRepository.create({
      name: '친절한 안내자',
      description: '튜토리얼을 끝까지 도와준 유저에게 지급됩니다.',
      css: 'color: #2563eb;',
      icon_name: 'Award',
      icon_color: '#60a5fa'
    });

    expect(created.description).toBe('튜토리얼을 끝까지 도와준 유저에게 지급됩니다.');

    const updated = await titleRepository.update(created.id, {
      description: '처음 방문한 유저를 따뜻하게 도와준 칭호입니다.'
    });
    expect(updated?.description).toBe('처음 방문한 유저를 따뜻하게 도와준 칭호입니다.');

    await titleRepository.award('title-user', created.id);
    const owned = await titleRepository.findByUserId('title-user');
    expect(owned[0]).toMatchObject({
      id: created.id,
      description: '처음 방문한 유저를 따뜻하게 도와준 칭호입니다.'
    });
  });
});

describe('MinigameRepository practice mode', () => {
  it('creates a practice session without deducting tickets even when the balance is zero', async () => {
    seedUser(db, 'practice-user');
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO user_minigame_tickets
        (user_id, current_tickets, bonus_tickets, last_charged_at, updated_at)
      VALUES (?, 0, 0, ?, ?)
    `).run('practice-user', now, now);

    const result = await minigameRepository.startSession({
      id: 'practice-session',
      user_id: 'practice-user',
      game_type: 'puzzle',
      status: 'STARTED',
      target_data: JSON.stringify({ practice_mode: true })
    });

    expect(result).toEqual({ ok: true });
    expect(db.prepare(`
      SELECT current_tickets, bonus_tickets
      FROM user_minigame_tickets
      WHERE user_id = ?
    `).get('practice-user')).toEqual({
      current_tickets: 0,
      bonus_tickets: 0
    });
    expect(db.prepare('SELECT game_type, status FROM minigame_sessions WHERE id = ?').get('practice-session')).toEqual({
      game_type: 'puzzle',
      status: 'STARTED'
    });
  });

  it('spends charged base tickets before bonus tickets for normal sessions', async () => {
    seedUser(db, 'ticket-priority-user');
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO user_minigame_tickets
        (user_id, current_tickets, bonus_tickets, last_charged_at, updated_at)
      VALUES (?, 2, 3, ?, ?)
    `).run('ticket-priority-user', now, now);

    const result = await minigameRepository.startSession({
      id: 'ticket-priority-session',
      user_id: 'ticket-priority-user',
      game_type: 'quiz',
      status: 'STARTED',
      target_data: JSON.stringify({ practice_mode: false })
    });

    expect(result).toEqual({ ok: true });
    expect(db.prepare(`
      SELECT current_tickets, bonus_tickets
      FROM user_minigame_tickets
      WHERE user_id = ?
    `).get('ticket-priority-user')).toEqual({
      current_tickets: 1,
      bonus_tickets: 3
    });
    expect(db.prepare('SELECT ticket_spent_type FROM minigame_sessions WHERE id = ?').get('ticket-priority-session')).toEqual({
      ticket_spent_type: 'BASE'
    });
  });
});

describe('MinigameRepository authoritative paid sessions', () => {
  it('serializes concurrent starts so one ticket cannot create two active paid sessions', async () => {
    seedUser(db, 'atomic-minigame-user');
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO user_minigame_tickets
        (user_id, current_tickets, bonus_tickets, last_charged_at, updated_at)
      VALUES (?, 2, 0, ?, ?)
    `).run('atomic-minigame-user', now, now);

    const makeSession = (id: string) => ({
      id,
      user_id: 'atomic-minigame-user',
      game_type: 'quiz' as const,
      status: 'STARTED' as const,
      target_data: JSON.stringify({ practice_mode: false }),
      validation_version: 1,
      progress_data: JSON.stringify({ round_outcomes: [] }),
      progress_revision: 0,
      expires_at: new Date(Date.now() + 180_000).toISOString()
    });

    const results = await Promise.all([
      minigameRepository.startSession(makeSession('atomic-session-a'), 240),
      minigameRepository.startSession(makeSession('atomic-session-b'), 240)
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toHaveLength(1);
    expect(db.prepare(`
      SELECT current_tickets, bonus_tickets
        FROM user_minigame_tickets
       WHERE user_id = ?
    `).get('atomic-minigame-user')).toEqual({ current_tickets: 1, bonus_tickets: 0 });
    expect(db.prepare(`
      SELECT COUNT(*) AS count
        FROM minigame_sessions
       WHERE user_id = ? AND status = 'STARTED' AND ticket_spent_type IN ('BASE', 'BONUS')
    `).get('atomic-minigame-user')).toEqual({ count: 1 });
  });

  it('stores only the first sequential round outcome and makes an identical retry idempotent', async () => {
    seedUser(db, 'round-lock-user');
    const firstRoundDeadline = new Date(Date.now() + 60_000).toISOString();
    const secondRoundDeadline = new Date(Date.now() + 120_000).toISOString();
    const start = await minigameRepository.startSession({
      id: 'round-lock-session',
      user_id: 'round-lock-user',
      game_type: 'quiz',
      status: 'STARTED',
      target_data: JSON.stringify({ practice_mode: false }),
      validation_version: 1,
      progress_data: JSON.stringify({ round_outcomes: [], round_deadline_at: firstRoundDeadline }),
      progress_revision: 0,
      expires_at: new Date(Date.now() + 180_000).toISOString()
    }, 240);
    expect(start.ok).toBe(true);

    const first = await minigameRepository.recordRoundOutcome(
      'round-lock-session', 'round-lock-user', 0, 'wrong', secondRoundDeadline
    );
    const retry = await minigameRepository.recordRoundOutcome(
      'round-lock-session', 'round-lock-user', 0, 'wrong', new Date(Date.now() + 300_000).toISOString()
    );
    const afterRetry = await minigameRepository.findSessionById('round-lock-session');
    const alternate = await minigameRepository.recordRoundOutcome(
      'round-lock-session', 'round-lock-user', 0, 'correct', secondRoundDeadline
    );
    const skipped = await minigameRepository.recordRoundOutcome(
      'round-lock-session', 'round-lock-user', 2, 'future', null
    );
    const timeout = await minigameRepository.recordRoundOutcome(
      'round-lock-session', 'round-lock-user', 1, null, null
    );

    expect(first).toEqual(expect.objectContaining({ ok: true, duplicate: false }));
    expect(retry).toEqual(expect.objectContaining({ ok: true, duplicate: true }));
    expect(JSON.parse(afterRetry?.progress_data || '{}')).toMatchObject({
      round_deadline_at: secondRoundDeadline
    });
    expect(afterRetry?.progress_revision).toBe(1);
    expect(alternate.ok).toBe(false);
    expect(skipped.ok).toBe(false);
    expect(timeout).toEqual(expect.objectContaining({ ok: true, duplicate: false }));
    const stored = await minigameRepository.findSessionById('round-lock-session');
    expect(JSON.parse(stored?.progress_data || '{}')).toEqual({
      round_outcomes: [
        { round: 0, selected_channel_id: 'wrong' },
        { round: 1, selected_channel_id: null }
      ],
      round_deadline_at: null
    });
    expect(stored?.progress_revision).toBe(2);
  });

  it('rejects a new non-timeout answer when authoritative round deadline state is missing', async () => {
    seedUser(db, 'missing-round-deadline-user');
    expect((await minigameRepository.startSession({
      id: 'missing-round-deadline-session',
      user_id: 'missing-round-deadline-user',
      game_type: 'quiz',
      status: 'STARTED',
      target_data: JSON.stringify({ practice_mode: false }),
      validation_version: 1,
      progress_data: JSON.stringify({ round_outcomes: [] }),
      expires_at: new Date(Date.now() + 180_000).toISOString()
    }, 240)).ok).toBe(true);

    const result = await minigameRepository.recordRoundOutcome(
      'missing-round-deadline-session',
      'missing-round-deadline-user',
      0,
      'answer',
      null
    );

    expect(result).toMatchObject({ ok: false });
    expect(result.reason).toMatch(/마감 정보/);
    expect((await minigameRepository.findSessionById('missing-round-deadline-session'))?.progress_revision).toBe(0);
  });

  it('arms each paid crop round once and leaves the following round unarmed until its image is ready', async () => {
    seedUser(db, 'crop-round-arm-user');
    const firstDeadline = new Date(Date.now() + 60_000).toISOString();
    const attemptedExtension = new Date(Date.now() + 120_000).toISOString();
    const secondDeadline = new Date(Date.now() + 90_000).toISOString();
    expect((await minigameRepository.startSession({
      id: 'crop-round-arm-session',
      user_id: 'crop-round-arm-user',
      game_type: 'crop_detective',
      status: 'STARTED',
      target_data: JSON.stringify({
        practice_mode: false,
        rounds: [{ round: 0 }, { round: 1 }]
      }),
      validation_version: 1,
      progress_data: JSON.stringify({
        round_outcomes: [],
        round_deadline_at: null,
        round_image_armed_round: null
      }),
      progress_revision: 0,
      expires_at: new Date(Date.now() + 180_000).toISOString()
    }, 240)).ok).toBe(true);

    const answerBeforeImage = await minigameRepository.recordRoundOutcome(
      'crop-round-arm-session', 'crop-round-arm-user', 0, 'answer-0', null
    );
    const timeoutBeforeImage = await minigameRepository.recordRoundOutcome(
      'crop-round-arm-session', 'crop-round-arm-user', 0, null, null
    );
    expect(answerBeforeImage).toMatchObject({ ok: false });
    expect(timeoutBeforeImage).toMatchObject({ ok: false });
    expect(answerBeforeImage.reason).toMatch(/준비|시작/);
    expect((await minigameRepository.findSessionById('crop-round-arm-session'))?.progress_revision).toBe(0);

    const firstArm = await minigameRepository.armRoundDeadline(
      'crop-round-arm-session', 'crop-round-arm-user', 0, firstDeadline
    );
    const repeatedArm = await minigameRepository.armRoundDeadline(
      'crop-round-arm-session', 'crop-round-arm-user', 0, attemptedExtension
    );
    expect(firstArm).toEqual(expect.objectContaining({ ok: true, armedNow: true }));
    expect(repeatedArm).toEqual(expect.objectContaining({ ok: true, armedNow: false }));

    const afterRepeatedArm = await minigameRepository.findSessionById('crop-round-arm-session');
    expect(JSON.parse(afterRepeatedArm?.progress_data || '{}')).toEqual({
      round_outcomes: [],
      round_deadline_at: firstDeadline,
      round_image_armed_round: 0
    });
    expect(afterRepeatedArm?.progress_revision).toBe(1);

    const firstOutcome = await minigameRepository.recordRoundOutcome(
      'crop-round-arm-session', 'crop-round-arm-user', 0, 'answer-0', null
    );
    expect(firstOutcome).toEqual(expect.objectContaining({ ok: true, duplicate: false }));
    const nextRoundUnarmed = await minigameRepository.findSessionById('crop-round-arm-session');
    expect(JSON.parse(nextRoundUnarmed?.progress_data || '{}')).toEqual({
      round_outcomes: [{ round: 0, selected_channel_id: 'answer-0' }],
      round_deadline_at: null,
      round_image_armed_round: null
    });
    expect(nextRoundUnarmed?.progress_revision).toBe(2);

    const secondArm = await minigameRepository.armRoundDeadline(
      'crop-round-arm-session', 'crop-round-arm-user', 1, secondDeadline
    );
    expect(secondArm).toEqual(expect.objectContaining({ ok: true, armedNow: true }));
    const secondRoundArmed = await minigameRepository.findSessionById('crop-round-arm-session');
    expect(JSON.parse(secondRoundArmed?.progress_data || '{}')).toEqual({
      round_outcomes: [{ round: 0, selected_channel_id: 'answer-0' }],
      round_deadline_at: secondDeadline,
      round_image_armed_round: 1
    });
    expect(secondRoundArmed?.progress_revision).toBe(3);
  });

  it('replaces a legacy markerless crop deadline exactly once when the image becomes ready', async () => {
    seedUser(db, 'legacy-crop-arm-user');
    const staleDeadline = new Date(Date.now() - 30_000).toISOString();
    const armedDeadline = new Date(Date.now() + 60_000).toISOString();
    const attemptedExtension = new Date(Date.now() + 120_000).toISOString();
    expect((await minigameRepository.startSession({
      id: 'legacy-crop-arm-session',
      user_id: 'legacy-crop-arm-user',
      game_type: 'crop_detective',
      status: 'STARTED',
      target_data: JSON.stringify({ practice_mode: false, rounds: [{ round: 0 }] }),
      validation_version: 1,
      progress_data: JSON.stringify({
        round_outcomes: [],
        round_deadline_at: staleDeadline
      }),
      progress_revision: 0,
      expires_at: new Date(Date.now() + 180_000).toISOString()
    }, 240)).ok).toBe(true);

    const firstArm = await minigameRepository.armRoundDeadline(
      'legacy-crop-arm-session', 'legacy-crop-arm-user', 0, armedDeadline
    );
    const repeatedArm = await minigameRepository.armRoundDeadline(
      'legacy-crop-arm-session', 'legacy-crop-arm-user', 0, attemptedExtension
    );

    expect(firstArm).toEqual(expect.objectContaining({ ok: true, armedNow: true }));
    expect(repeatedArm).toEqual(expect.objectContaining({ ok: true, armedNow: false }));
    const stored = await minigameRepository.findSessionById('legacy-crop-arm-session');
    expect(JSON.parse(stored?.progress_data || '{}')).toEqual({
      round_outcomes: [],
      round_deadline_at: armedDeadline,
      round_image_armed_round: 0
    });
    expect(stored?.progress_revision).toBe(1);
  });

  it('rejects arbitrary rewards and credits a versioned paid session only once', async () => {
    seedUser(db, 'reward-lock-user');
    const start = await minigameRepository.startSession({
      id: 'reward-lock-session',
      user_id: 'reward-lock-user',
      game_type: 'puzzle',
      status: 'STARTED',
      target_data: JSON.stringify({ practice_mode: false }),
      validation_version: 1,
      progress_data: '{}',
      progress_revision: 0,
      expires_at: new Date(Date.now() + 120_000).toISOString()
    }, 240);
    expect(start.ok).toBe(true);

    expect((await minigameRepository.completeSession('reward-lock-session', 999)).ok).toBe(false);
    const first = await minigameRepository.completeSession(
      'reward-lock-session',
      1200,
      JSON.stringify({ correct: true, message: 'stored' })
    );
    const retry = await minigameRepository.completeSession('reward-lock-session', 1200, JSON.stringify({ correct: false }));

    expect(first).toEqual(expect.objectContaining({
      ok: true,
      settledNow: true,
      newPoints: 1200,
      earnedPoints: 1200,
      resultData: JSON.stringify({ correct: true, message: 'stored' })
    }));
    expect(retry).toEqual(expect.objectContaining({
      ok: true,
      settledNow: false,
      newPoints: 1200,
      earnedPoints: 1200,
      resultData: JSON.stringify({ correct: true, message: 'stored' })
    }));
    expect((await userRepository.findById('reward-lock-user'))?.point).toBe(1200);
    expect(db.prepare(`
      SELECT COUNT(*) AS count
        FROM point_ledger_entries
       WHERE user_id = ? AND source_type = 'minigame' AND source_id = ?
    `).get('reward-lock-user', 'reward-lock-session')).toEqual({ count: 1 });
  });

  it('settles only the success values captured in the session reward snapshot', async () => {
    seedUser(db, 'dynamic-reward-user');
    expect((await minigameRepository.startSession({
      id: 'dynamic-reward-session',
      user_id: 'dynamic-reward-user',
      game_type: 'quiz',
      status: 'STARTED',
      target_data: JSON.stringify({
        practice_mode: false,
        reward_config: { success_points: 1500, bonus_points: 350 }
      }),
      validation_version: 1,
      progress_data: '{}',
      progress_revision: 0,
      expires_at: new Date(Date.now() + 120_000).toISOString()
    }, 240)).ok).toBe(true);

    expect((await minigameRepository.completeSession('dynamic-reward-session', 1000)).ok).toBe(false);
    expect((await minigameRepository.completeSession('dynamic-reward-session', 1200)).ok).toBe(false);
    const result = await minigameRepository.completeSession(
      'dynamic-reward-session',
      1850,
      JSON.stringify({ correct: true, earned_points: 1850 })
    );

    expect(result).toEqual(expect.objectContaining({
      ok: true,
      settledNow: true,
      newPoints: 1850,
      earnedPoints: 1850
    }));
    expect((await userRepository.findById('dynamic-reward-user'))?.point).toBe(1850);
  });

  it('never credits a versioned practice session', async () => {
    seedUser(db, 'practice-reward-guard-user');
    expect((await minigameRepository.startSession({
      id: 'practice-reward-guard-session',
      user_id: 'practice-reward-guard-user',
      game_type: 'match',
      status: 'STARTED',
      target_data: JSON.stringify({ practice_mode: true }),
      validation_version: 1,
      progress_data: '{}'
    })).ok).toBe(true);

    const result = await minigameRepository.completeSession('practice-reward-guard-session', 1200);

    expect(result.ok).toBe(false);
    expect((await userRepository.findById('practice-reward-guard-user'))?.point).toBe(0);
    expect((await minigameRepository.findSessionById('practice-reward-guard-session'))?.status).toBe('STARTED');
  });

  it('returns one authoritative winner when completion requests race', async () => {
    seedUser(db, 'completion-race-user');
    expect((await minigameRepository.startSession({
      id: 'completion-race-session',
      user_id: 'completion-race-user',
      game_type: 'quiz',
      status: 'STARTED',
      target_data: JSON.stringify({ practice_mode: false }),
      validation_version: 1,
      progress_data: '{}',
      expires_at: new Date(Date.now() + 120_000).toISOString()
    }, 240)).ok).toBe(true);

    const firstSnapshot = JSON.stringify({ request: 'first', earned_points: 1200 });
    const secondSnapshot = JSON.stringify({ request: 'second', earned_points: 1000 });
    const results = await Promise.all([
      minigameRepository.completeSession('completion-race-session', 1200, firstSnapshot),
      minigameRepository.completeSession('completion-race-session', 1000, secondSnapshot)
    ]);
    const successes = results.filter((result) => result.ok);
    const winner = successes.find((result) => result.ok && result.settledNow);
    const replay = successes.find((result) => result.ok && !result.settledNow);

    expect(successes).toHaveLength(2);
    expect(winner).toBeDefined();
    expect(replay).toBeDefined();
    if (!winner?.ok || !replay?.ok) throw new Error('completion race did not return successful settlements');
    expect(replay.earnedPoints).toBe(winner.earnedPoints);
    expect(replay.resultData).toBe(winner.resultData);
    expect((await userRepository.findById('completion-race-user'))?.point).toBe(winner.earnedPoints);
    expect(db.prepare(`
      SELECT COUNT(*) AS count, SUM(amount) AS amount
        FROM point_ledger_entries
       WHERE user_id = ? AND source_type = 'minigame' AND source_id = ?
    `).get('completion-race-user', 'completion-race-session')).toEqual({
      count: 1,
      amount: winner.earnedPoints
    });
  });

  it('rolls back session and points when settlement ledger persistence fails', async () => {
    seedUser(db, 'completion-rollback-user');
    expect((await minigameRepository.startSession({
      id: 'completion-rollback-session',
      user_id: 'completion-rollback-user',
      game_type: 'puzzle',
      status: 'STARTED',
      target_data: JSON.stringify({ practice_mode: false }),
      validation_version: 1,
      progress_data: '{}',
      expires_at: new Date(Date.now() + 120_000).toISOString()
    }, 240)).ok).toBe(true);
    db.exec(`
      CREATE TRIGGER fail_minigame_ledger
      BEFORE INSERT ON point_ledger_entries
      WHEN NEW.source_type = 'minigame'
      BEGIN
        SELECT RAISE(ABORT, 'forced minigame ledger failure');
      END;
    `);

    await expect(minigameRepository.completeSession(
      'completion-rollback-session',
      1200,
      JSON.stringify({ correct: true })
    )).rejects.toThrow(/forced minigame ledger failure/);

    expect(db.prepare(`
      SELECT status, earned_points, completed_at, result_data
        FROM minigame_sessions
       WHERE id = ?
    `).get('completion-rollback-session')).toEqual({
      status: 'STARTED',
      earned_points: 0,
      completed_at: null,
      result_data: null
    });
    expect((await userRepository.findById('completion-rollback-user'))?.point).toBe(0);
    expect(db.prepare(`
      SELECT COUNT(*) AS count
        FROM point_ledger_entries
       WHERE user_id = ? AND source_type = 'minigame' AND source_id = ?
    `).get('completion-rollback-user', 'completion-rollback-session')).toEqual({ count: 0 });
  });
});

describe('MinigameRepository stale started session cleanup', () => {
  it('expires old paid sessions without refunding the consumed base ticket', async () => {
    seedUser(db, 'refund-base');
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO user_minigame_tickets
        (user_id, current_tickets, bonus_tickets, last_charged_at, updated_at)
      VALUES (?, 4, 0, ?, ?)
    `).run('refund-base', now, now);
    db.prepare(`
      INSERT INTO minigame_sessions
        (id, user_id, game_type, status, target_data, ticket_spent_type, created_at)
      VALUES ('expired-base-session', 'refund-base', 'quiz', 'STARTED', ?, 'BASE', datetime('now', '-11 minutes'))
    `).run(JSON.stringify({ practice_mode: false }));

    await minigameRepository.expireSessions(10);

    expect(db.prepare(`
      SELECT current_tickets, bonus_tickets
      FROM user_minigame_tickets
      WHERE user_id = ?
    `).get('refund-base')).toEqual({
      current_tickets: 4,
      bonus_tickets: 0
    });
    expect(db.prepare('SELECT status FROM minigame_sessions WHERE id = ?').get('expired-base-session')).toEqual({
      status: 'EXPIRED'
    });
  });

  it('returns an active paid session so interrupted attempts can be closed', async () => {
    seedUser(db, 'resume-user');
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO user_minigame_tickets
        (user_id, current_tickets, bonus_tickets, last_charged_at, updated_at)
      VALUES (?, 4, 0, ?, ?)
    `).run('resume-user', now, now);
    db.prepare(`
      INSERT INTO minigame_sessions
        (id, user_id, game_type, status, target_data, ticket_spent_type, created_at)
      VALUES ('resume-session', 'resume-user', 'puzzle', 'STARTED', ?, 'BASE', datetime('now'))
    `).run(JSON.stringify({ practice_mode: false, image_url: 'https://example.com/card.png' }));

    const active = await minigameRepository.findActiveStartedSession('resume-user', 'puzzle');

    expect(active).toEqual(expect.objectContaining({
      id: 'resume-session',
      ticket_spent_type: 'BASE',
      status: 'STARTED'
    }));
  });
});

describe('UserCardRepository 별 등급 분리', () => {
  it('시스템 판매는 요청한 별 등급의 카드만 삭제하고 한 장당 조각 하나를 지급한다', async () => {
    seedUser(db, 'seller');
    seedStreamer(db, 'card-channel', '카드 스트리머');
    db.prepare(`
      INSERT INTO user_cards (user_id, channel_id, serial_number, star)
      VALUES ('seller', 'card-channel', 1, 0),
             ('seller', 'card-channel', 2, 2)
    `).run();

    const gained = await userCardRepository.sellCardsAtomic('seller', 'sell-graded', [{
      channelId: 'card-channel',
      star: 2,
      count: 1
    }]);

    expect(gained).toEqual({ fragments_earned: 1, ticket_fragments: 1, tickets_granted: 0 });
    expect(db.prepare(
      'SELECT serial_number, star FROM user_cards WHERE user_id = ? ORDER BY serial_number'
    ).all('seller')).toEqual([{ serial_number: 1, star: 0 }]);
    expect((await userRepository.findById('seller'))?.point).toBe(0);
  });

  it('일괄 판매는 더 오래된 카드라도 코스메틱 장착 카드를 선택하지 않는다', async () => {
    seedUser(db, 'cosmetic-sale-owner');
    seedStreamer(db, 'cosmetic-sale-channel', '코스메틱 판매 보호');
    const borderId = Number(db.prepare(`
      INSERT INTO shop_items (type, name, price, style_json)
      VALUES ('border', '판매 보호 테두리', 100, '{}')
    `).run().lastInsertRowid);
    const equippedId = Number(db.prepare(`
      INSERT INTO user_cards (user_id, channel_id, serial_number, star, border_item_id)
      VALUES ('cosmetic-sale-owner', 'cosmetic-sale-channel', 1, 2, ?)
    `).run(borderId).lastInsertRowid);
    const plainId = Number(db.prepare(`
      INSERT INTO user_cards (user_id, channel_id, serial_number, star)
      VALUES ('cosmetic-sale-owner', 'cosmetic-sale-channel', 2, 2)
    `).run().lastInsertRowid);

    const res = createJsonResponse();
    await sellCards({
      user: { id: 'cosmetic-sale-owner' },
      body: { request_id: 'sell-plain', items: [{ channelId: 'cosmetic-sale-channel', star: 2, count: 1 }] }
    } as any, res);

    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(db.prepare('SELECT id, border_item_id FROM user_cards WHERE id = ?').get(equippedId))
      .toEqual({ id: equippedId, border_item_id: borderId });
    expect(db.prepare('SELECT id FROM user_cards WHERE id = ?').get(plainId)).toBeUndefined();
  });

  it('강제 삭제한 카드의 별과 보유자별 잔량으로 조각을 정산한다', async () => {
    seedUser(db, 'delete-low-holder', 100);
    seedUser(db, 'delete-high-holder', 200);
    seedUser(db, 'delete-mixed-holder', 300);
    seedStreamer(db, 'delete-comp-channel', '삭제 보상 스트리머');
    db.prepare("UPDATE streamers SET base_value = 5000 WHERE channel_id = 'delete-comp-channel'").run();
    db.prepare("UPDATE system_configs SET value = '10000' WHERE key = 'draw_cost'").run();
    db.prepare(`
      INSERT INTO user_cards (user_id, channel_id, serial_number, star)
      VALUES ('delete-low-holder', 'delete-comp-channel', 1, 0),
             ('delete-high-holder', 'delete-comp-channel', 2, 5),
             ('delete-mixed-holder', 'delete-comp-channel', 3, 0),
             ('delete-mixed-holder', 'delete-comp-channel', 4, 4)
    `).run();

    const streamer = await streamerRepository.findById('delete-comp-channel');
    const result = await settleStreamerCardDeletion(streamer!);
    expect(result).toMatchObject({ affected_users: 3, cards_removed: 4,
      total_fragments_earned: 13, total_free_draw_tickets_granted: 4 });
    expect(await userRepository.findById('delete-low-holder')).toMatchObject({ ticket_fragments: 1, point: 100 });
    expect(await userRepository.findById('delete-high-holder')).toMatchObject({ bonus_free_draw_tickets: 2, point: 200 });
    expect(await userRepository.findById('delete-mixed-holder')).toMatchObject({ bonus_free_draw_tickets: 2, point: 300 });
  });

  it('한계돌파는 대상과 같은 별 카드가 아니라 0성 카드만 재료로 소모한다', async () => {
    seedUser(db, 'fuser');
    seedStreamer(db, 'fuse-channel', '한계돌파 스트리머');
    db.prepare(`
      INSERT INTO user_cards (user_id, channel_id, serial_number, star)
      VALUES ('fuser', 'fuse-channel', 1, 3),
             ('fuser', 'fuse-channel', 2, 3),
             ('fuser', 'fuse-channel', 3, 0)
    `).run();

    expect(await userCardRepository.fuse('fuser', 'fuse-channel', 3)).toEqual({
      ok: true,
      reason: 'OK',
      newStar: 4
    });
    expect(db.prepare(
      'SELECT serial_number, star FROM user_cards WHERE user_id = ? ORDER BY serial_number'
    ).all('fuser')).toEqual([
      { serial_number: 1, star: 4 },
      { serial_number: 2, star: 3 }
    ]);
  });

  it('한계돌파는 대상과 재료 카드에 장착된 코스메틱을 보유함으로 반환하고 슬롯을 비운다', async () => {
    seedUser(db, 'cosmetic-fuser');
    seedStreamer(db, 'cosmetic-fuse-channel', '코스메틱 한계돌파 스트리머');
    await createItem({
      type: 'border',
      name: '반환 테두리',
      description: null,
      price: 100,
      style_json: null,
      font_url: null,
      font_family: null,
      purchase_limit: 0
    });
    await createItem({
      type: 'name_effect',
      name: '반환 이름표',
      description: null,
      price: 100,
      style_json: null,
      font_url: null,
      font_family: null,
      purchase_limit: 0
    });
    const items = await getAllItems();
    const borderItem = items.find((item) => item.type === 'border')!;
    const nameItem = items.find((item) => item.type === 'name_effect')!;
    db.prepare(`
      INSERT INTO user_cosmetics (user_id, item_id, quantity)
      VALUES ('cosmetic-fuser', ?, 0),
             ('cosmetic-fuser', ?, 0)
    `).run(borderItem.id, nameItem.id);
    const targetId = Number(db.prepare(`
      INSERT INTO user_cards (user_id, channel_id, serial_number, star, border_item_id)
      VALUES ('cosmetic-fuser', 'cosmetic-fuse-channel', 1, 1, ?)
    `).run(borderItem.id).lastInsertRowid);
    const materialId = Number(db.prepare(`
      INSERT INTO user_cards (user_id, channel_id, serial_number, star, name_effect_item_id)
      VALUES ('cosmetic-fuser', 'cosmetic-fuse-channel', 2, 0, ?)
    `).run(nameItem.id).lastInsertRowid);

    expect(await userCardRepository.fuse('cosmetic-fuser', 'cosmetic-fuse-channel', 1)).toEqual({
      ok: true,
      reason: 'OK',
      newStar: 2
    });

    expect(db.prepare(`
      SELECT star, border_item_id, name_effect_item_id
        FROM user_cards
       WHERE id = ?
    `).get(targetId)).toEqual({
      star: 2,
      border_item_id: null,
      name_effect_item_id: null
    });
    expect(db.prepare('SELECT id FROM user_cards WHERE id = ?').get(materialId)).toBeUndefined();
    expect(db.prepare(`
      SELECT item_id, quantity
        FROM user_cosmetics
       WHERE user_id = 'cosmetic-fuser'
       ORDER BY item_id ASC
    `).all()).toEqual([
      { item_id: borderItem.id, quantity: 1 },
      { item_id: nameItem.id, quantity: 1 }
    ]);
  });
});

describe('User profile hidden cards', () => {
  it('본인 프로필에서도 숨김 카드는 통계, 컬렉션, 대표 카드 후보에서 제외된다', async () => {
    seedUser(db, 'profile-user', 100);
    seedStreamer(db, 'visible-channel', '공개 스트리머');
    seedStreamer(db, 'hidden-channel', '숨김 스트리머');
    db.prepare("UPDATE streamers SET base_value = 5000 WHERE channel_id = 'visible-channel'").run();
    db.prepare("UPDATE streamers SET base_value = 9000 WHERE channel_id = 'hidden-channel'").run();
    db.prepare(`
      INSERT INTO user_cards (user_id, channel_id, serial_number, star, is_hidden)
      VALUES ('profile-user', 'visible-channel', 1, 0, 0),
             ('profile-user', 'hidden-channel', 1, 0, 1)
    `).run();
    await userRepository.updateRepresentativeCard('profile-user', 'hidden-channel', 0);

    const req: any = { params: { user_id: 'profile-user' }, user: { id: 'profile-user' } };
    const res = createJsonResponse();
    await getUserProfile(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.card_count).toBe(1);
    expect(res.body.unique_count).toBe(1);
    expect(res.body).not.toHaveProperty('total_asset');
    expect(res.body.collection).toEqual([
      expect.objectContaining({ channel_id: 'visible-channel' })
    ]);
    expect(res.body.representative_card).toEqual(expect.objectContaining({
      channel_id: 'visible-channel'
    }));
  });
});

describe('미니게임 보상 설정', () => {
  it('기본값을 조회하고 두 보상값을 하나의 검증된 JSON 설정으로 저장한다', async () => {
    const initialRes = createJsonResponse();
    await getAdminMinigameRewards({} as any, initialRes);
    expect(initialRes.statusCode).toBe(200);
    expect(initialRes.body).toMatchObject({
      success_points: 1000,
      bonus_points: 200,
      min_points: 0,
      max_points: 10_000_000,
      max_total_points: 10_000_000
    });

    const saveRes = createJsonResponse();
    await setAdminMinigameRewards({
      body: { success_points: 1500, bonus_points: 350 }
    } as any, saveRes);
    expect(saveRes.statusCode).toBe(200);
    expect(saveRes.body).toMatchObject({ success_points: 1500, bonus_points: 350 });
    expect(db.prepare("SELECT value FROM system_configs WHERE key = 'minigame_reward_config'").get())
      .toEqual({ value: '{"success_points":1500,"bonus_points":350}' });
  });

  it.each([
    { success_points: -1, bonus_points: 0 },
    { success_points: 1.5, bonus_points: 0 },
    { success_points: '1e3', bonus_points: 200 },
    { success_points: 10_000_000, bonus_points: 1 },
    { success_points: 1000 },
    null
  ])('거부된 요청은 기존 보상 쌍을 부분 변경하지 않는다: %j', async (body) => {
    await systemConfigRepository.set('minigame_reward_config', '{"success_points":1400,"bonus_points":300}');
    const response = createJsonResponse();

    await setAdminMinigameRewards({ body } as any, response);

    expect(response.statusCode).toBe(400);
    await expect(systemConfigRepository.get('minigame_reward_config', '')).resolves
      .toBe('{"success_points":1400,"bonus_points":300}');
  });
});

describe('NotificationRepository hidden read notifications', () => {
  it('읽은 알림은 알림함에서만 숨기고 DB 기록은 유지한다', async () => {
    seedUser(db, 'notification-user');
    const notification = await notificationRepository.create({
      user_id: 'notification-user',
      title: '알림',
      body: '본문',
      link: 'inventory'
    });

    expect(await notificationRepository.hideRead(notification.id as number, 'notification-user')).toBe(false);
    await notificationRepository.markRead(notification.id as number, 'notification-user');
    expect(await notificationRepository.hideRead(notification.id as number, 'notification-user')).toBe(true);

    expect(await notificationRepository.findByUser('notification-user', 50)).toEqual([]);
    expect(await notificationRepository.countUnread('notification-user')).toBe(0);
    expect(db.prepare('SELECT title, deleted_at FROM notifications WHERE id = ?').get(notification.id)).toEqual({
      title: '알림',
      deleted_at: expect.any(String)
    });
  });
});

describe('shopService 1인 구매 제한', () => {
  it('purchase_limit를 넘는 구매는 LIMIT_REACHED로 거부된다', async () => {
    seedUser(db, 'buyer', 100000);
    await createItem({
      type: 'border', name: '한정 테두리', description: null, price: 1000,
      style_json: null, font_url: null, font_family: null, purchase_limit: 1
    });
    const items = await getAllItems();
    const itemId = items[0].id;

    const first = await buyItem('buyer', itemId);
    expect(first.ok).toBe(true);

    const second = await buyItem('buyer', itemId);
    expect(second.ok).toBe(false);
    expect(second.reason).toBe('LIMIT_REACHED');

    // 구매 횟수는 1로 집계
    const purchases = await getUserPurchases('buyer');
    expect(purchases[itemId]).toBe(1);
  });

  it('purchase_limit=0(무제한)은 반복 구매가 가능하다', async () => {
    seedUser(db, 'buyer', 100000);
    await createItem({
      type: 'name_effect', name: '무제한 효과', description: null, price: 100,
      style_json: null, font_url: null, font_family: null, purchase_limit: 0
    });
    const itemId = (await getAllItems())[0].id;
    expect((await buyItem('buyer', itemId)).ok).toBe(true);
    expect((await buyItem('buyer', itemId)).ok).toBe(true);
  });

  it('포인트가 부족하면 INSUFFICIENT_POINT로 거부된다', async () => {
    seedUser(db, 'poor', 50);
    await createItem({
      type: 'border', name: '비싼 테두리', description: null, price: 1000,
      style_json: null, font_url: null, font_family: null, purchase_limit: 0
    });
    const itemId = (await getAllItems())[0].id;
    const res = await buyItem('poor', itemId);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('INSUFFICIENT_POINT');
  });
});

describe('shopService 판매 활성 상태', () => {
  it('비활성 상품을 활성화하면 관리자 목록과 판매 목록에 즉시 반영된다', async () => {
    await createItem({
      type: 'border', name: '활성화 테스트 테두리', description: null, price: 1000,
      style_json: null, font_url: null, font_family: null, purchase_limit: 0, active: false
    });
    const [created] = await getAllItems();

    expect(created.active).toBe(false);
    expect(await getActiveItems()).toEqual([]);

    await updateItem(created.id, { active: true });

    expect((await getAllItems())[0].active).toBe(true);
    await expect(getActiveItems()).resolves.toMatchObject([{ id: created.id, active: true }]);
  });
});

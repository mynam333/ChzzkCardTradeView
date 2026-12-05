-- ============================================================
-- 치카포 - Supabase(PostgreSQL) 초기 스키마 구성
-- SQLite 문법과 다른 부분: SERIAL, TIMESTAMP, BOOLEAN 타입 등
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. 유저 테이블
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,                         -- 치지직 로그인 UID
    username TEXT NOT NULL,                      -- 치지직 닉네임
    avatar_url TEXT,                             -- 프로필 이미지 URL
    role TEXT DEFAULT 'USER',                    -- 권한 구분 ('USER' 또는 'ADMIN')
    point BIGINT DEFAULT 0,                      -- 보유 재화
    last_free_draw TIMESTAMPTZ,                  -- 마지막 무료 뽑기 충전 구간
    free_draw_tickets INTEGER NOT NULL DEFAULT 0, -- 주기 충전 무료 소환 기회
    bonus_free_draw_tickets INTEGER NOT NULL DEFAULT 0, -- 쿠폰/보상 추가 무료 소환 티켓
    banned_until TIMESTAMPTZ,                    -- 유저 차단 만료 일시 (NULL = 차단 없음)
    ban_reason TEXT,                             -- 유저 차단 사유 (nullable)
    representative_card_channel_id TEXT,         -- 대표 카드로 지정한 스트리머 채널 ID (nullable)
    representative_card_star INTEGER,            -- 대표 카드 별 등급 (nullable, 레거시는 미지정)
    status_message TEXT,                         -- 프로필 상태 메시지
    access_token TEXT,                           -- 치지직 OAuth access_token (암호화 저장)
    refresh_token TEXT,                          -- 치지직 OAuth refresh_token (암호화 저장)
    token_expires_at TIMESTAMPTZ,                -- 치지직 access_token 만료 시각
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_active
    ON auth_sessions(user_id, revoked_at, expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires_at
    ON auth_sessions(expires_at);

CREATE TABLE IF NOT EXISTS chat_attachment_quota_locks (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS chat_attachment_quota_reservations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reserved_bytes BIGINT NOT NULL CHECK (reserved_bytes > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chat_attachment_quota_reservations_user
    ON chat_attachment_quota_reservations(user_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_chat_attachment_quota_reservations_expiry
    ON chat_attachment_quota_reservations(expires_at);

CREATE TABLE IF NOT EXISTS deleted_user_accounts (
    user_id TEXT PRIMARY KEY,
    deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    username_snapshot TEXT,
    avatar_url_snapshot TEXT,
    point_at_deletion BIGINT
);
ALTER TABLE deleted_user_accounts
    ADD COLUMN IF NOT EXISTS username_snapshot TEXT,
    ADD COLUMN IF NOT EXISTS avatar_url_snapshot TEXT,
    ADD COLUMN IF NOT EXISTS point_at_deletion BIGINT;

CREATE INDEX IF NOT EXISTS idx_users_username_trgm ON users USING GIN (username gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_users_id_trgm ON users USING GIN (id gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_users_banned_until ON users(banned_until) WHERE banned_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_deleted_user_accounts_username_trgm ON deleted_user_accounts USING GIN (username_snapshot gin_trgm_ops);

CREATE TABLE IF NOT EXISTS user_asset_rankings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    avatar_url TEXT,
    role TEXT NOT NULL DEFAULT 'USER',
    point BIGINT NOT NULL DEFAULT 0,
    last_free_draw TIMESTAMPTZ,
    banned_until TIMESTAMPTZ,
    ban_reason TEXT,
    status_message TEXT,
    last_seen_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ,
    card_count BIGINT NOT NULL DEFAULT 0,
    cards_value BIGINT NOT NULL DEFAULT 0,
    total_asset BIGINT NOT NULL DEFAULT 0,
    total_rank BIGINT NOT NULL,
    cards_rank BIGINT NOT NULL,
    snapshot_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_asset_rankings_total ON user_asset_rankings(total_rank, user_id);
CREATE INDEX IF NOT EXISTS idx_user_asset_rankings_cards ON user_asset_rankings(cards_rank, user_id);
CREATE INDEX IF NOT EXISTS idx_user_asset_rankings_username_trgm ON user_asset_rankings USING GIN (username gin_trgm_ops);

CREATE TABLE IF NOT EXISTS user_asset_ranking_cards (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    star INTEGER NOT NULL DEFAULT 0,
    card_count BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY(user_id, channel_id, star)
);
CREATE INDEX IF NOT EXISTS idx_user_asset_ranking_cards_channel_star_user ON user_asset_ranking_cards(channel_id, star, user_id);
CREATE INDEX IF NOT EXISTS idx_user_asset_ranking_cards_user ON user_asset_ranking_cards(user_id);

CREATE TABLE IF NOT EXISTS point_ledger_entries (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    counterparty_user_id TEXT,
    amount BIGINT NOT NULL,
    balance_after BIGINT,
    source_type TEXT NOT NULL,
    source_id TEXT,
    reason TEXT NOT NULL,
    description TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_point_ledger_user_id ON point_ledger_entries(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_point_ledger_counterparty ON point_ledger_entries(counterparty_user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_point_ledger_source ON point_ledger_entries(source_type, source_id);

CREATE TABLE IF NOT EXISTS asset_event_logs (
    id BIGSERIAL PRIMARY KEY,
    event_key TEXT UNIQUE,
    user_id TEXT,
    counterparty_user_id TEXT,
    from_user_id TEXT,
    to_user_id TEXT,
    asset_type TEXT NOT NULL,
    action TEXT NOT NULL,
    amount BIGINT,
    quantity INTEGER,
    balance_after BIGINT,
    source_type TEXT NOT NULL DEFAULT 'unknown',
    source_id TEXT,
    reason TEXT NOT NULL,
    description TEXT,
    card_id INTEGER,
    channel_id TEXT,
    serial_number INTEGER,
    star INTEGER,
    item_id INTEGER,
    item_type TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_asset_event_user ON asset_event_logs(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_asset_event_counterparty ON asset_event_logs(counterparty_user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_asset_event_from_to ON asset_event_logs(from_user_id, to_user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_asset_event_asset_action ON asset_event_logs(asset_type, action, id DESC);
CREATE INDEX IF NOT EXISTS idx_asset_event_source ON asset_event_logs(source_type, source_id);
CREATE INDEX IF NOT EXISTS idx_asset_event_card ON asset_event_logs(card_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_asset_event_item ON asset_event_logs(item_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_asset_event_created ON asset_event_logs(created_at);

CREATE TABLE IF NOT EXISTS market_transaction_audit_logs (
    id BIGSERIAL PRIMARY KEY,
    audit_key TEXT NOT NULL,
    listing_id BIGINT,
    event_type TEXT NOT NULL,
    related_user_id TEXT,
    seller_id TEXT,
    buyer_id TEXT,
    current_bidder_id TEXT,
    user_card_id BIGINT,
    channel_id TEXT,
    serial_number BIGINT,
    star INTEGER,
    price BIGINT,
    status TEXT,
    listing_type TEXT,
    current_bid BIGINT,
    bid_reserved BIGINT,
    fee BIGINT,
    settled_amount BIGINT,
    listing_created_at TIMESTAMPTZ,
    listing_updated_at TIMESTAMPTZ,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE market_transaction_audit_logs
    ADD COLUMN IF NOT EXISTS audit_key TEXT,
    ADD COLUMN IF NOT EXISTS listing_id BIGINT,
    ADD COLUMN IF NOT EXISTS event_type TEXT,
    ADD COLUMN IF NOT EXISTS related_user_id TEXT,
    ADD COLUMN IF NOT EXISTS seller_id TEXT,
    ADD COLUMN IF NOT EXISTS buyer_id TEXT,
    ADD COLUMN IF NOT EXISTS current_bidder_id TEXT,
    ADD COLUMN IF NOT EXISTS user_card_id BIGINT,
    ADD COLUMN IF NOT EXISTS channel_id TEXT,
    ADD COLUMN IF NOT EXISTS serial_number BIGINT,
    ADD COLUMN IF NOT EXISTS star INTEGER,
    ADD COLUMN IF NOT EXISTS price BIGINT,
    ADD COLUMN IF NOT EXISTS status TEXT,
    ADD COLUMN IF NOT EXISTS listing_type TEXT,
    ADD COLUMN IF NOT EXISTS current_bid BIGINT,
    ADD COLUMN IF NOT EXISTS bid_reserved BIGINT,
    ADD COLUMN IF NOT EXISTS fee BIGINT,
    ADD COLUMN IF NOT EXISTS settled_amount BIGINT,
    ADD COLUMN IF NOT EXISTS listing_created_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS listing_updated_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE UNIQUE INDEX IF NOT EXISTS uniq_market_audit_key ON market_transaction_audit_logs(audit_key);
CREATE INDEX IF NOT EXISTS idx_market_audit_listing ON market_transaction_audit_logs(listing_id, event_type);
CREATE INDEX IF NOT EXISTS idx_market_audit_user ON market_transaction_audit_logs(related_user_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_market_audit_seller ON market_transaction_audit_logs(seller_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_market_audit_buyer ON market_transaction_audit_logs(buyer_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_market_audit_bidder ON market_transaction_audit_logs(current_bidder_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS tutorial_rewards (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reward_key TEXT NOT NULL,
    reward_type TEXT NOT NULL,
    reward_amount INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY(user_id, reward_key)
);

CREATE TABLE IF NOT EXISTS titles (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    css TEXT NOT NULL DEFAULT '',
    icon_name TEXT,
    icon_color TEXT NOT NULL DEFAULT '#ffffff',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_titles (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
    awarded_at TIMESTAMPTZ DEFAULT NOW(),
    is_equipped BOOLEAN NOT NULL DEFAULT FALSE,
    grant_source TEXT NOT NULL DEFAULT 'manual',
    PRIMARY KEY (user_id, title_id)
);

CREATE INDEX IF NOT EXISTS idx_user_titles_user ON user_titles(user_id);
ALTER TABLE titles ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE user_titles ADD COLUMN IF NOT EXISTS is_equipped BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE user_titles ADD COLUMN IF NOT EXISTS grant_source TEXT NOT NULL DEFAULT 'manual';
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_titles_equipped ON user_titles(user_id) WHERE is_equipped = TRUE;
CREATE INDEX IF NOT EXISTS idx_user_titles_grant_source ON user_titles(grant_source, title_id);

-- 2. 스트리머 테이블
CREATE TABLE IF NOT EXISTS streamers (
    channel_id TEXT PRIMARY KEY,                 -- 치지직 채널 고유 ID
    name TEXT NOT NULL,                          -- 스트리머 활동명
    logo_url TEXT,                               -- 치지직 기본 프로필 로고 URL
    custom_image_url TEXT,                       -- 커스텀 이미지 URL (0성, NULL 가능)
    custom_image_url_1 TEXT,                      -- 1성 커스텀 카드 이미지
    custom_image_url_2 TEXT,                      -- 2성 커스텀 카드 이미지
    custom_image_url_3 TEXT,                      -- 3성 커스텀 카드 이미지
    custom_image_url_4 TEXT,                      -- 4성 커스텀 카드 이미지
    custom_image_url_5 TEXT,                      -- 5성 커스텀 카드 이미지
    is_image_banned BOOLEAN DEFAULT FALSE,       -- 커스텀 이미지 업로드 권한 차단 여부
    follower_count INTEGER DEFAULT 0,            -- 실시간 팔로워 수
    activity_score INTEGER DEFAULT 0,            -- 활동 지표 환산 점수
    base_value INTEGER DEFAULT 1000,             -- 현재 환산 시세 (재화 기준)
    is_active BOOLEAN DEFAULT FALSE,             -- 현재 방송 중 여부
    broadcast_count INTEGER DEFAULT 0,            -- 방송 켠 횟수
    broadcast_minutes INTEGER DEFAULT 0,          -- 누적 방송 시간(분)
    chat_count INTEGER DEFAULT 0,                 -- 실시간 채팅 누적 갯수
    broadcast_multiplier DOUBLE PRECISION DEFAULT 1.0, -- 실시간 방송 감가 배율 (0.2 ~ 1.2)
    prev_value INTEGER DEFAULT 1000,              -- 이전 환산 시세 (등락률 계산용)
    last_broadcast_at TIMESTAMPTZ,                -- 마지막 방송 감지 일시
    registered_by TEXT,                           -- 카드를 등록한 유저의 ID (nullable)
    lifecycle_id TEXT NOT NULL DEFAULT md5(random()::text || clock_timestamp()::text),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_streamers_name_trgm ON streamers USING GIN (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_streamers_active_value ON streamers(is_active, base_value DESC);

-- 상점 아이템 (기존 13번 테이블)
-- user_cards가 shop_items를 외래키로 참조하므로 먼저 생성합니다.
CREATE TABLE IF NOT EXISTS shop_items (
    id SERIAL PRIMARY KEY,
    type TEXT NOT NULL,                          -- 'border' 또는 'name_effect'
    name TEXT NOT NULL,
    description TEXT,
    price BIGINT NOT NULL DEFAULT 0,
    style_json TEXT,                             -- React 인라인 스타일 객체(JSON 문자열)
    font_url TEXT,                               -- 이름 이펙트용 웹폰트 URL (선택)
    font_family TEXT,                            -- 폰트 패밀리명 (선택)
    active BOOLEAN DEFAULT TRUE,
    purchase_limit INTEGER DEFAULT 0,            -- 1인 최대 구매 갯수 (0 = 무제한)
    listed_at TIMESTAMPTZ,                       -- 상점에 활성 등록된 시각
    sale_start_at TIMESTAMPTZ,                   -- 한정판매 시작 시각
    sale_end_at TIMESTAMPTZ,                     -- 한정판매 종료 시각
    limited_total_quantity INTEGER NOT NULL DEFAULT 0,
    sold_quantity INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. 유저 보유 카드 매핑 테이블
CREATE TABLE IF NOT EXISTS user_cards (
    id SERIAL PRIMARY KEY,                       -- 자동 증가 고유 ID
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL REFERENCES streamers(channel_id) ON DELETE CASCADE,
    serial_number INTEGER NOT NULL,              -- 발행 일련번호
    star INTEGER DEFAULT 0,                       -- 합성 별 등급 (0~5)
    border_item_id INTEGER REFERENCES shop_items(id) ON DELETE SET NULL,
    name_effect_item_id INTEGER REFERENCES shop_items(id) ON DELETE SET NULL,
    is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
    is_locked BOOLEAN NOT NULL DEFAULT FALSE,
    favorite_order INTEGER,
    favorite_at TIMESTAMPTZ,
    acquired_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_card_serials (
    channel_id TEXT PRIMARY KEY REFERENCES streamers(channel_id) ON DELETE CASCADE,
    last_serial BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. 1:1 교환 제안 테이블
CREATE TABLE IF NOT EXISTS trades (
    id SERIAL PRIMARY KEY,
    sender_id TEXT NOT NULL REFERENCES users(id),
    receiver_id TEXT NOT NULL REFERENCES users(id),
    sender_offer JSONB NOT NULL,                 -- { cards: [], point: 0 }
    receiver_offer JSONB NOT NULL,               -- { cards: [], point: 0 }
    status TEXT DEFAULT 'PENDING',               -- 'PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED'
    created_at TIMESTAMPTZ DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

-- 5. 스트리머 시세 히스토리 테이블
CREATE TABLE IF NOT EXISTS value_history (
    id SERIAL PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES streamers(channel_id) ON DELETE CASCADE,
    value BIGINT NOT NULL,
    recorded_at TIMESTAMPTZ DEFAULT NOW()
);

-- 6. 쿠폰 테이블
CREATE TABLE IF NOT EXISTS coupons (
    id SERIAL PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    coupon_type TEXT NOT NULL,                   -- 'single' 또는 'multi'
    reward_type TEXT NOT NULL DEFAULT 'point',   -- 'point'(재화), 'card'(스트리머 카드), 'cosmetic'(코스메틱), 'minigame_ticket'(추가 미니게임 티켓), 'free_draw_ticket'(추가 무료 소환 티켓)
    points INTEGER NOT NULL DEFAULT 0,           -- reward_type='point' 지급 재화
    reward_channel_id TEXT,                      -- reward_type='card' 지급 스트리머 채널 ID
    reward_item_id INTEGER,                      -- reward_type='cosmetic' 지급 상점 아이템 ID
    reward_quantity INTEGER DEFAULT 0,           -- card/cosmetic/minigame_ticket/free_draw_ticket 지급 수량
    rewards JSONB NOT NULL DEFAULT '[]'::JSONB,  -- 다중 보상 배열. 비어 있으면 레거시 단일 보상 컬럼 사용
    max_uses INTEGER DEFAULT 1,                  -- 발급 갯수(single), multi는 0=무제한
    used_count INTEGER DEFAULT 0,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 7. 쿠폰 사용 로그 테이블
CREATE TABLE IF NOT EXISTS coupon_logs (
    id SERIAL PRIMARY KEY,
    coupon_id INTEGER NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    redeemed_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(coupon_id, user_id)                   -- 1인 1회 제한
);

-- 8. 공지사항 및 팝업 테이블
CREATE TABLE IF NOT EXISTS announcements (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    is_popup BOOLEAN DEFAULT FALSE,
    is_pinned BOOLEAN DEFAULT FALSE,
    popup_expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 9. PWA 푸시 구독 정보 테이블
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id SERIAL PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL,
    auth_key TEXT NOT NULL,
    p256dh_key TEXT NOT NULL,
    origin TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(user_id, endpoint)
);
DELETE FROM push_subscriptions ps
USING push_subscriptions newer
WHERE ps.endpoint = newer.endpoint
  AND ps.id < newer.id;
CREATE UNIQUE INDEX IF NOT EXISTS idx_push_subscriptions_endpoint ON push_subscriptions(endpoint);
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS origin TEXT;

-- 10. 예약 푸시 알림 테이블
CREATE TABLE IF NOT EXISTS push_notifications (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    coupon_code TEXT,
    status TEXT DEFAULT 'pending',               -- 'pending', 'sent'
    scheduled_at TIMESTAMPTZ,
    sent_at TIMESTAMPTZ,                          -- 실제 발송 완료 시각
    created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE push_notifications ADD COLUMN IF NOT EXISTS coupon_code TEXT;
ALTER TABLE push_notifications ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;

-- 11. 카드 신고 내역 테이블
CREATE TABLE IF NOT EXISTS card_reports (
    id SERIAL PRIMARY KEY,
    reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL REFERENCES streamers(channel_id) ON DELETE CASCADE,
    reported_image_url TEXT NOT NULL,
    star INTEGER DEFAULT 0,                       -- 신고된 카드의 별(0~5성)
    reason TEXT NOT NULL,
    status TEXT DEFAULT 'pending',               -- 'pending', 'resolved', 'rejected'
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 스트리머 카드 재등록 금지 목록
CREATE TABLE IF NOT EXISTS streamer_registration_blocks (
    channel_id TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    blocked_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 12. 인앱 알림함 테이블
CREATE TABLE IF NOT EXISTS notifications (
    id SERIAL PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT,
    link TEXT,
    group_key TEXT,
    is_read BOOLEAN DEFAULT FALSE,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS group_key TEXT;
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_notifications_group_key ON notifications(user_id, group_key, deleted_at);
CREATE INDEX IF NOT EXISTS idx_notifications_user_active_latest
  ON notifications(user_id, created_at DESC, id DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread_active
  ON notifications(user_id)
  WHERE is_read = FALSE AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_notifications_group_key ON notifications(user_id, group_key) WHERE group_key IS NOT NULL;

-- 14. 유저 보유 코스메틱 (미장착 수량)
CREATE TABLE IF NOT EXISTS user_cosmetics (
    id SERIAL PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES shop_items(id) ON DELETE CASCADE,
    quantity INTEGER DEFAULT 0,
    UNIQUE(user_id, item_id)
);

-- 상점 아이템 1인 구매 횟수 (구매 제한 추적)
CREATE TABLE IF NOT EXISTS shop_purchases (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES shop_items(id) ON DELETE CASCADE,
    count INTEGER DEFAULT 0,
    PRIMARY KEY(user_id, item_id)
);

-- 15. 미니게임 티켓 및 세션
CREATE TABLE IF NOT EXISTS user_minigame_tickets (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    current_tickets INTEGER NOT NULL DEFAULT 5,  -- 자동 충전되는 기본 티켓(최대 5장)
    bonus_tickets INTEGER NOT NULL DEFAULT 0,    -- 쿠폰 등으로 지급되는 초과 티켓(기본 충전 티켓 소진 후 소모)
    last_charged_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS minigame_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'STARTED',
    target_data TEXT,
    ticket_spent_type TEXT DEFAULT 'NONE',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    earned_points INTEGER DEFAULT 0,
    validation_version INTEGER NOT NULL DEFAULT 0,
    progress_data TEXT NOT NULL DEFAULT '{}',
    progress_revision INTEGER NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ,
    result_data TEXT
);

-- 유저 차단 (blocker_id가 blocked_id에게 받은 교환 제안을 차단)
CREATE TABLE IF NOT EXISTS user_blocks (
    blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY(blocker_id, blocked_id)
);
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks(blocked_id);

CREATE TABLE IF NOT EXISTS friend_requests (
    id BIGSERIAL PRIMARY KEY,
    requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    receiver_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    responded_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_friend_requests_requester ON friend_requests(requester_id, status);
CREATE INDEX IF NOT EXISTS idx_friend_requests_receiver ON friend_requests(receiver_id, status);
CREATE INDEX IF NOT EXISTS idx_friend_requests_pair_status ON friend_requests(requester_id, receiver_id, status);

CREATE TABLE IF NOT EXISTS friendships (
    user_a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY(user_a_id, user_b_id)
);
CREATE INDEX IF NOT EXISTS idx_friendships_user_b ON friendships(user_b_id);

CREATE TABLE IF NOT EXISTS chat_rooms (
    id BIGSERIAL PRIMARY KEY,
    user_a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_admin_room BOOLEAN DEFAULT FALSE,
    closed_at TIMESTAMPTZ,
    closed_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    deleted_for_a BOOLEAN DEFAULT FALSE,
    deleted_for_b BOOLEAN DEFAULT FALSE,
    hidden_after_a TIMESTAMPTZ,
    hidden_after_b TIMESTAMPTZ,
    muted_for_a BOOLEAN DEFAULT FALSE,
    muted_for_b BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(user_a_id, user_b_id)
);
CREATE INDEX IF NOT EXISTS idx_chat_rooms_user_a ON chat_rooms(user_a_id, deleted_for_a, updated_at);
CREATE INDEX IF NOT EXISTS idx_chat_rooms_user_b ON chat_rooms(user_b_id, deleted_for_b, updated_at);
CREATE INDEX IF NOT EXISTS idx_chat_rooms_user_a_active ON chat_rooms(user_a_id, updated_at DESC) WHERE deleted_for_a = FALSE;
CREATE INDEX IF NOT EXISTS idx_chat_rooms_user_b_active ON chat_rooms(user_b_id, updated_at DESC) WHERE deleted_for_b = FALSE;
CREATE INDEX IF NOT EXISTS idx_chat_rooms_closed_by ON chat_rooms(closed_by_user_id);

CREATE TABLE IF NOT EXISTS chat_messages (
    id BIGSERIAL PRIMARY KEY,
    room_id BIGINT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    message_type TEXT NOT NULL DEFAULT 'text',
    attachment_url TEXT,
    attachment_mime TEXT,
    attachment_size_bytes BIGINT,
    attachment_width INTEGER,
    attachment_height INTEGER,
    attachment_expires_at TIMESTAMPTZ,
    attachment_deleted_at TIMESTAMPTZ,
    link_preview_json JSONB,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_room_id ON chat_messages(room_id, id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_room_visible_latest
  ON chat_messages(room_id, id DESC)
  WHERE attachment_deleted_at IS NULL OR message_type <> 'image';
CREATE INDEX IF NOT EXISTS idx_chat_messages_unread ON chat_messages(room_id, sender_id, read_at);
CREATE INDEX IF NOT EXISTS idx_chat_messages_attachment_expiry ON chat_messages(message_type, attachment_expires_at, attachment_deleted_at);
CREATE INDEX IF NOT EXISTS idx_chat_messages_sender_attachments ON chat_messages(sender_id, message_type, attachment_deleted_at, attachment_expires_at);
CREATE INDEX IF NOT EXISTS idx_chat_messages_sender ON chat_messages(sender_id);

CREATE TABLE IF NOT EXISTS link_previews (
    url_hash TEXT PRIMARY KEY,
    normalized_url TEXT NOT NULL,
    preview_json JSONB,
    status TEXT NOT NULL DEFAULT 'success',
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_link_previews_expires ON link_previews(expires_at);

-- ============================================================
-- 기존 배포 호환: 신규 컬럼 멱등 추가 (CREATE TABLE IF NOT EXISTS는 컬럼을 추가하지 않으므로 필요)
-- ============================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS representative_card_channel_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS representative_card_star INTEGER;
ALTER TABLE users ADD COLUMN IF NOT EXISTS status_message TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_reason TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS access_token TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS refresh_token TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_expires_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS free_draw_tickets INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS bonus_free_draw_tickets INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ALTER COLUMN point TYPE BIGINT USING point::BIGINT;
ALTER TABLE deleted_user_accounts ALTER COLUMN point_at_deletion TYPE BIGINT USING point_at_deletion::BIGINT;
ALTER TABLE user_asset_rankings ALTER COLUMN point TYPE BIGINT USING point::BIGINT;
ALTER TABLE point_ledger_entries ALTER COLUMN amount TYPE BIGINT USING amount::BIGINT;
ALTER TABLE point_ledger_entries ALTER COLUMN balance_after TYPE BIGINT USING balance_after::BIGINT;
ALTER TABLE asset_event_logs ALTER COLUMN amount TYPE BIGINT USING amount::BIGINT;
ALTER TABLE asset_event_logs ALTER COLUMN balance_after TYPE BIGINT USING balance_after::BIGINT;
ALTER TABLE streamers ADD COLUMN IF NOT EXISTS broadcast_minutes INTEGER DEFAULT 0;
ALTER TABLE streamers ADD COLUMN IF NOT EXISTS last_broadcast_at TIMESTAMPTZ;
ALTER TABLE streamers ADD COLUMN IF NOT EXISTS custom_image_url_1 TEXT;
ALTER TABLE streamers ADD COLUMN IF NOT EXISTS custom_image_url_2 TEXT;
ALTER TABLE streamers ADD COLUMN IF NOT EXISTS custom_image_url_3 TEXT;
ALTER TABLE streamers ADD COLUMN IF NOT EXISTS custom_image_url_4 TEXT;
ALTER TABLE streamers ADD COLUMN IF NOT EXISTS custom_image_url_5 TEXT;
ALTER TABLE streamers ADD COLUMN IF NOT EXISTS registered_by TEXT;
ALTER TABLE streamers ADD COLUMN IF NOT EXISTS serial_number INTEGER;
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS reward_type TEXT NOT NULL DEFAULT 'point';
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS reward_channel_id TEXT;
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS reward_item_id INTEGER;
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS reward_quantity INTEGER DEFAULT 0;
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS rewards JSONB NOT NULL DEFAULT '[]'::JSONB;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE shop_items ADD COLUMN IF NOT EXISTS purchase_limit INTEGER DEFAULT 0;
ALTER TABLE shop_items ADD COLUMN IF NOT EXISTS listed_at TIMESTAMPTZ;
ALTER TABLE shop_items ADD COLUMN IF NOT EXISTS sale_start_at TIMESTAMPTZ;
ALTER TABLE shop_items ADD COLUMN IF NOT EXISTS sale_end_at TIMESTAMPTZ;
ALTER TABLE shop_items ADD COLUMN IF NOT EXISTS limited_total_quantity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shop_items ADD COLUMN IF NOT EXISTS sold_quantity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shop_items ALTER COLUMN style_json TYPE TEXT;
ALTER TABLE shop_items ALTER COLUMN price TYPE BIGINT USING price::BIGINT;
UPDATE shop_items SET listed_at = COALESCE(created_at, NOW()) WHERE active = TRUE AND listed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_shop_items_active_listed ON shop_items(active, listed_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_shop_items_limited_sale ON shop_items(active, sale_start_at, sale_end_at, limited_total_quantity, sold_quantity);
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS star INTEGER DEFAULT 0;
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS border_item_id INTEGER;
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS name_effect_item_id INTEGER;
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS is_locked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS favorite_order INTEGER;
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS favorite_at TIMESTAMPTZ;
ALTER TABLE user_minigame_tickets ADD COLUMN IF NOT EXISTS bonus_tickets INTEGER NOT NULL DEFAULT 0;
ALTER TABLE minigame_sessions ADD COLUMN IF NOT EXISTS ticket_spent_type TEXT DEFAULT 'NONE';
ALTER TABLE minigame_sessions ADD COLUMN IF NOT EXISTS validation_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE minigame_sessions ADD COLUMN IF NOT EXISTS progress_data TEXT NOT NULL DEFAULT '{}';
ALTER TABLE minigame_sessions ADD COLUMN IF NOT EXISTS progress_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE minigame_sessions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE minigame_sessions ADD COLUMN IF NOT EXISTS result_data TEXT;

-- 한 사용자의 보상형 STARTED 세션은 하나만 유지한다. 기존 중복은 최신 세션만 남기고 안전하게 만료한다.
WITH ranked_paid_sessions AS (
    SELECT id,
           ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC, id DESC) AS rn
      FROM minigame_sessions
     WHERE status = 'STARTED'
       AND ticket_spent_type IN ('BASE', 'BONUS')
)
UPDATE minigame_sessions AS session
   SET status = 'EXPIRED',
       completed_at = COALESCE(session.completed_at, NOW())
  FROM ranked_paid_sessions AS ranked
 WHERE session.id = ranked.id
   AND ranked.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_minigame_sessions_paid_started_user
    ON minigame_sessions (user_id)
 WHERE status = 'STARTED'
   AND ticket_spent_type IN ('BASE', 'BONUS');
CREATE INDEX IF NOT EXISTS idx_minigame_sessions_status_created
    ON minigame_sessions (status, created_at, id);
CREATE INDEX IF NOT EXISTS idx_minigame_sessions_user_game_status_created
    ON minigame_sessions (user_id, game_type, status, created_at DESC);
ALTER TABLE value_history ALTER COLUMN value TYPE BIGINT USING value::BIGINT;

-- 하위 호환성 유지: user_cards 테이블에 코스메틱 외래키 제약조건 추가
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 
        FROM information_schema.table_constraints 
        WHERE table_name = 'user_cards' 
          AND constraint_name = 'user_cards_border_item_id_fkey'
    ) THEN
        ALTER TABLE user_cards 
        ADD CONSTRAINT user_cards_border_item_id_fkey 
        FOREIGN KEY (border_item_id) REFERENCES shop_items(id) ON DELETE SET NULL;
    END IF;

    IF NOT EXISTS (
        SELECT 1 
        FROM information_schema.table_constraints 
        WHERE table_name = 'user_cards' 
          AND constraint_name = 'user_cards_name_effect_item_id_fkey'
    ) THEN
        ALTER TABLE user_cards 
        ADD CONSTRAINT user_cards_name_effect_item_id_fkey 
        FOREIGN KEY (name_effect_item_id) REFERENCES shop_items(id) ON DELETE SET NULL;
    END IF;
END $$;

-- ============================================================
-- 인덱스 설정 (자주 조회되는 컬럼 최적화)
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_user_cards_user_id ON user_cards(user_id);
CREATE INDEX IF NOT EXISTS idx_user_cards_channel_id ON user_cards(channel_id);
CREATE INDEX IF NOT EXISTS idx_user_cards_user_visible ON user_cards(user_id, is_hidden);
CREATE INDEX IF NOT EXISTS idx_user_cards_user_locked ON user_cards(user_id, is_locked);
CREATE INDEX IF NOT EXISTS idx_user_cards_channel_star_visible ON user_cards(channel_id, star, is_hidden);
CREATE INDEX IF NOT EXISTS idx_user_cards_visible_user_channel_star
  ON user_cards(user_id, channel_id, star)
  WHERE is_hidden = FALSE;
CREATE INDEX IF NOT EXISTS idx_user_cards_channel_serial
  ON user_cards(channel_id, serial_number);
CREATE INDEX IF NOT EXISTS idx_user_cards_unlocked_user_channel_id
  ON user_cards(user_id, channel_id, id)
  WHERE is_locked = FALSE;
CREATE INDEX IF NOT EXISTS idx_user_cards_user_inventory_order
  ON user_cards(user_id, favorite_order ASC NULLS LAST, id DESC);
CREATE INDEX IF NOT EXISTS idx_user_cards_user_favorite_max
  ON user_cards(user_id, favorite_order DESC)
  WHERE favorite_order IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_trades_sender_id ON trades(sender_id);
CREATE INDEX IF NOT EXISTS idx_trades_receiver_id ON trades(receiver_id);
CREATE INDEX IF NOT EXISTS idx_trades_status ON trades(status);
CREATE INDEX IF NOT EXISTS idx_value_history_channel_id ON value_history(channel_id);
CREATE INDEX IF NOT EXISTS idx_value_history_recorded_at ON value_history(recorded_at);
CREATE INDEX IF NOT EXISTS idx_value_history_channel_recorded ON value_history(channel_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_value_history_recorded_channel ON value_history(recorded_at DESC, channel_id);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON push_subscriptions(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_push_subscriptions_endpoint ON push_subscriptions(endpoint);
CREATE INDEX IF NOT EXISTS idx_card_reports_status ON card_reports(status);

CREATE TABLE IF NOT EXISTS system_configs (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- ============================================================
-- 원자적 연산을 위한 RPC 함수 (동시성 안전성 보장)
-- 백엔드 SupabaseRepository에서 .rpc()로 호출합니다.
-- ============================================================

-- 포인트 원자적 증감 (delta 음수 가능)
DROP FUNCTION IF EXISTS increment_user_point(TEXT, INTEGER);
CREATE OR REPLACE FUNCTION increment_user_point(p_id TEXT, p_delta BIGINT)
RETURNS VOID AS $$
  UPDATE users SET point = point + p_delta WHERE id = p_id;
$$ LANGUAGE sql;

-- 잔액이 충분할 때만 차감 (성공 시 TRUE, 부족 시 FALSE)
DROP FUNCTION IF EXISTS deduct_user_point(TEXT, INTEGER);
CREATE OR REPLACE FUNCTION deduct_user_point(p_id TEXT, p_amount BIGINT)
RETURNS BOOLEAN AS $$
DECLARE
  updated INTEGER;
BEGIN
  UPDATE users SET point = point - p_amount
   WHERE id = p_id AND point >= p_amount;
  GET DIAGNOSTICS updated = ROW_COUNT;
  RETURN updated > 0;
END;
$$ LANGUAGE plpgsql;

-- 사이트 인사이트: KST wall-clock 기준 원시 이벤트·세션·시간 롤업
CREATE TABLE IF NOT EXISTS analytics_events (
  id BIGSERIAL PRIMARY KEY,
  event_type VARCHAR(32) NOT NULL,
  session_id VARCHAR(96) NOT NULL,
  user_id VARCHAR(191),
  ip_hash VARCHAR(64),
  path VARCHAR(384),
  route_group VARCHAR(80),
  device_type VARCHAR(32),
  browser_name VARCHAR(64),
  os_name VARCHAR(64),
  viewport_width INT,
  viewport_height INT,
  timezone VARCHAR(80),
  language VARCHAR(32),
  is_authenticated SMALLINT NOT NULL DEFAULT 0,
  user_role VARCHAR(32),
  duration_seconds INT,
  feature_name VARCHAR(96),
  feature_props_json TEXT,
  referrer_host VARCHAR(191),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS analytics_sessions (
  session_id VARCHAR(96) PRIMARY KEY,
  user_id VARCHAR(191),
  ip_hash VARCHAR(64),
  first_seen_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_path VARCHAR(384),
  route_group VARCHAR(80),
  device_type VARCHAR(32),
  browser_name VARCHAR(64),
  os_name VARCHAR(64),
  timezone VARCHAR(80),
  language VARCHAR(32),
  is_authenticated SMALLINT NOT NULL DEFAULT 0,
  user_role VARCHAR(32)
);

CREATE TABLE IF NOT EXISTS analytics_hourly_rollups (
  bucket_at TIMESTAMP NOT NULL,
  dimension_type VARCHAR(32) NOT NULL,
  dimension_key VARCHAR(384) NOT NULL,
  page_views BIGINT NOT NULL DEFAULT 0,
  duration_total_seconds BIGINT NOT NULL DEFAULT 0,
  duration_samples BIGINT NOT NULL DEFAULT 0,
  heartbeats BIGINT NOT NULL DEFAULT 0,
  feature_events BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (bucket_at, dimension_type, dimension_key)
);

CREATE INDEX IF NOT EXISTS idx_analytics_events_created ON analytics_events (created_at);
CREATE INDEX IF NOT EXISTS idx_analytics_events_type_created ON analytics_events (event_type, created_at);
CREATE INDEX IF NOT EXISTS idx_analytics_events_path_created ON analytics_events (path, created_at);
CREATE INDEX IF NOT EXISTS idx_analytics_sessions_last_seen ON analytics_sessions (last_seen_at);
CREATE INDEX IF NOT EXISTS idx_analytics_rollups_dimension_bucket ON analytics_hourly_rollups (dimension_type, bucket_at);

-- 미니게임 보너스 티켓 지급: 기본 티켓은 5장으로 초기화하고, 보너스 티켓은 상한 없이 누적
CREATE OR REPLACE FUNCTION add_minigame_bonus_tickets(p_user_id TEXT, p_amount INTEGER)
RETURNS user_minigame_tickets AS $$
DECLARE
  ticket user_minigame_tickets%ROWTYPE;
  qty INTEGER := GREATEST(COALESCE(p_amount, 0), 0);
BEGIN
  INSERT INTO user_minigame_tickets (user_id, current_tickets, bonus_tickets, last_charged_at, updated_at)
  VALUES (p_user_id, 5, qty, NOW(), NOW())
  ON CONFLICT (user_id)
  DO UPDATE SET
    bonus_tickets = user_minigame_tickets.bonus_tickets + EXCLUDED.bonus_tickets,
    updated_at = NOW()
  RETURNING * INTO ticket;

  RETURN ticket;
END;
$$ LANGUAGE plpgsql;

-- 티켓 자동 충전을 행 잠금 안에서 계산해 조회/게임 시작 간 티켓 복원 경쟁을 방지한다.
CREATE OR REPLACE FUNCTION refresh_minigame_ticket_status(
  p_user_id TEXT,
  p_charge_interval_minutes INTEGER DEFAULT 240
)
RETURNS TABLE (
  user_id TEXT,
  current_tickets INTEGER,
  bonus_tickets INTEGER,
  last_charged_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  seconds_until_next_ticket INTEGER
) AS $$
DECLARE
  ticket user_minigame_tickets%ROWTYPE;
  interval_minutes INTEGER := GREATEST(COALESCE(p_charge_interval_minutes, 240), 1);
  charged_count INTEGER := 0;
  now_at TIMESTAMPTZ := NOW();
BEGIN
  INSERT INTO user_minigame_tickets (user_id, current_tickets, bonus_tickets, last_charged_at, updated_at)
  VALUES (p_user_id, 5, 0, now_at, now_at)
  ON CONFLICT DO NOTHING;

  SELECT source.* INTO ticket
    FROM user_minigame_tickets AS source
   WHERE source.user_id = p_user_id
   FOR UPDATE;

  ticket.current_tickets := LEAST(5, GREATEST(COALESCE(ticket.current_tickets, 5), 0));
  ticket.bonus_tickets := GREATEST(COALESCE(ticket.bonus_tickets, 0), 0);
  IF ticket.last_charged_at IS NULL OR ticket.last_charged_at > now_at THEN
    ticket.last_charged_at := now_at;
  END IF;

  IF ticket.current_tickets >= 5 THEN
    ticket.current_tickets := 5;
    ticket.last_charged_at := now_at;
  ELSE
    charged_count := FLOOR(
      EXTRACT(EPOCH FROM (now_at - ticket.last_charged_at)) / (interval_minutes * 60)
    )::INTEGER;
    IF charged_count > 0 THEN
      ticket.current_tickets := LEAST(5, ticket.current_tickets + charged_count);
      ticket.last_charged_at := CASE
        WHEN ticket.current_tickets >= 5 THEN now_at
        ELSE ticket.last_charged_at + make_interval(mins => charged_count * interval_minutes)
      END;
    END IF;
  END IF;

  UPDATE user_minigame_tickets AS target
     SET current_tickets = ticket.current_tickets,
         bonus_tickets = ticket.bonus_tickets,
         last_charged_at = ticket.last_charged_at,
         updated_at = now_at
   WHERE target.user_id = p_user_id
  RETURNING target.* INTO ticket;

  RETURN QUERY SELECT
    ticket.user_id,
    ticket.current_tickets,
    ticket.bonus_tickets,
    ticket.last_charged_at,
    ticket.updated_at,
    CASE
      WHEN ticket.current_tickets >= 5 THEN interval_minutes * 60
      ELSE GREATEST(
        0,
        CEIL(EXTRACT(EPOCH FROM (
          ticket.last_charged_at + make_interval(mins => interval_minutes) - now_at
        )))::INTEGER
      )
    END;
END;
$$ LANGUAGE plpgsql;

-- 보상형 세션 시작: 충전, 활성 세션 확인, 티켓 차감, 검증 상태 저장을 하나의 트랜잭션으로 수행한다.
CREATE OR REPLACE FUNCTION start_minigame_session_authoritative_atomic(
  p_session_id TEXT,
  p_user_id TEXT,
  p_game_type TEXT,
  p_target_data TEXT,
  p_charge_interval_minutes INTEGER DEFAULT 240,
  p_validation_version INTEGER DEFAULT 0,
  p_progress_data TEXT DEFAULT '{}',
  p_expires_at TIMESTAMPTZ DEFAULT NULL,
  p_result_data TEXT DEFAULT NULL
)
RETURNS TEXT AS $$
DECLARE
  ticket RECORD;
  spent_type TEXT := 'BASE';
BEGIN
  SELECT * INTO ticket
    FROM refresh_minigame_ticket_status(p_user_id, p_charge_interval_minutes);

  IF EXISTS (
    SELECT 1
      FROM minigame_sessions
     WHERE user_id = p_user_id
       AND status = 'STARTED'
       AND ticket_spent_type IN ('BASE', 'BONUS')
  ) THEN
    RETURN 'ACTIVE_SESSION';
  END IF;

  IF COALESCE(ticket.bonus_tickets, 0) + COALESCE(ticket.current_tickets, 0) <= 0 THEN
    RETURN 'NO_TICKET';
  END IF;

  IF COALESCE(ticket.current_tickets, 0) > 0 THEN
    UPDATE user_minigame_tickets
       SET current_tickets = current_tickets - 1,
           updated_at = NOW()
     WHERE user_id = p_user_id;
    spent_type := 'BASE';
  ELSE
    UPDATE user_minigame_tickets
       SET bonus_tickets = bonus_tickets - 1,
           updated_at = NOW()
     WHERE user_id = p_user_id;
    spent_type := 'BONUS';
  END IF;

  INSERT INTO minigame_sessions (
    id, user_id, game_type, status, target_data, ticket_spent_type, created_at,
    validation_version, progress_data, progress_revision, expires_at, result_data
  ) VALUES (
    p_session_id, p_user_id, p_game_type, 'STARTED', p_target_data, spent_type, NOW(),
    GREATEST(COALESCE(p_validation_version, 0), 0), COALESCE(p_progress_data, '{}'), 0,
    p_expires_at, p_result_data
  );

  RETURN 'OK';
EXCEPTION
  WHEN unique_violation THEN
    IF EXISTS (
      SELECT 1
        FROM minigame_sessions
       WHERE user_id = p_user_id
         AND status = 'STARTED'
         AND ticket_spent_type IN ('BASE', 'BONUS')
    ) THEN
      RETURN 'ACTIVE_SESSION';
    END IF;
    RAISE;
END;
$$ LANGUAGE plpgsql;

-- 기존 Supabase 호출 계약은 권위형 원자 함수로 위임한다.
CREATE OR REPLACE FUNCTION start_minigame_session_atomic(
  p_session_id TEXT,
  p_user_id TEXT,
  p_game_type TEXT,
  p_target_data TEXT
)
RETURNS TEXT AS $$
  SELECT start_minigame_session_authoritative_atomic(
    p_session_id,
    p_user_id,
    p_game_type,
    p_target_data,
    240,
    0,
    '{}',
    NULL,
    NULL
  );
$$ LANGUAGE sql;

-- 미니게임 완료: 세션 잠금, 검증, 결과 확정, 포인트/원장 반영을 한 트랜잭션으로 수행한다.
-- 호출자는 서버가 인증한 user_id를 함께 전달해야 하며 함수 실행 권한은 아래에서 service_role로 제한한다.
CREATE OR REPLACE FUNCTION complete_minigame_session_authoritative_atomic(
  p_session_id TEXT,
  p_user_id TEXT,
  p_earned_points INTEGER,
  p_result_data TEXT DEFAULT NULL
)
RETURNS TABLE (
  ok BOOLEAN,
  reason TEXT,
  settled_now BOOLEAN,
  new_points BIGINT,
  earned_points INTEGER,
  result_data TEXT
) AS $$
DECLARE
  session_row minigame_sessions%ROWTYPE;
  balance_after BIGINT;
  target_json JSONB;
  reward_json JSONB;
  success_reward_text TEXT;
  bonus_reward_text TEXT;
  success_reward_points INTEGER;
  bonus_reward_points INTEGER;
BEGIN
  IF p_earned_points IS NULL THEN
    RETURN QUERY SELECT FALSE, 'INVALID_REWARD'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
    RETURN;
  END IF;

  SELECT source.* INTO session_row
    FROM minigame_sessions AS source
   WHERE source.id = p_session_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, 'SESSION_NOT_FOUND'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
    RETURN;
  END IF;
  IF session_row.user_id <> p_user_id THEN
    RETURN QUERY SELECT FALSE, 'SESSION_OWNER_MISMATCH'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
    RETURN;
  END IF;

  IF p_earned_points <> 0 THEN
    BEGIN
      target_json := COALESCE(NULLIF(session_row.target_data, '')::JSONB, '{}'::JSONB);
    EXCEPTION WHEN OTHERS THEN
      RETURN QUERY SELECT FALSE, 'INVALID_REWARD_POLICY'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
      RETURN;
    END;
    IF jsonb_typeof(target_json) <> 'object' THEN
      RETURN QUERY SELECT FALSE, 'INVALID_REWARD_POLICY'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
      RETURN;
    END IF;

    reward_json := target_json -> 'reward_config';
    IF reward_json IS NULL THEN
      -- 배포 전 발급된 검증 버전 1 세션은 기존 1000/200 정책으로 정산한다.
      success_reward_points := 1000;
      bonus_reward_points := 200;
    ELSE
      IF jsonb_typeof(reward_json) <> 'object' THEN
        RETURN QUERY SELECT FALSE, 'INVALID_REWARD_POLICY'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
        RETURN;
      END IF;
      success_reward_text := reward_json ->> 'success_points';
      bonus_reward_text := reward_json ->> 'bonus_points';
      IF success_reward_text !~ '^[0-9]+$' OR bonus_reward_text !~ '^[0-9]+$' THEN
        RETURN QUERY SELECT FALSE, 'INVALID_REWARD_POLICY'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
        RETURN;
      END IF;
      BEGIN
        success_reward_points := success_reward_text::INTEGER;
        bonus_reward_points := bonus_reward_text::INTEGER;
      EXCEPTION WHEN OTHERS THEN
        RETURN QUERY SELECT FALSE, 'INVALID_REWARD_POLICY'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
        RETURN;
      END;
      IF success_reward_points < 0
        OR bonus_reward_points < 0
        OR success_reward_points > 10000000
        OR bonus_reward_points > 10000000
        OR success_reward_points + bonus_reward_points > 10000000 THEN
        RETURN QUERY SELECT FALSE, 'INVALID_REWARD_POLICY'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
        RETURN;
      END IF;
    END IF;

    IF p_earned_points NOT IN (success_reward_points, success_reward_points + bonus_reward_points) THEN
      RETURN QUERY SELECT FALSE, 'INVALID_REWARD'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
      RETURN;
    END IF;
  END IF;

  IF session_row.status = 'COMPLETED' THEN
    SELECT account.point INTO balance_after
      FROM users AS account
     WHERE account.id = session_row.user_id;
    IF NOT FOUND THEN
      RETURN QUERY SELECT FALSE, 'USER_NOT_FOUND'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      TRUE,
      'OK'::TEXT,
      FALSE,
      balance_after,
      COALESCE(session_row.earned_points, 0),
      session_row.result_data;
    RETURN;
  END IF;

  IF session_row.status <> 'STARTED' THEN
    RETURN QUERY SELECT FALSE, 'SESSION_NOT_STARTED'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
    RETURN;
  END IF;
  IF p_earned_points <> 0 AND COALESCE(session_row.validation_version, 0) <> 1 THEN
    RETURN QUERY SELECT FALSE, 'INVALID_VALIDATION_VERSION'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
    RETURN;
  END IF;
  IF p_earned_points <> 0 AND COALESCE(session_row.ticket_spent_type, 'NONE') NOT IN ('BASE', 'BONUS') THEN
    RETURN QUERY SELECT FALSE, 'TICKET_NOT_SPENT'::TEXT, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::TEXT;
    RETURN;
  END IF;

  IF p_earned_points <> 0 THEN
    UPDATE users AS account
       SET point = account.point + p_earned_points
     WHERE account.id = session_row.user_id
     RETURNING account.point INTO balance_after;
  ELSE
    SELECT account.point INTO balance_after
      FROM users AS account
     WHERE account.id = session_row.user_id
     FOR UPDATE;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MINIGAME_SESSION_USER_NOT_FOUND: %', session_row.user_id;
  END IF;

  UPDATE minigame_sessions AS target
     SET status = 'COMPLETED',
         earned_points = p_earned_points,
         completed_at = NOW(),
         result_data = p_result_data
   WHERE target.id = session_row.id
     AND target.status = 'STARTED';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MINIGAME_SESSION_SETTLEMENT_CONFLICT: %', session_row.id;
  END IF;

  IF p_earned_points <> 0 THEN
    INSERT INTO point_ledger_entries
      (user_id, amount, balance_after, source_type, source_id, reason, description, metadata)
    VALUES (
      session_row.user_id,
      p_earned_points,
      balance_after,
      'minigame',
      session_row.id,
      'minigame_reward',
      session_row.game_type || ' 미니게임 보상',
      jsonb_build_object('session_id', session_row.id, 'game_type', session_row.game_type)
    );
  END IF;

  RETURN QUERY SELECT TRUE, 'OK'::TEXT, TRUE, balance_after, p_earned_points, p_result_data;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER;

-- 무료 뽑기: 마지막 무료뽑기가 세그먼트 시작 이전일 때만 갱신 (p_segment_start가 NULL이면 무제한 무료뽑기)
CREATE OR REPLACE FUNCTION claim_free_draw(p_id TEXT, p_now TIMESTAMPTZ, p_segment_start TIMESTAMPTZ)
RETURNS BOOLEAN AS $$
DECLARE
  updated INTEGER;
BEGIN
  UPDATE users SET last_free_draw = p_now
   WHERE id = p_id
     AND (p_segment_start IS NULL
          OR last_free_draw IS NULL
          OR last_free_draw < p_segment_start);
  GET DIAGNOSTICS updated = ROW_COUNT;
  RETURN updated > 0;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sync_free_draw_tickets(p_id TEXT, p_segment_start TIMESTAMPTZ, p_max_stack INTEGER, p_interval_hours DOUBLE PRECISION)
RETURNS users AS $$
DECLARE
  u users%ROWTYPE;
  max_stack INTEGER;
  grant_count INTEGER := 0;
  interval_seconds DOUBLE PRECISION;
BEGIN
  max_stack := GREATEST(COALESCE(p_max_stack, 1), 1);
  interval_seconds := GREATEST(COALESCE(p_interval_hours, 1), 0.0001) * 3600;
  SELECT * INTO u FROM users WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF p_segment_start IS NOT NULL AND (u.last_free_draw IS NULL OR u.last_free_draw < p_segment_start) THEN
    grant_count := CASE
      WHEN u.last_free_draw IS NULL THEN 1
      ELSE GREATEST(1, FLOOR(EXTRACT(EPOCH FROM (p_segment_start - u.last_free_draw)) / interval_seconds)::INTEGER)
    END;
    UPDATE users
       SET free_draw_tickets = LEAST(max_stack, COALESCE(free_draw_tickets, 0) + grant_count),
           last_free_draw = p_segment_start
     WHERE id = p_id
     RETURNING * INTO u;
  END IF;

  RETURN u;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION add_bonus_free_draw_tickets(p_user_id TEXT, p_amount INTEGER)
RETURNS VOID AS $$
BEGIN
  UPDATE users
     SET bonus_free_draw_tickets = COALESCE(bonus_free_draw_tickets, 0) + GREATEST(COALESCE(p_amount, 0), 0)
   WHERE id = p_user_id;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION claim_tutorial_gacha_ticket(p_user_id TEXT, p_reward_key TEXT)
RETURNS TABLE (
  granted BOOLEAN,
  bonus_free_draw_tickets INTEGER
) AS $$
DECLARE
  inserted INTEGER := 0;
  next_bonus INTEGER := 0;
BEGIN
  INSERT INTO tutorial_rewards (user_id, reward_key, reward_type, reward_amount, created_at)
  VALUES (p_user_id, p_reward_key, 'free_draw_ticket', 1, NOW())
  ON CONFLICT (user_id, reward_key) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;

  IF inserted > 0 THEN
    UPDATE users
       SET bonus_free_draw_tickets = COALESCE(users.bonus_free_draw_tickets, 0) + 1
     WHERE id = p_user_id
     RETURNING users.bonus_free_draw_tickets INTO next_bonus;
  ELSE
    SELECT COALESCE(users.bonus_free_draw_tickets, 0)
      INTO next_bonus
      FROM users
     WHERE id = p_user_id;
  END IF;

  RETURN QUERY SELECT inserted > 0, COALESCE(next_bonus, 0);
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION delete_user_account(p_user_id TEXT)
RETURNS VOID AS $$
BEGIN
  UPDATE users u
     SET point = u.point + refunds.amount
    FROM (
      SELECT bidder_id AS user_id, SUM(amount) AS amount
        FROM (
          SELECT mb.listing_id, mb.bidder_id, mb.amount
            FROM market_listings ml
            JOIN market_bids mb ON mb.listing_id = ml.id
            JOIN (
              SELECT listing_id, bidder_id, MAX(id) AS id
                FROM market_bids
               GROUP BY listing_id, bidder_id
            ) latest ON latest.id = mb.id
           WHERE ml.seller_id = p_user_id
             AND ml.status = 'PENDING'
          UNION ALL
          SELECT ml.id AS listing_id, ml.current_bidder_id AS bidder_id, ml.bid_reserved AS amount
            FROM market_listings ml
           WHERE ml.seller_id = p_user_id
             AND ml.status = 'PENDING'
             AND ml.current_bidder_id IS NOT NULL
             AND COALESCE(ml.bid_reserved, 0) > 0
             AND NOT EXISTS (SELECT 1 FROM market_bids mb WHERE mb.listing_id = ml.id)
        ) pending_refunds
       GROUP BY bidder_id
    ) refunds
   WHERE u.id = refunds.user_id;

  UPDATE market_listings SET buyer_id = NULL WHERE buyer_id = p_user_id;
  DELETE FROM market_listings WHERE seller_id = p_user_id;
  DELETE FROM trades WHERE sender_id = p_user_id OR receiver_id = p_user_id;
  DELETE FROM user_blocks WHERE blocker_id = p_user_id OR blocked_id = p_user_id;
  DELETE FROM notifications WHERE user_id = p_user_id;
  DELETE FROM push_subscriptions WHERE user_id = p_user_id;
  DELETE FROM coupon_logs WHERE user_id = p_user_id;
  DELETE FROM card_reports WHERE reporter_id = p_user_id;
  DELETE FROM user_titles WHERE user_id = p_user_id;
  DELETE FROM user_cosmetics WHERE user_id = p_user_id;
  DELETE FROM shop_purchases WHERE user_id = p_user_id;
  DELETE FROM user_minigame_tickets WHERE user_id = p_user_id;
  DELETE FROM minigame_sessions WHERE user_id = p_user_id;
  DELETE FROM user_cards WHERE user_id = p_user_id;
  UPDATE streamers SET registered_by = NULL WHERE registered_by = p_user_id;
  DELETE FROM users WHERE id = p_user_id;
END;
$$ LANGUAGE plpgsql;

-- 스트리머 방송 횟수 원자적 증가
CREATE OR REPLACE FUNCTION increment_streamer_broadcast(p_channel_id TEXT)
RETURNS VOID AS $$
  UPDATE streamers SET broadcast_count = broadcast_count + 1, updated_at = NOW()
   WHERE channel_id = p_channel_id;
$$ LANGUAGE sql;

-- 스트리머 채팅 카운트 원자적 증가
CREATE OR REPLACE FUNCTION increment_streamer_chat(p_channel_id TEXT, p_count INTEGER)
RETURNS VOID AS $$
  UPDATE streamers SET chat_count = chat_count + p_count, updated_at = NOW()
   WHERE channel_id = p_channel_id;
$$ LANGUAGE sql;

-- 스트리머 채팅 카운트 배치 증가
-- p_counts: [{ "channel_id": "...", "count": 123 }, ...]
CREATE OR REPLACE FUNCTION bulk_increment_streamer_chat(p_counts JSONB)
RETURNS VOID AS $$
DECLARE
  c JSONB;
BEGIN
  FOR c IN SELECT * FROM jsonb_array_elements(p_counts)
  LOOP
    UPDATE streamers
       SET chat_count = chat_count + GREATEST(COALESCE((c->>'count')::INTEGER, 0), 0),
           updated_at = NOW()
     WHERE channel_id = c->>'channel_id';
  END LOOP;
END;
$$ LANGUAGE plpgsql;

-- 스트리머 채팅 카운트 원자적 차감 (0 하한)
CREATE OR REPLACE FUNCTION decrement_streamer_chat(p_channel_id TEXT, p_amount INTEGER)
RETURNS VOID AS $$
  UPDATE streamers SET chat_count = GREATEST(chat_count - p_amount, 0), updated_at = NOW()
   WHERE channel_id = p_channel_id;
$$ LANGUAGE sql;

-- 스트리머 누적 방송 시간(분) 원자적 증가
CREATE OR REPLACE FUNCTION increment_streamer_minutes(p_channel_id TEXT, p_minutes INTEGER)
RETURNS VOID AS $$
  UPDATE streamers SET broadcast_minutes = broadcast_minutes + p_minutes, updated_at = NOW()
   WHERE channel_id = p_channel_id;
$$ LANGUAGE sql;

-- 스케줄러 1주기 계산 결과를 단일 호출로 일괄 반영 (네트워크 왕복 최소화)
-- p_updates: StreamerScheduleResult[] 형태의 JSONB 배열
--   { channel_id, prev_value, base_value, activity_score, broadcast_multiplier,
--     add_minutes, add_broadcast_count, consumed_chats, polled, is_active, follower_count,
--     name, logo_url, last_broadcast_at }
-- chat_count는 GREATEST(chat_count - consumed_chats, 0)로 상대 차감하여 집계 도중 유입분 보존.
-- 라이브 상태와 치지직 채널 프로필은 polled=true(이번 주기 HTTP 폴링)인 경우에만 갱신.
CREATE OR REPLACE FUNCTION bulk_apply_streamer_schedule(p_updates JSONB)
RETURNS VOID AS $$
  WITH updates AS (
    SELECT *
      FROM jsonb_to_recordset(p_updates) AS u(
        channel_id TEXT,
        prev_value INTEGER,
        base_value INTEGER,
        activity_score INTEGER,
        broadcast_multiplier REAL,
        add_minutes INTEGER,
        add_broadcast_count INTEGER,
        consumed_chats INTEGER,
        polled BOOLEAN,
        is_active BOOLEAN,
        follower_count INTEGER,
        name TEXT,
        logo_url TEXT,
        last_broadcast_at TEXT
      )
  )
  UPDATE streamers s
     SET prev_value           = u.prev_value,
         base_value           = u.base_value,
         activity_score       = u.activity_score,
         broadcast_multiplier = u.broadcast_multiplier,
         broadcast_minutes    = s.broadcast_minutes + COALESCE(u.add_minutes, 0),
         broadcast_count      = s.broadcast_count + COALESCE(u.add_broadcast_count, 0),
         chat_count           = GREATEST(s.chat_count - COALESCE(u.consumed_chats, 0), 0),
         is_active            = CASE WHEN COALESCE(u.polled, FALSE) THEN COALESCE(u.is_active, FALSE) ELSE s.is_active END,
         follower_count       = CASE WHEN COALESCE(u.polled, FALSE) THEN COALESCE(u.follower_count, s.follower_count) ELSE s.follower_count END,
         name                 = CASE
                                  WHEN COALESCE(u.polled, FALSE)
                                  THEN COALESCE(NULLIF(BTRIM(u.name), ''), s.name)
                                  ELSE s.name
                                END,
         logo_url             = CASE WHEN COALESCE(u.polled, FALSE) THEN u.logo_url ELSE s.logo_url END,
         last_broadcast_at    = CASE
                                  WHEN COALESCE(u.polled, FALSE)
                                  THEN COALESCE(NULLIF(u.last_broadcast_at, '')::TIMESTAMPTZ, s.last_broadcast_at)
                                  ELSE s.last_broadcast_at
                                END,
         updated_at           = NOW()
    FROM updates u
   WHERE s.channel_id = u.channel_id;
$$ LANGUAGE sql;

-- 1:1 교환 2단계 원자적 체결(제안자 최종 승인): 카드/포인트/코스메틱을 단일 트랜잭션으로 정산
-- 반환: 'OK' | 'NOT_FOUND' | 'NOT_CONFIRMED' | 'FORBIDDEN' | 'CARD_SHORTAGE' | 'CARD_MOVE_INCOMPLETE'
--       | 'SENDER_POINT_SHORT' | 'RECEIVER_POINT_SHORT' | 'USER_NOT_FOUND' | 'FAILED:<msg>'
CREATE OR REPLACE FUNCTION finalize_trade(p_trade_id INTEGER, p_actor TEXT)
RETURNS TEXT AS $$
DECLARE
  t                     trades%ROWTYPE;
  item                  JSONB;
  cid                   TEXT;
  cnt                   INTEGER;
  star_val              INTEGER;
  picked_ids            INTEGER[];
  picked_count          INTEGER;
  sender_out            INTEGER;
  receiver_out          INTEGER;
  s_point               BIGINT;
  r_point               BIGINT;
  sender_balance_after  BIGINT;
  receiver_balance_after BIGINT;
  sender_delta          BIGINT;
  receiver_delta        BIGINT;
  sender_with_cosmetics BOOLEAN;
  receiver_with_cosmetics BOOLEAN;
  moved_count           INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('finalize_trade:' || p_trade_id::TEXT));

  SELECT * INTO t FROM trades WHERE id = p_trade_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF t.status <> 'CONFIRMED' THEN RETURN 'NOT_CONFIRMED'; END IF;
  IF t.sender_id <> p_actor THEN RETURN 'FORBIDDEN'; END IF;

  sender_out := GREATEST(COALESCE((t.sender_offer->>'point')::INTEGER, 0), 0);
  receiver_out := GREATEST(COALESCE((t.receiver_offer->>'point')::INTEGER, 0), 0);
  sender_with_cosmetics := COALESCE((t.sender_offer->>'with_cosmetics')::BOOLEAN, FALSE);
  receiver_with_cosmetics := COALESCE((t.receiver_offer->>'with_cosmetics')::BOOLEAN, FALSE);

  -- 포인트 잔액 검증
  SELECT point INTO s_point FROM users WHERE id = t.sender_id FOR UPDATE;
  SELECT point INTO r_point FROM users WHERE id = t.receiver_id FOR UPDATE;
  IF s_point IS NULL OR r_point IS NULL THEN RETURN 'USER_NOT_FOUND'; END IF;
  IF s_point < sender_out THEN RETURN 'SENDER_POINT_SHORT'; END IF;
  IF r_point < receiver_out THEN RETURN 'RECEIVER_POINT_SHORT'; END IF;

  -- 보낸 사람 카드 → 받는 사람. 마켓에 등록된 카드는 제외하고, 포함 미선택 시 코스메틱을 원소유자에게 반환한다.
  FOR item IN SELECT * FROM jsonb_array_elements(COALESCE(t.sender_offer->'cards', '[]'::jsonb)) LOOP
    cid := item->>'channel_id';
    cnt := (item->>'count')::INTEGER;
    star_val := COALESCE((item->>'star')::INTEGER, 0);
    IF cnt IS NULL OR cnt <= 0 THEN CONTINUE; END IF;

    SELECT ARRAY_AGG(id), COUNT(*)::INTEGER
      INTO picked_ids, picked_count
      FROM (
        SELECT uc.id
          FROM user_cards uc
         WHERE uc.user_id = t.sender_id
           AND uc.channel_id = cid
           AND COALESCE(uc.star, 0) = star_val
           AND COALESCE(uc.is_locked, FALSE) = FALSE
           AND NOT EXISTS (
             SELECT 1 FROM market_listings ml
              WHERE ml.user_card_id = uc.id
                AND ml.status = 'PENDING'
           )
         ORDER BY CASE WHEN uc.favorite_order IS NULL THEN 1 ELSE 0 END,
                  uc.favorite_order ASC,
                  uc.id DESC
         LIMIT cnt
         FOR UPDATE
      ) picked;

    IF COALESCE(picked_count, 0) < cnt THEN RAISE EXCEPTION 'CARD_SHORTAGE'; END IF;

    IF NOT sender_with_cosmetics THEN
      INSERT INTO user_cosmetics (user_id, item_id, quantity)
      SELECT t.sender_id, border_item_id, COUNT(*)::INTEGER
        FROM user_cards
       WHERE id = ANY(picked_ids)
         AND border_item_id IS NOT NULL
       GROUP BY border_item_id
      ON CONFLICT (user_id, item_id)
      DO UPDATE SET quantity = user_cosmetics.quantity + EXCLUDED.quantity;

      INSERT INTO user_cosmetics (user_id, item_id, quantity)
      SELECT t.sender_id, name_effect_item_id, COUNT(*)::INTEGER
        FROM user_cards
       WHERE id = ANY(picked_ids)
         AND name_effect_item_id IS NOT NULL
       GROUP BY name_effect_item_id
      ON CONFLICT (user_id, item_id)
      DO UPDATE SET quantity = user_cosmetics.quantity + EXCLUDED.quantity;

      UPDATE user_cards
         SET border_item_id = NULL,
             name_effect_item_id = NULL
       WHERE id = ANY(picked_ids);
    END IF;

    INSERT INTO asset_event_logs
      (user_id, counterparty_user_id, from_user_id, to_user_id, asset_type, action, quantity,
       source_type, source_id, reason, description, card_id, channel_id, serial_number, star, metadata)
    SELECT
      t.sender_id,
      t.receiver_id,
      t.sender_id,
      t.receiver_id,
      'card',
      'move',
      1,
      'trade',
      p_trade_id::TEXT,
      'trade_card_move',
      '1:1 교환 #' || p_trade_id::TEXT || ' 카드 이동',
      uc.id,
      uc.channel_id,
      uc.serial_number,
      COALESCE(uc.star, 0),
      jsonb_build_object('trade_id', p_trade_id, 'with_cosmetics', sender_with_cosmetics, 'requested_star', star_val)
      FROM user_cards uc
     WHERE uc.id = ANY(picked_ids);

    UPDATE user_cards
       SET user_id = t.receiver_id
     WHERE id = ANY(picked_ids);
    GET DIAGNOSTICS moved_count = ROW_COUNT;
    IF moved_count <> picked_count THEN RAISE EXCEPTION 'CARD_MOVE_INCOMPLETE'; END IF;
  END LOOP;

  -- 받는 사람 카드 → 보낸 사람. 마켓에 등록된 카드는 제외하고, 포함 미선택 시 코스메틱을 원소유자에게 반환한다.
  FOR item IN SELECT * FROM jsonb_array_elements(COALESCE(t.receiver_offer->'cards', '[]'::jsonb)) LOOP
    cid := item->>'channel_id';
    cnt := (item->>'count')::INTEGER;
    star_val := COALESCE((item->>'star')::INTEGER, 0);
    IF cnt IS NULL OR cnt <= 0 THEN CONTINUE; END IF;

    SELECT ARRAY_AGG(id), COUNT(*)::INTEGER
      INTO picked_ids, picked_count
      FROM (
        SELECT uc.id
          FROM user_cards uc
         WHERE uc.user_id = t.receiver_id
           AND uc.channel_id = cid
           AND COALESCE(uc.star, 0) = star_val
           AND COALESCE(uc.is_locked, FALSE) = FALSE
           AND NOT EXISTS (
             SELECT 1 FROM market_listings ml
              WHERE ml.user_card_id = uc.id
                AND ml.status = 'PENDING'
           )
         ORDER BY CASE WHEN uc.favorite_order IS NULL THEN 1 ELSE 0 END,
                  uc.favorite_order ASC,
                  uc.id DESC
         LIMIT cnt
         FOR UPDATE
      ) picked;

    IF COALESCE(picked_count, 0) < cnt THEN RAISE EXCEPTION 'CARD_SHORTAGE'; END IF;

    IF NOT receiver_with_cosmetics THEN
      INSERT INTO user_cosmetics (user_id, item_id, quantity)
      SELECT t.receiver_id, border_item_id, COUNT(*)::INTEGER
        FROM user_cards
       WHERE id = ANY(picked_ids)
         AND border_item_id IS NOT NULL
       GROUP BY border_item_id
      ON CONFLICT (user_id, item_id)
      DO UPDATE SET quantity = user_cosmetics.quantity + EXCLUDED.quantity;

      INSERT INTO user_cosmetics (user_id, item_id, quantity)
      SELECT t.receiver_id, name_effect_item_id, COUNT(*)::INTEGER
        FROM user_cards
       WHERE id = ANY(picked_ids)
         AND name_effect_item_id IS NOT NULL
       GROUP BY name_effect_item_id
      ON CONFLICT (user_id, item_id)
      DO UPDATE SET quantity = user_cosmetics.quantity + EXCLUDED.quantity;

      UPDATE user_cards
         SET border_item_id = NULL,
             name_effect_item_id = NULL
       WHERE id = ANY(picked_ids);
    END IF;

    INSERT INTO asset_event_logs
      (user_id, counterparty_user_id, from_user_id, to_user_id, asset_type, action, quantity,
       source_type, source_id, reason, description, card_id, channel_id, serial_number, star, metadata)
    SELECT
      t.receiver_id,
      t.sender_id,
      t.receiver_id,
      t.sender_id,
      'card',
      'move',
      1,
      'trade',
      p_trade_id::TEXT,
      'trade_card_move',
      '1:1 교환 #' || p_trade_id::TEXT || ' 카드 이동',
      uc.id,
      uc.channel_id,
      uc.serial_number,
      COALESCE(uc.star, 0),
      jsonb_build_object('trade_id', p_trade_id, 'with_cosmetics', receiver_with_cosmetics, 'requested_star', star_val)
      FROM user_cards uc
     WHERE uc.id = ANY(picked_ids);

    UPDATE user_cards
       SET user_id = t.sender_id
     WHERE id = ANY(picked_ids);
    GET DIAGNOSTICS moved_count = ROW_COUNT;
    IF moved_count <> picked_count THEN RAISE EXCEPTION 'CARD_MOVE_INCOMPLETE'; END IF;
  END LOOP;

  -- 포인트 정산 (양방향)
  UPDATE users
     SET point = point - sender_out + receiver_out
   WHERE id = t.sender_id
   RETURNING point INTO sender_balance_after;

  UPDATE users
     SET point = point - receiver_out + sender_out
   WHERE id = t.receiver_id
   RETURNING point INTO receiver_balance_after;

  sender_delta := receiver_out - sender_out;
  receiver_delta := sender_out - receiver_out;

  IF sender_delta <> 0 THEN
    INSERT INTO point_ledger_entries
      (user_id, counterparty_user_id, amount, balance_after, source_type, source_id, reason, description, metadata)
    VALUES (
      t.sender_id,
      t.receiver_id,
      sender_delta,
      sender_balance_after,
      'trade',
      p_trade_id::TEXT,
      'trade_finalize',
      '1:1 교환 체결 #' || p_trade_id::TEXT,
      jsonb_build_object('trade_id', p_trade_id, 'sender_out', sender_out, 'receiver_out', receiver_out)
    );
  END IF;

  IF receiver_delta <> 0 THEN
    INSERT INTO point_ledger_entries
      (user_id, counterparty_user_id, amount, balance_after, source_type, source_id, reason, description, metadata)
    VALUES (
      t.receiver_id,
      t.sender_id,
      receiver_delta,
      receiver_balance_after,
      'trade',
      p_trade_id::TEXT,
      'trade_finalize',
      '1:1 교환 체결 #' || p_trade_id::TEXT,
      jsonb_build_object('trade_id', p_trade_id, 'sender_out', sender_out, 'receiver_out', receiver_out)
    );
  END IF;

  UPDATE trades SET status = 'ACCEPTED', completed_at = NOW() WHERE id = p_trade_id;
  RETURN 'OK';
EXCEPTION
  WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM = 'CARD_SHORTAGE' THEN RETURN 'CARD_SHORTAGE'; END IF;
    IF SQLERRM = 'CARD_MOVE_INCOMPLETE' THEN RETURN 'CARD_MOVE_INCOMPLETE'; END IF;
    RETURN 'FAILED:' || SQLERRM;
  WHEN OTHERS THEN
    RETURN 'FAILED:' || SQLERRM;
END;
$$ LANGUAGE plpgsql;

-- 카드 판매: 삭제 대상 카드의 별 배율을 반영해 포인트 지급까지 단일 트랜잭션으로 처리
CREATE OR REPLACE FUNCTION sell_cards_atomic(p_user_id TEXT, p_actions JSONB)
RETURNS INTEGER AS $$
DECLARE
  a JSONB;
  cid TEXT;
  card_star INTEGER;
  cnt INTEGER;
  base_value INTEGER;
  picked_ids INTEGER[];
  picked_count INTEGER;
  gained INTEGER;
  total INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('sell_cards:' || p_user_id));

  FOR a IN SELECT * FROM jsonb_array_elements(p_actions)
  LOOP
    cid := a->>'channel_id';
    card_star := COALESCE((a->>'star')::INTEGER, 0);
    cnt := (a->>'count')::INTEGER;
    base_value := (a->>'base_value')::INTEGER;
    IF cid IS NULL OR cnt IS NULL OR cnt <= 0 THEN CONTINUE; END IF;

    SELECT
      ARRAY_AGG(id),
      COUNT(*),
      COALESCE(SUM(ROUND(base_value * (1 + COALESCE(star, 0) * 0.8))::INTEGER), 0)
    INTO picked_ids, picked_count, gained
    FROM (
      SELECT id, star
        FROM user_cards
       WHERE user_id = p_user_id
         AND channel_id = cid
         AND COALESCE(star, 0) = card_star
         AND COALESCE(is_locked, FALSE) = FALSE
         AND border_item_id IS NULL
         AND name_effect_item_id IS NULL
         AND NOT EXISTS (
           SELECT 1
             FROM market_listings ml
            WHERE ml.user_card_id = user_cards.id
              AND ml.status = 'PENDING'
         )
       ORDER BY id ASC
       LIMIT cnt
       FOR UPDATE
    ) picked;

    IF picked_count < cnt THEN
      RAISE EXCEPTION 'CARD_SHORTAGE';
    END IF;

    DELETE FROM user_cards WHERE id = ANY(picked_ids);
    total := total + gained;
  END LOOP;

  IF total > 0 THEN
    UPDATE users SET point = point + total WHERE id = p_user_id;
  END IF;

  RETURN total;
END;
$$ LANGUAGE plpgsql;

-- 카드 합성: 대상 카드 별 상승과 0성 재료 소모를 단일 트랜잭션으로 처리
CREATE OR REPLACE FUNCTION fuse_card_atomic(p_user_id TEXT, p_channel_id TEXT, p_star INTEGER)
RETURNS TEXT AS $$
DECLARE
  target_id INTEGER;
  fodder_id INTEGER;
BEGIN
  IF p_star >= 5 THEN RETURN 'MAX_STAR'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('fuse_card:' || p_user_id || ':' || p_channel_id));

  SELECT id INTO target_id
    FROM user_cards
   WHERE user_id = p_user_id AND channel_id = p_channel_id AND COALESCE(star, 0) = p_star
     AND NOT EXISTS (
       SELECT 1 FROM market_listings ml
        WHERE ml.user_card_id = user_cards.id AND ml.status = 'PENDING'
     )
   ORDER BY id ASC
   LIMIT 1
   FOR UPDATE;
  IF target_id IS NULL THEN RETURN 'NO_TARGET'; END IF;

  SELECT id INTO fodder_id
    FROM user_cards
   WHERE user_id = p_user_id AND channel_id = p_channel_id AND COALESCE(star, 0) = 0 AND id <> target_id
     AND NOT EXISTS (
       SELECT 1 FROM market_listings ml
        WHERE ml.user_card_id = user_cards.id AND ml.status = 'PENDING'
     )
   ORDER BY id ASC
   LIMIT 1
   FOR UPDATE;
  IF fodder_id IS NULL THEN RETURN 'NO_FODDER'; END IF;

  UPDATE user_cards SET star = p_star + 1 WHERE id = target_id;
  DELETE FROM user_cards WHERE id = fodder_id;
  RETURN 'OK';
END;
$$ LANGUAGE plpgsql;

-- 카드 합성 v2: 여러 별 등급 재료를 한 번에 소모해 대상 카드 별을 상승
CREATE OR REPLACE FUNCTION fuse_card_atomic_v2(p_user_id TEXT, p_channel_id TEXT, p_star INTEGER, p_materials JSONB)
RETURNS TEXT AS $$
DECLARE
  target_id INTEGER;
  material JSONB;
  material_star INTEGER;
  material_count INTEGER;
  gain INTEGER := 0;
  result_star INTEGER;
  material_ids INTEGER[] := ARRAY[]::INTEGER[];
  picked_ids INTEGER[];
BEGIN
  IF p_star < 0 OR p_star >= 5 THEN RETURN 'MAX_STAR'; END IF;
  IF p_materials IS NULL OR jsonb_typeof(p_materials) <> 'array' THEN RETURN 'INVALID_MATERIALS'; END IF;

  FOR material IN SELECT value FROM jsonb_array_elements(p_materials)
  LOOP
    material_star := COALESCE((material->>'star')::INTEGER, -1);
    material_count := COALESCE((material->>'count')::INTEGER, 0);
    IF material_star < 0 OR material_star > 4 OR material_count <= 0 THEN
      RETURN 'INVALID_MATERIALS';
    END IF;
    gain := gain + ((material_star + 1) * material_count);
  END LOOP;

  IF gain <= 0 THEN RETURN 'NO_FODDER'; END IF;
  result_star := p_star + gain;
  IF result_star > 5 THEN RETURN 'EXCEEDS_MAX_STAR'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('fuse_card:' || p_user_id || ':' || p_channel_id));

  SELECT id INTO target_id
    FROM user_cards
   WHERE user_id = p_user_id AND channel_id = p_channel_id AND COALESCE(star, 0) = p_star
     AND NOT EXISTS (
       SELECT 1 FROM market_listings ml
        WHERE ml.user_card_id = user_cards.id AND ml.status = 'PENDING'
     )
   ORDER BY id ASC
   LIMIT 1
   FOR UPDATE;
  IF target_id IS NULL THEN RETURN 'NO_TARGET'; END IF;

  FOR material IN SELECT value FROM jsonb_array_elements(p_materials)
  LOOP
    material_star := (material->>'star')::INTEGER;
    material_count := (material->>'count')::INTEGER;

    SELECT COALESCE(array_agg(id), ARRAY[]::INTEGER[]) INTO picked_ids
      FROM (
        SELECT id
          FROM user_cards
         WHERE user_id = p_user_id AND channel_id = p_channel_id AND COALESCE(star, 0) = material_star
           AND id <> target_id
           AND NOT (id = ANY(material_ids))
           AND NOT EXISTS (
             SELECT 1 FROM market_listings ml
              WHERE ml.user_card_id = user_cards.id AND ml.status = 'PENDING'
           )
         ORDER BY id ASC
         LIMIT material_count
         FOR UPDATE
      ) picked;

    IF COALESCE(array_length(picked_ids, 1), 0) < material_count THEN
      RETURN 'NO_FODDER';
    END IF;
    material_ids := material_ids || picked_ids;
  END LOOP;

  IF COALESCE(array_length(material_ids, 1), 0) = 0 THEN RETURN 'NO_FODDER'; END IF;

  UPDATE user_cards SET star = result_star WHERE id = target_id;
  DELETE FROM user_cards WHERE id = ANY(material_ids);
  RETURN 'OK';
END;
$$ LANGUAGE plpgsql;

-- 상점 구매: 포인트 차감, 보유 수량 증가, 구매 제한 카운트를 단일 트랜잭션으로 처리
CREATE OR REPLACE FUNCTION buy_shop_item_atomic(p_user_id TEXT, p_item_id INTEGER)
RETURNS TEXT AS $$
DECLARE
  item shop_items%ROWTYPE;
  bought INTEGER;
  updated INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('buy_shop_item:' || p_user_id || ':' || p_item_id::TEXT));

  SELECT * INTO item FROM shop_items WHERE id = p_item_id AND active = TRUE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;

  IF item.purchase_limit > 0 THEN
    SELECT COALESCE(count, 0) INTO bought FROM shop_purchases WHERE user_id = p_user_id AND item_id = p_item_id;
    IF COALESCE(bought, 0) >= item.purchase_limit THEN RETURN 'LIMIT_REACHED'; END IF;
  END IF;

  UPDATE users SET point = point - item.price
   WHERE id = p_user_id AND point >= item.price;
  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated = 0 THEN RETURN 'INSUFFICIENT_POINT'; END IF;

  INSERT INTO user_cosmetics (user_id, item_id, quantity)
  VALUES (p_user_id, p_item_id, 1)
  ON CONFLICT (user_id, item_id)
  DO UPDATE SET quantity = user_cosmetics.quantity + 1;

  IF item.purchase_limit > 0 THEN
    INSERT INTO shop_purchases (user_id, item_id, count)
    VALUES (p_user_id, p_item_id, 1)
    ON CONFLICT (user_id, item_id)
    DO UPDATE SET count = shop_purchases.count + 1;
  END IF;

  RETURN 'OK';
END;
$$ LANGUAGE plpgsql;

-- 코스메틱 장착: 보유 수량, 기존 장착 반환, 카드 슬롯 갱신을 단일 트랜잭션으로 처리
CREATE OR REPLACE FUNCTION equip_cosmetic_atomic(p_user_id TEXT, p_card_id INTEGER, p_item_id INTEGER)
RETURNS TEXT AS $$
DECLARE
  item shop_items%ROWTYPE;
  current_item INTEGER;
  available INTEGER;
  slot_col TEXT;
BEGIN
  SELECT * INTO item FROM shop_items WHERE id = p_item_id;
  IF NOT FOUND THEN RETURN 'ITEM_NOT_FOUND'; END IF;

  slot_col := CASE WHEN item.type = 'border' THEN 'border_item_id' ELSE 'name_effect_item_id' END;
  PERFORM pg_advisory_xact_lock(hashtext('equip_cosmetic:' || p_user_id || ':' || p_card_id::TEXT || ':' || item.type));

  IF item.type = 'border' THEN
    SELECT border_item_id INTO current_item FROM user_cards WHERE id = p_card_id AND user_id = p_user_id FOR UPDATE;
  ELSE
    SELECT name_effect_item_id INTO current_item FROM user_cards WHERE id = p_card_id AND user_id = p_user_id FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RETURN 'CARD_NOT_FOUND'; END IF;
  IF EXISTS (
    SELECT 1 FROM market_listings
     WHERE user_card_id = p_card_id AND status = 'PENDING'
  ) THEN RETURN 'CARD_IN_MARKET'; END IF;
  IF current_item = p_item_id THEN RETURN 'OK'; END IF;

  SELECT COALESCE(quantity, 0) INTO available
    FROM user_cosmetics
   WHERE user_id = p_user_id AND item_id = p_item_id
   FOR UPDATE;
  IF COALESCE(available, 0) < 1 THEN RETURN 'NOT_OWNED'; END IF;

  IF current_item IS NOT NULL THEN
    INSERT INTO user_cosmetics (user_id, item_id, quantity)
    VALUES (p_user_id, current_item, 1)
    ON CONFLICT (user_id, item_id)
    DO UPDATE SET quantity = user_cosmetics.quantity + 1;
  END IF;

  UPDATE user_cosmetics SET quantity = GREATEST(quantity - 1, 0)
   WHERE user_id = p_user_id AND item_id = p_item_id;

  IF item.type = 'border' THEN
    UPDATE user_cards SET border_item_id = p_item_id WHERE id = p_card_id AND user_id = p_user_id;
  ELSE
    UPDATE user_cards SET name_effect_item_id = p_item_id WHERE id = p_card_id AND user_id = p_user_id;
  END IF;

  RETURN 'OK';
END;
$$ LANGUAGE plpgsql;

-- 코스메틱 해제: 카드 슬롯 초기화와 보유 수량 반환을 단일 트랜잭션으로 처리
CREATE OR REPLACE FUNCTION unequip_cosmetic_atomic(p_user_id TEXT, p_card_id INTEGER, p_type TEXT)
RETURNS TEXT AS $$
DECLARE
  current_item INTEGER;
BEGIN
  IF p_type NOT IN ('border', 'name_effect') THEN RETURN 'INVALID_TYPE'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('equip_cosmetic:' || p_user_id || ':' || p_card_id::TEXT || ':' || p_type));

  IF p_type = 'border' THEN
    SELECT border_item_id INTO current_item FROM user_cards WHERE id = p_card_id AND user_id = p_user_id FOR UPDATE;
  ELSE
    SELECT name_effect_item_id INTO current_item FROM user_cards WHERE id = p_card_id AND user_id = p_user_id FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RETURN 'CARD_NOT_FOUND'; END IF;
  IF EXISTS (
    SELECT 1 FROM market_listings
     WHERE user_card_id = p_card_id AND status = 'PENDING'
  ) THEN RETURN 'CARD_IN_MARKET'; END IF;
  IF current_item IS NULL THEN RETURN 'OK'; END IF;

  INSERT INTO user_cosmetics (user_id, item_id, quantity)
  VALUES (p_user_id, current_item, 1)
  ON CONFLICT (user_id, item_id)
  DO UPDATE SET quantity = user_cosmetics.quantity + 1;

  IF p_type = 'border' THEN
    UPDATE user_cards SET border_item_id = NULL WHERE id = p_card_id AND user_id = p_user_id;
  ELSE
    UPDATE user_cards SET name_effect_item_id = NULL WHERE id = p_card_id AND user_id = p_user_id;
  END IF;

  RETURN 'OK';
END;
$$ LANGUAGE plpgsql;

-- 유저 랭킹: (포인트 + 보유 카드 시세 합산) 총자산 기준 정렬
-- RETURNS TABLE 컬럼 추가/변경은 CREATE OR REPLACE만으로 교체할 수 없어 기존 오버로드를 먼저 제거합니다.
DROP FUNCTION IF EXISTS public.get_user_rankings(INTEGER);
DROP FUNCTION IF EXISTS public.get_user_rankings(INTEGER, TEXT);

CREATE OR REPLACE FUNCTION get_user_rankings(p_limit INTEGER)
RETURNS TABLE (
  id TEXT, username TEXT, avatar_url TEXT, role TEXT, point BIGINT,
  last_free_draw TIMESTAMPTZ, banned_until TIMESTAMPTZ, status_message TEXT, created_at TIMESTAMPTZ,
  card_count BIGINT, total_asset BIGINT
) AS $$
  -- 카드 가치는 별(0~5성) 배수(1 + star*0.8)를 반영하여 합산
  SELECT u.id, u.username, u.avatar_url, u.role, u.point,
         u.last_free_draw, u.banned_until, u.status_message, u.created_at,
         COUNT(uc.id) AS card_count,
         (u.point + COALESCE(SUM(s.base_value * (1 + COALESCE(uc.star, 0) * 0.8)), 0))::BIGINT AS total_asset
    FROM users u
    LEFT JOIN user_cards uc ON uc.user_id = u.id
    LEFT JOIN streamers s ON s.channel_id = uc.channel_id
   GROUP BY u.id
   ORDER BY total_asset DESC
   LIMIT p_limit;
$$ LANGUAGE sql;

-- [추가] 검색어 대응 및 전체 랭킹 인덱스(rank)를 포함하는 오버로딩 유저 랭킹 RPC
CREATE OR REPLACE FUNCTION get_user_rankings(p_limit INTEGER, p_keyword TEXT)
RETURNS TABLE (
  id TEXT, username TEXT, avatar_url TEXT, role TEXT, point BIGINT,
  last_free_draw TIMESTAMPTZ, banned_until TIMESTAMPTZ, status_message TEXT, created_at TIMESTAMPTZ,
  card_count BIGINT, total_asset BIGINT, rank BIGINT
) AS $$
  WITH RankedUsers AS (
    SELECT u.id, u.username, u.avatar_url, u.role, u.point,
           u.last_free_draw, u.banned_until, u.status_message, u.created_at,
           COUNT(uc.id) AS card_count,
           (u.point + COALESCE(SUM(s.base_value * (1 + COALESCE(uc.star, 0) * 0.8)), 0))::BIGINT AS total_asset,
           ROW_NUMBER() OVER (
             ORDER BY (u.point + COALESCE(SUM(s.base_value * (1 + COALESCE(uc.star, 0) * 0.8)), 0)) DESC
           )::BIGINT AS rank
      FROM users u
      LEFT JOIN user_cards uc ON uc.user_id = u.id
      LEFT JOIN streamers s ON s.channel_id = uc.channel_id
     GROUP BY u.id
  )
  SELECT * FROM RankedUsers
   WHERE (p_keyword = '' OR username ILIKE '%' || p_keyword || '%')
   ORDER BY total_asset DESC
   LIMIT p_limit;
$$ LANGUAGE sql;

-- 여러 백엔드 인스턴스에서 동일 스케줄러가 중복 실행되지 않도록 system_configs를 lease 저장소로 사용
CREATE OR REPLACE FUNCTION try_acquire_scheduler_lock(p_key TEXT, p_token TEXT, p_expires_at TIMESTAMPTZ)
RETURNS BOOLEAN AS $$
DECLARE
  current_value JSONB;
  current_token TEXT;
  current_expires TIMESTAMPTZ;
BEGIN
  INSERT INTO system_configs (key, value)
  VALUES (p_key, jsonb_build_object('token', p_token, 'expiresAt', p_expires_at)::TEXT)
  ON CONFLICT (key) DO NOTHING;

  SELECT CASE
           WHEN NULLIF(value, '') IS NULL THEN '{}'::JSONB
           ELSE value::JSONB
         END
    INTO current_value
    FROM system_configs
   WHERE key = p_key
   FOR UPDATE;

  current_token := current_value->>'token';
  current_expires := NULLIF(current_value->>'expiresAt', '')::TIMESTAMPTZ;

  IF current_token IS NOT NULL AND current_token <> p_token AND current_expires > NOW() THEN
    RETURN FALSE;
  END IF;

  UPDATE system_configs
     SET value = jsonb_build_object('token', p_token, 'expiresAt', p_expires_at)::TEXT
   WHERE key = p_key;
  RETURN TRUE;
END;
$$ LANGUAGE plpgsql;

-- 뽑기: 무료권/포인트 차감, 시리얼 채번, 카드 생성을 단일 트랜잭션으로 처리
DROP FUNCTION IF EXISTS draw_card_atomic(TEXT, TEXT, INTEGER, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, DOUBLE PRECISION);
CREATE OR REPLACE FUNCTION draw_card_atomic(
  p_user_id TEXT,
  p_channel_id TEXT,
  p_draw_cost INTEGER,
  p_now TIMESTAMPTZ,
  p_segment_start TIMESTAMPTZ,
  p_max_free_tickets INTEGER DEFAULT 1,
  p_interval_hours DOUBLE PRECISION DEFAULT 24
)
RETURNS TABLE (
  ok BOOLEAN,
  reason TEXT,
  card_id INTEGER,
  serial_number INTEGER,
  is_free BOOLEAN,
  points_left BIGINT,
  free_draw_tickets_left INTEGER,
  bonus_free_draw_tickets_left INTEGER,
  free_draw_source TEXT
) AS $$
DECLARE
  u users%ROWTYPE;
  next_serial INTEGER;
  new_card_id INTEGER;
  max_free_tickets INTEGER;
  grant_count INTEGER := 0;
  interval_seconds DOUBLE PRECISION;
  source TEXT := 'point';
BEGIN
  max_free_tickets := GREATEST(COALESCE(p_max_free_tickets, 1), 1);
  interval_seconds := GREATEST(COALESCE(p_interval_hours, 1), 0.0001) * 3600;

  SELECT * INTO u FROM users WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, 'USER_NOT_FOUND', NULL::INTEGER, NULL::INTEGER, FALSE, NULL::BIGINT, NULL::INTEGER, NULL::INTEGER, NULL::TEXT;
    RETURN;
  END IF;

  IF p_segment_start IS NOT NULL AND (u.last_free_draw IS NULL OR u.last_free_draw < p_segment_start) THEN
    grant_count := CASE
      WHEN u.last_free_draw IS NULL THEN 1
      ELSE GREATEST(1, FLOOR(EXTRACT(EPOCH FROM (p_segment_start - u.last_free_draw)) / interval_seconds)::INTEGER)
    END;
    UPDATE users
       SET free_draw_tickets = LEAST(max_free_tickets, COALESCE(free_draw_tickets, 0) + grant_count),
           last_free_draw = p_segment_start
     WHERE id = p_user_id
     RETURNING * INTO u;
  END IF;

  IF p_segment_start IS NULL THEN
    source := 'unlimited';
  ELSIF COALESCE(u.free_draw_tickets, 0) > 0 THEN
    UPDATE users
       SET free_draw_tickets = free_draw_tickets - 1
     WHERE id = p_user_id
     RETURNING * INTO u;
    source := 'reset';
  ELSIF COALESCE(u.bonus_free_draw_tickets, 0) > 0 THEN
    UPDATE users
       SET bonus_free_draw_tickets = bonus_free_draw_tickets - 1
     WHERE id = p_user_id
     RETURNING * INTO u;
    source := 'bonus';
  ELSE
    IF u.point < p_draw_cost THEN
      RETURN QUERY SELECT FALSE, 'INSUFFICIENT_POINT', NULL::INTEGER, NULL::INTEGER, FALSE, u.point, COALESCE(u.free_draw_tickets, 0), COALESCE(u.bonus_free_draw_tickets, 0), NULL::TEXT;
      RETURN;
    END IF;
    UPDATE users SET point = point - p_draw_cost WHERE id = p_user_id RETURNING * INTO u;
    source := 'point';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('user_card_serial:' || p_channel_id));
  SELECT COALESCE(MAX(user_cards.serial_number), 0) + 1 INTO next_serial
    FROM user_cards
   WHERE channel_id = p_channel_id;

  INSERT INTO user_cards (user_id, channel_id, serial_number, star)
  VALUES (p_user_id, p_channel_id, next_serial, 0)
  RETURNING id INTO new_card_id;

  RETURN QUERY SELECT TRUE, 'OK', new_card_id, next_serial, source <> 'point', u.point, COALESCE(u.free_draw_tickets, 0), COALESCE(u.bonus_free_draw_tickets, 0), source;
END;
$$ LANGUAGE plpgsql;

-- 쿠폰 사용: 사용 로그, 사용 횟수, 보상 지급을 단일 트랜잭션으로 처리
-- RETURNS TABLE 컬럼 변경이 있으므로 기존 배포 함수는 먼저 제거합니다.
DROP FUNCTION IF EXISTS redeem_coupon_atomic(INTEGER, TEXT);
CREATE OR REPLACE FUNCTION redeem_coupon_atomic(p_coupon_id INTEGER, p_user_id TEXT)
RETURNS TABLE (
  ok BOOLEAN,
  reason TEXT,
  reward_type TEXT,
  points_added BIGINT,
  new_points BIGINT,
  reward_channel_id TEXT,
  reward_item_id INTEGER,
  reward_quantity INTEGER,
  rewards JSONB
) AS $$
DECLARE
  c coupons%ROWTYPE;
  base_serial INTEGER;
  i INTEGER;
  updated_point BIGINT;
  r JSONB;
  rewards_json JSONB;
  reward_kind TEXT;
  reward_points BIGINT;
  reward_quantity_value INTEGER;
  reward_channel TEXT;
  reward_item INTEGER;
  total_points BIGINT := 0;
BEGIN
  SELECT * INTO c FROM coupons WHERE id = p_coupon_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, 'NOT_FOUND', NULL::TEXT, 0::BIGINT, NULL::BIGINT, NULL::TEXT, NULL::INTEGER, 0, '[]'::JSONB;
    RETURN;
  END IF;

  IF c.expires_at IS NOT NULL AND c.expires_at <= clock_timestamp() THEN
    RETURN QUERY SELECT FALSE, 'EXPIRED', NULL::TEXT, 0::BIGINT, NULL::BIGINT, NULL::TEXT, NULL::INTEGER, 0, '[]'::JSONB;
    RETURN;
  END IF;

  IF c.coupon_type = 'single' AND c.used_count >= c.max_uses THEN
    RETURN QUERY SELECT FALSE, 'SOLD_OUT', NULL::TEXT, 0::BIGINT, NULL::BIGINT, NULL::TEXT, NULL::INTEGER, 0, '[]'::JSONB;
    RETURN;
  END IF;

  rewards_json := CASE
    WHEN c.rewards IS NOT NULL AND jsonb_typeof(c.rewards) = 'array' AND jsonb_array_length(c.rewards) > 0 THEN c.rewards
    WHEN c.reward_type = 'point' THEN jsonb_build_array(jsonb_build_object('type', 'point', 'points', COALESCE(c.points, 0)))
    WHEN c.reward_type = 'card' THEN jsonb_build_array(jsonb_build_object('type', 'card', 'channel_id', c.reward_channel_id, 'quantity', COALESCE(c.reward_quantity, 0)))
    WHEN c.reward_type = 'cosmetic' THEN jsonb_build_array(jsonb_build_object('type', 'cosmetic', 'item_id', c.reward_item_id, 'quantity', COALESCE(c.reward_quantity, 0)))
    ELSE jsonb_build_array(jsonb_build_object('type', c.reward_type, 'quantity', COALESCE(c.reward_quantity, 0)))
  END;

  FOR r IN SELECT value FROM jsonb_array_elements(rewards_json) LOOP
    reward_kind := r->>'type';
    reward_points := COALESCE((r->>'points')::BIGINT, 0);
    reward_quantity_value := COALESCE((r->>'quantity')::INTEGER, 0);
    reward_channel := NULLIF(r->>'channel_id', '');
    reward_item := NULLIF(r->>'item_id', '')::INTEGER;

    IF reward_kind = 'point' AND reward_points <= 0 THEN
      RETURN QUERY SELECT FALSE, 'INVALID_REWARD', NULL::TEXT, 0::BIGINT, NULL::BIGINT, NULL::TEXT, NULL::INTEGER, 0, rewards_json;
      RETURN;
    END IF;
    IF reward_kind = 'card' AND (reward_channel IS NULL OR reward_quantity_value <= 0) THEN
      RETURN QUERY SELECT FALSE, 'INVALID_REWARD', NULL::TEXT, 0::BIGINT, NULL::BIGINT, NULL::TEXT, NULL::INTEGER, 0, rewards_json;
      RETURN;
    END IF;
    IF reward_kind = 'cosmetic' AND (reward_item IS NULL OR reward_quantity_value <= 0) THEN
      RETURN QUERY SELECT FALSE, 'INVALID_REWARD', NULL::TEXT, 0::BIGINT, NULL::BIGINT, NULL::TEXT, NULL::INTEGER, 0, rewards_json;
      RETURN;
    END IF;
    IF reward_kind IN ('minigame_ticket', 'free_draw_ticket') AND reward_quantity_value <= 0 THEN
      RETURN QUERY SELECT FALSE, 'INVALID_REWARD', NULL::TEXT, 0::BIGINT, NULL::BIGINT, NULL::TEXT, NULL::INTEGER, 0, rewards_json;
      RETURN;
    END IF;
    IF reward_kind NOT IN ('point', 'card', 'cosmetic', 'minigame_ticket', 'free_draw_ticket') THEN
      RETURN QUERY SELECT FALSE, 'INVALID_REWARD', NULL::TEXT, 0::BIGINT, NULL::BIGINT, NULL::TEXT, NULL::INTEGER, 0, rewards_json;
      RETURN;
    END IF;
  END LOOP;

  BEGIN
    INSERT INTO coupon_logs (coupon_id, user_id) VALUES (p_coupon_id, p_user_id);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT FALSE, 'DUPLICATE', NULL::TEXT, 0::BIGINT, NULL::BIGINT, NULL::TEXT, NULL::INTEGER, 0, rewards_json;
    RETURN;
  END;

  UPDATE coupons SET used_count = used_count + 1 WHERE id = p_coupon_id;

  FOR r IN SELECT value FROM jsonb_array_elements(rewards_json) LOOP
    reward_kind := r->>'type';
    reward_points := COALESCE((r->>'points')::BIGINT, 0);
    reward_quantity_value := COALESCE((r->>'quantity')::INTEGER, 0);
    reward_channel := NULLIF(r->>'channel_id', '');
    reward_item := NULLIF(r->>'item_id', '')::INTEGER;

    IF reward_kind = 'point' THEN
      UPDATE users SET point = point + reward_points WHERE id = p_user_id RETURNING point INTO updated_point;
      total_points := total_points + reward_points;
    ELSIF reward_kind = 'card' THEN
      PERFORM pg_advisory_xact_lock(hashtext('user_card_serial:' || reward_channel));
      SELECT COALESCE(MAX(user_cards.serial_number), 0) INTO base_serial
        FROM user_cards
       WHERE channel_id = reward_channel;

      FOR i IN 1..reward_quantity_value LOOP
        INSERT INTO user_cards (user_id, channel_id, serial_number, star)
        VALUES (p_user_id, reward_channel, base_serial + i, 0);
      END LOOP;
    ELSIF reward_kind = 'cosmetic' THEN
      INSERT INTO user_cosmetics (user_id, item_id, quantity)
      VALUES (p_user_id, reward_item, reward_quantity_value)
      ON CONFLICT (user_id, item_id)
      DO UPDATE SET quantity = user_cosmetics.quantity + EXCLUDED.quantity;
    ELSIF reward_kind = 'minigame_ticket' THEN
      PERFORM add_minigame_bonus_tickets(p_user_id, reward_quantity_value);
    ELSIF reward_kind = 'free_draw_ticket' THEN
      PERFORM add_bonus_free_draw_tickets(p_user_id, reward_quantity_value);
    END IF;
  END LOOP;

  IF updated_point IS NULL THEN
    SELECT point INTO updated_point FROM users WHERE id = p_user_id;
  END IF;

  RETURN QUERY SELECT TRUE, 'OK', rewards_json->0->>'type', total_points, updated_point, NULL::TEXT, NULL::INTEGER, 0, rewards_json;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION release_scheduler_lock(p_key TEXT, p_token TEXT)
RETURNS VOID AS $$
BEGIN
  UPDATE system_configs
     SET value = '{"token":"","expiresAt":"1970-01-01T00:00:00Z"}'
   WHERE key = p_key
     AND COALESCE((NULLIF(value, '')::JSONB)->>'token', '') = p_token;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- 하위 호환성 유지: user_cosmetics 테이블의 item_id 외래키가 없는 경우 추가
-- ============================================================
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 
        FROM information_schema.table_constraints 
        WHERE table_name = 'user_cosmetics' 
          AND constraint_name = 'user_cosmetics_item_id_fkey'
    ) THEN
        ALTER TABLE user_cosmetics 
        ADD CONSTRAINT user_cosmetics_item_id_fkey 
        FOREIGN KEY (item_id) REFERENCES shop_items(id) ON DELETE CASCADE;
    END IF;
END $$;

-- ============================================================
-- 하위 호환성 유지: 시스템 설정 테이블 생성 및 기본 무료뽑기 간격 설정 추가
-- ============================================================
CREATE TABLE IF NOT EXISTS system_configs (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
INSERT INTO system_configs (key, value) VALUES ('free_draw_interval', '24') ON CONFLICT (key) DO NOTHING;
INSERT INTO system_configs (key, value) VALUES ('free_draw_max_stack', '1') ON CONFLICT (key) DO NOTHING;
INSERT INTO system_configs (key, value) VALUES ('draw_cost', '10000') ON CONFLICT (key) DO NOTHING; -- 뽑기 1회 기본 비용
INSERT INTO system_configs (key, value) VALUES ('draw_target_value', '2500') ON CONFLICT (key) DO NOTHING; -- 가챠 추첨 목표 기댓값(평균 카드 가치)
INSERT INTO system_configs (key, value) VALUES ('minigame_ticket_charge_interval_minutes', '240') ON CONFLICT (key) DO NOTHING; -- 미니게임 동전 충전 간격(분)
INSERT INTO system_configs (key, value) VALUES ('minigame_reward_config', '{"success_points":1000,"bonus_points":200}') ON CONFLICT (key) DO NOTHING; -- 미니게임 성공/보너스 포인트
INSERT INTO system_configs (key, value) VALUES ('market_listing_limit', '5') ON CONFLICT (key) DO NOTHING; -- 사용자별 마켓 동시 등록 한도
INSERT INTO system_configs (key, value) VALUES ('maintenance_active', 'false') ON CONFLICT (key) DO NOTHING;
INSERT INTO system_configs (key, value) VALUES ('maintenance_start_at', '') ON CONFLICT (key) DO NOTHING;
INSERT INTO system_configs (key, value) VALUES ('maintenance_end_at', '') ON CONFLICT (key) DO NOTHING;

-- ============================================================
-- 오픈마켓 테이블 및 인덱스 추가
-- ============================================================
CREATE TABLE IF NOT EXISTS market_listings (
  id BIGSERIAL PRIMARY KEY,
  seller_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_card_id INTEGER NOT NULL REFERENCES user_cards(id) ON DELETE CASCADE,
  pending_user_card_id INTEGER,
  price BIGINT NOT NULL CHECK (price >= 10),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SOLD', 'CANCELLED', 'AUCTION_ENDED')),
  listing_type TEXT NOT NULL DEFAULT 'fixed',
  buy_now_price BIGINT,
  starting_bid BIGINT,
  current_bid BIGINT,
  current_bidder_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  auction_ends_at TIMESTAMPTZ,
  bid_reserved BIGINT DEFAULT 0,
  buyer_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  fee BIGINT DEFAULT 0,
  fee_rate INTEGER DEFAULT 5,
  settled_amount BIGINT DEFAULT 0,
  with_cosmetics BOOLEAN DEFAULT FALSE,
  seller_hidden_at TIMESTAMPTZ,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_market_listings_status ON market_listings(status);
CREATE INDEX IF NOT EXISTS idx_market_listings_created ON market_listings(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_market_listings_pending_created_latest ON market_listings(created_at DESC, id DESC) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_market_listings_pending_oldest ON market_listings(created_at ASC, id ASC) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_market_listings_pending_seller ON market_listings(seller_id, id DESC) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_market_listings_seller_status_type ON market_listings(seller_id, status, listing_type);
CREATE INDEX IF NOT EXISTS idx_market_listings_buyer_status ON market_listings(buyer_id, status);
ALTER TABLE market_listings DROP CONSTRAINT IF EXISTS market_listings_status_check;
ALTER TABLE market_listings
  ADD CONSTRAINT market_listings_status_check CHECK (status IN ('PENDING', 'SOLD', 'CANCELLED', 'AUCTION_ENDED'));
ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS listing_type TEXT NOT NULL DEFAULT 'fixed';
ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS pending_user_card_id INTEGER;
ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS buy_now_price BIGINT;
ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS starting_bid BIGINT;
ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS current_bid BIGINT;
ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS current_bidder_id TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS auction_ends_at TIMESTAMPTZ;
ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS bid_reserved BIGINT DEFAULT 0;
ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS fee_rate INTEGER DEFAULT 5;
ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS settled_amount BIGINT DEFAULT 0;
ALTER TABLE market_listings ALTER COLUMN price TYPE BIGINT USING price::BIGINT;
ALTER TABLE market_listings ALTER COLUMN buy_now_price TYPE BIGINT USING buy_now_price::BIGINT;
ALTER TABLE market_listings ALTER COLUMN starting_bid TYPE BIGINT USING starting_bid::BIGINT;
ALTER TABLE market_listings ALTER COLUMN current_bid TYPE BIGINT USING current_bid::BIGINT;
ALTER TABLE market_listings ALTER COLUMN bid_reserved TYPE BIGINT USING bid_reserved::BIGINT;
ALTER TABLE market_listings ALTER COLUMN fee TYPE BIGINT USING fee::BIGINT;
ALTER TABLE market_listings ALTER COLUMN settled_amount TYPE BIGINT USING settled_amount::BIGINT;
ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS seller_hidden_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_market_listings_auction_ends ON market_listings(auction_ends_at) WHERE listing_type = 'auction' AND status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_market_listings_fixed_price ON market_listings(price, id) WHERE status = 'PENDING' AND listing_type = 'fixed';
CREATE INDEX IF NOT EXISTS idx_market_listings_auction_price ON market_listings(COALESCE(starting_bid, price, 0), id) WHERE status = 'PENDING' AND listing_type = 'auction';
ALTER TABLE market_listings DROP CONSTRAINT IF EXISTS market_listings_user_card_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_market_listings_pending_card
  ON market_listings(pending_user_card_id);

CREATE TABLE IF NOT EXISTS market_bids (
  id BIGSERIAL PRIMARY KEY,
  listing_id INTEGER NOT NULL REFERENCES market_listings(id) ON DELETE CASCADE,
  bidder_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount BIGINT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE market_bids ALTER COLUMN amount TYPE BIGINT USING amount::BIGINT;
CREATE INDEX IF NOT EXISTS idx_market_bids_listing ON market_bids(listing_id, amount DESC);
CREATE INDEX IF NOT EXISTS idx_market_bids_bidder_listing ON market_bids(bidder_id, listing_id);

DROP FUNCTION IF EXISTS cancel_market_listing_atomic(INTEGER, TEXT);
CREATE OR REPLACE FUNCTION cancel_market_listing_atomic(p_listing_id INTEGER, p_seller_id TEXT)
RETURNS JSONB AS $$
DECLARE
  listing market_listings%ROWTYPE;
BEGIN
  -- 입찰 RPC와 같은 경매별 잠금을 사용해 입찰과 취소가 동시에 통과하지 못하게 합니다.
  PERFORM pg_advisory_xact_lock(hashtext('market_bid:' || p_listing_id::TEXT));

  SELECT * INTO listing
    FROM market_listings
   WHERE id = p_listing_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'NOT_FOUND');
  END IF;
  IF listing.seller_id <> p_seller_id THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'FORBIDDEN');
  END IF;
  IF listing.status <> 'PENDING' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'NOT_PENDING');
  END IF;
  IF listing.listing_type = 'auction'
     AND EXISTS (SELECT 1 FROM market_bids WHERE listing_id = p_listing_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'AUCTION_HAS_BIDS');
  END IF;

  UPDATE market_listings
     SET status = 'CANCELLED',
         pending_user_card_id = NULL,
         current_bidder_id = NULL,
         bid_reserved = 0,
         updated_at = NOW()
   WHERE id = p_listing_id
     AND seller_id = p_seller_id
     AND status = 'PENDING';

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'NOT_PENDING');
  END IF;
  RETURN jsonb_build_object('ok', true, 'reason', 'OK');
END;
$$ LANGUAGE plpgsql;

DROP FUNCTION IF EXISTS place_market_bid_atomic(INTEGER, TEXT, INTEGER);
CREATE OR REPLACE FUNCTION place_market_bid_atomic(p_listing_id INTEGER, p_bidder_id TEXT, p_amount BIGINT)
RETURNS JSONB AS $$
DECLARE
  listing market_listings%ROWTYPE;
  bidder_point BIGINT;
  previous_amount BIGINT;
  min_bid BIGINT;
  payable_now BIGINT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('market_bid:' || p_listing_id::TEXT));

  SELECT * INTO listing FROM market_listings
   WHERE id = p_listing_id AND status = 'PENDING' AND listing_type = 'auction'
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'NOT_FOUND_OR_NOT_AUCTION');
  END IF;
  IF listing.seller_id = p_bidder_id THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'CANNOT_BID_OWN_ITEM');
  END IF;
  IF listing.auction_ends_at IS NOT NULL AND listing.auction_ends_at <= NOW() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'AUCTION_ENDED');
  END IF;

  min_bid := COALESCE(listing.starting_bid, listing.price, 0);

  IF p_amount < min_bid THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'BID_TOO_LOW');
  END IF;

  SELECT amount INTO previous_amount
    FROM market_bids
   WHERE listing_id = p_listing_id AND bidder_id = p_bidder_id
   ORDER BY id DESC
   LIMIT 1;
  payable_now := p_amount - COALESCE(previous_amount, 0);

  SELECT point INTO bidder_point FROM users WHERE id = p_bidder_id FOR UPDATE;
  IF bidder_point IS NULL OR (payable_now > 0 AND bidder_point < payable_now) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'INSUFFICIENT_POINT');
  END IF;

  IF payable_now > 0 THEN
    UPDATE users SET point = point - payable_now WHERE id = p_bidder_id;
  ELSIF payable_now < 0 THEN
    UPDATE users SET point = point + ABS(payable_now) WHERE id = p_bidder_id;
  END IF;

  INSERT INTO market_bids (listing_id, bidder_id, amount)
  VALUES (p_listing_id, p_bidder_id, p_amount);

  UPDATE market_listings
     SET updated_at = NOW()
   WHERE id = p_listing_id;

  RETURN jsonb_build_object(
    'ok', true,
    'reason', 'OK',
    'auction_ends_at', listing.auction_ends_at
  );
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS market_watches (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES streamers(channel_id) ON DELETE CASCADE,
  star INTEGER,
  max_price BIGINT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, channel_id, star)
);
ALTER TABLE market_watches ALTER COLUMN max_price TYPE BIGINT USING max_price::BIGINT;
CREATE INDEX IF NOT EXISTS idx_market_watches_card ON market_watches(channel_id, star);

-- ============================================================
-- 오픈마켓 원자적 구매를 위한 RPC 함수
-- ============================================================
CREATE OR REPLACE FUNCTION buy_market_item_atomic(p_listing_id INTEGER, p_buyer_id TEXT)
RETURNS TEXT AS $$
DECLARE
  listing market_listings%ROWTYPE;
  s_point BIGINT;
  b_point BIGINT;
  calc_fee BIGINT;
  calc_settled BIGINT;
  reserved_amount BIGINT := 0;
  payable_now BIGINT;
  card_border_id INTEGER;
  card_name_effect_id INTEGER;
  bid_refund RECORD;
BEGIN
  -- 동시 거래 락 획득
  PERFORM pg_advisory_xact_lock(hashtext('buy_market_item:' || p_listing_id::TEXT));

  -- 매물 정보 조회 (FOR UPDATE로 잠금)
  SELECT * INTO listing FROM market_listings WHERE id = p_listing_id AND status = 'PENDING' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'NOT_FOUND_OR_NOT_PENDING';
  END IF;

  IF listing.seller_id = p_buyer_id THEN
    RETURN 'CANNOT_BUY_OWN_ITEM';
  END IF;

  -- 구매자 포인트 조회 및 검증
  SELECT point INTO b_point FROM users WHERE id = p_buyer_id FOR UPDATE;
  IF b_point IS NULL THEN
    RETURN 'BUYER_NOT_FOUND';
  END IF;
  SELECT amount INTO reserved_amount
    FROM market_bids
   WHERE listing_id = p_listing_id
     AND bidder_id = p_buyer_id
   ORDER BY id DESC
   LIMIT 1;
  reserved_amount := COALESCE(reserved_amount, CASE WHEN listing.current_bidder_id = p_buyer_id THEN COALESCE(listing.bid_reserved, 0) ELSE 0 END);
  payable_now := GREATEST(listing.price - reserved_amount, 0);

  IF b_point < payable_now THEN
    RETURN 'INSUFFICIENT_POINT';
  END IF;

  -- 수수료 계산: 매물 등록 시 저장된 수수료율 사용
  calc_fee := FLOOR(listing.price * (COALESCE(listing.fee_rate, 5)::NUMERIC / 100))::BIGINT;
  calc_settled := listing.price - calc_fee;

  -- 구매자 포인트 차감
  UPDATE users SET point = point - payable_now WHERE id = p_buyer_id;

  -- 즉시구매자가 이미 예약한 입찰금이 구매가보다 크면 차액 환불
  IF reserved_amount > listing.price THEN
    UPDATE users SET point = point + (reserved_amount - listing.price) WHERE id = p_buyer_id;
  END IF;

  -- 다른 입찰자의 최신 예약금 환불
  FOR bid_refund IN
    SELECT mb.bidder_id, mb.amount
      FROM market_bids mb
      JOIN (
        SELECT bidder_id, MAX(id) AS id
          FROM market_bids
         WHERE listing_id = p_listing_id
         GROUP BY bidder_id
      ) latest ON latest.id = mb.id
     WHERE mb.bidder_id <> p_buyer_id
  LOOP
    IF COALESCE(bid_refund.amount, 0) > 0 THEN
      UPDATE users SET point = point + bid_refund.amount WHERE id = bid_refund.bidder_id;
    END IF;
  END LOOP;

  -- 기존 단일 입찰자 저장 방식으로 남은 예약금도 호환 환불
  IF listing.current_bidder_id IS NOT NULL
     AND listing.current_bidder_id <> p_buyer_id
     AND COALESCE(listing.bid_reserved, 0) > 0
     AND NOT EXISTS (SELECT 1 FROM market_bids mb WHERE mb.listing_id = p_listing_id) THEN
    UPDATE users SET point = point + listing.bid_reserved WHERE id = listing.current_bidder_id;
  END IF;

  -- 판매자 포인트 가산
  UPDATE users SET point = point + calc_settled WHERE id = listing.seller_id;

  -- 매물 상태 업데이트
  UPDATE market_listings
     SET status = 'SOLD',
         pending_user_card_id = NULL,
         buyer_id = p_buyer_id,
         current_bidder_id = NULL,
         fee = calc_fee,
         bid_reserved = 0,
         settled_amount = calc_settled,
         updated_at = NOW()
   WHERE id = p_listing_id;

  -- 거래 이력은 이후 카드 강화/삭제와 무관하게 체결 시점 상태를 유지해야 합니다.
  INSERT INTO market_transaction_audit_logs
    (audit_key, listing_id, event_type, related_user_id, seller_id, buyer_id, current_bidder_id,
     user_card_id, channel_id, serial_number, star, price, status, listing_type, current_bid,
     bid_reserved, fee, settled_amount, listing_created_at, listing_updated_at)
  SELECT
    'sold:' || ml.id,
    ml.id,
    'sold',
    NULL,
    ml.seller_id,
    ml.buyer_id,
    ml.current_bidder_id,
    ml.user_card_id,
    uc.channel_id,
    uc.serial_number,
    COALESCE(uc.star, 0),
    ml.price,
    ml.status,
    ml.listing_type,
    ml.current_bid,
    ml.bid_reserved,
    ml.fee,
    ml.settled_amount,
    ml.created_at,
    ml.updated_at
  FROM market_listings ml
  JOIN user_cards uc ON uc.id = ml.user_card_id
  WHERE ml.id = p_listing_id
  ON CONFLICT DO NOTHING;

  -- 카드 소유권 이전 및 코스메틱 처리 분기
  IF listing.with_cosmetics THEN
    -- 코스메틱 정보를 유지한 채 소유권만 이전
    UPDATE user_cards
       SET user_id = p_buyer_id
     WHERE id = listing.user_card_id;
  ELSE
    -- 코스메틱 정보를 해제하고 판매자 계정으로 반환 처리
    SELECT border_item_id, name_effect_item_id INTO card_border_id, card_name_effect_id 
      FROM user_cards 
     WHERE id = listing.user_card_id;

    IF card_border_id IS NOT NULL THEN
      INSERT INTO user_cosmetics (user_id, item_id, quantity)
      VALUES (listing.seller_id, card_border_id, 1)
      ON CONFLICT (user_id, item_id)
      DO UPDATE SET quantity = user_cosmetics.quantity + 1;
    END IF;

    IF card_name_effect_id IS NOT NULL THEN
      INSERT INTO user_cosmetics (user_id, item_id, quantity)
      VALUES (listing.seller_id, card_name_effect_id, 1)
      ON CONFLICT (user_id, item_id)
      DO UPDATE SET quantity = user_cosmetics.quantity + 1;
    END IF;

    UPDATE user_cards
       SET user_id = p_buyer_id,
           border_item_id = NULL,
           name_effect_item_id = NULL
     WHERE id = listing.user_card_id;
  END IF;

  RETURN 'OK';
EXCEPTION
  WHEN OTHERS THEN
    RETURN 'FAILED:' || SQLERRM;
END;
$$ LANGUAGE plpgsql;

-- Supabase/PostgREST를 통해 직접 호출되면 임의 포인트·티켓·자산 변경이 가능한 서버 전용 RPC입니다.
-- PostgreSQL 함수의 기본 PUBLIC EXECUTE를 회수하고, Supabase 역할이 존재할 때 service_role에만 허용합니다.
-- 일반 PostgreSQL 설치에서는 함수 소유자(현재 DB 연결 사용자)의 고유 실행 권한이 유지됩니다.
DO $$
DECLARE
  function_signature TEXT;
  function_oid REGPROCEDURE;
  api_role TEXT;
  secured_functions CONSTANT TEXT[] := ARRAY[
    'increment_user_point(text,bigint)',
    'deduct_user_point(text,bigint)',
    'add_minigame_bonus_tickets(text,integer)',
    'refresh_minigame_ticket_status(text,integer)',
    'start_minigame_session_authoritative_atomic(text,text,text,text,integer,integer,text,timestamp with time zone,text)',
    'start_minigame_session_atomic(text,text,text,text)',
    'complete_minigame_session_authoritative_atomic(text,text,integer,text)',
    'claim_free_draw(text,timestamp with time zone,timestamp with time zone)',
    'sync_free_draw_tickets(text,timestamp with time zone,integer,double precision)',
    'add_bonus_free_draw_tickets(text,integer)',
    'claim_tutorial_gacha_ticket(text,text)',
    'delete_user_account(text)',
    'increment_streamer_broadcast(text)',
    'increment_streamer_chat(text,integer)',
    'bulk_increment_streamer_chat(jsonb)',
    'decrement_streamer_chat(text,integer)',
    'increment_streamer_minutes(text,integer)',
    'bulk_apply_streamer_schedule(jsonb)',
    'finalize_trade(integer,text)',
    'sell_cards_atomic(text,jsonb)',
    'fuse_card_atomic(text,text,integer)',
    'fuse_card_atomic_v2(text,text,integer,jsonb)',
    'buy_shop_item_atomic(text,integer)',
    'equip_cosmetic_atomic(text,integer,integer)',
    'unequip_cosmetic_atomic(text,integer,text)',
    'try_acquire_scheduler_lock(text,text,timestamp with time zone)',
    'draw_card_atomic(text,text,integer,timestamp with time zone,timestamp with time zone,integer,double precision)',
    'redeem_coupon_atomic(integer,text)',
    'release_scheduler_lock(text,text)',
    'cancel_market_listing_atomic(integer,text)',
    'place_market_bid_atomic(integer,text,bigint)',
    'buy_market_item_atomic(integer,text)'
  ];
BEGIN
  FOREACH function_signature IN ARRAY secured_functions LOOP
    function_oid := to_regprocedure(function_signature);
    IF function_oid IS NULL THEN
      RAISE WARNING 'server-only RPC signature was not found: %', function_signature;
      CONTINUE;
    END IF;

    EXECUTE format('REVOKE ALL PRIVILEGES ON FUNCTION %s FROM PUBLIC', function_oid);
    FOR api_role IN
      SELECT rolname
        FROM pg_roles
       WHERE rolname IN ('anon', 'authenticated', 'service_role')
    LOOP
      IF api_role = 'service_role' THEN
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', function_oid, api_role);
      ELSE
        EXECUTE format('REVOKE ALL PRIVILEGES ON FUNCTION %s FROM %I', function_oid, api_role);
      END IF;
    END LOOP;
  END LOOP;
END $$;


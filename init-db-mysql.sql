-- ChzzkCardTradeView MySQL 8 schema
-- SQLite partial indexes are represented with generated columns where needed.

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(191) PRIMARY KEY,
    username VARCHAR(191) NOT NULL,
    avatar_url TEXT,
    role VARCHAR(16) DEFAULT 'USER',
    point BIGINT DEFAULT 0,
    last_free_draw VARCHAR(64),
    free_draw_tickets INT NOT NULL DEFAULT 0,
    bonus_free_draw_tickets INT NOT NULL DEFAULT 0,
    ticket_fragments INTEGER NOT NULL DEFAULT 0 CHECK (ticket_fragments BETWEEN 0 AND 2),
    banned_until VARCHAR(64),
    ban_reason TEXT,
    representative_card_channel_id VARCHAR(191),
    representative_card_star INT,
    status_message VARCHAR(255),
    access_token TEXT,
    refresh_token TEXT,
    token_expires_at VARCHAR(64),
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP())
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_image_blinds (
    user_id VARCHAR(191) NOT NULL,
    image_key VARCHAR(512) NOT NULL,
    image_url TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(user_id, image_key),
    INDEX idx_user_image_blinds_user_created (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS card_sale_receipts (
    user_id VARCHAR(191) NOT NULL,
    request_id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    fingerprint CHAR(64) NOT NULL,
    fragments_earned INTEGER NOT NULL,
    ticket_fragments INTEGER NOT NULL,
    tickets_granted INTEGER NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS auth_sessions (
    id VARCHAR(128) PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL,
    expires_at DATETIME NOT NULL,
    revoked_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_auth_sessions_user_active (user_id, revoked_at, expires_at),
    KEY idx_auth_sessions_expires_at (expires_at),
    CONSTRAINT fk_auth_sessions_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_attachment_quota_locks (
    user_id VARCHAR(191) PRIMARY KEY,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_chat_attachment_quota_locks_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_attachment_quota_reservations (
    id VARCHAR(128) PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL,
    reserved_bytes BIGINT NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_chat_attachment_quota_reservations_user (user_id, expires_at),
    KEY idx_chat_attachment_quota_reservations_expiry (expires_at),
    CONSTRAINT fk_chat_attachment_quota_reservations_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT chk_chat_attachment_quota_reserved_bytes CHECK (reserved_bytes > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS deleted_user_accounts (
    user_id VARCHAR(191) PRIMARY KEY,
    deleted_at VARCHAR(64) NOT NULL DEFAULT (UTC_TIMESTAMP()),
    username_snapshot VARCHAR(191),
    avatar_url_snapshot TEXT,
    point_at_deletion BIGINT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS point_ledger_entries (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    user_id VARCHAR(191) NOT NULL,
    counterparty_user_id VARCHAR(191),
    amount BIGINT NOT NULL,
    balance_after BIGINT,
    source_type VARCHAR(64) NOT NULL,
    source_id VARCHAR(191),
    reason VARCHAR(120) NOT NULL,
    description TEXT,
    metadata JSON NULL,
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    KEY idx_point_ledger_user_id (user_id, id),
    KEY idx_point_ledger_counterparty (counterparty_user_id, id),
    KEY idx_point_ledger_source (source_type, source_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS asset_event_logs (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    event_key VARCHAR(255) NULL,
    user_id VARCHAR(191) NULL,
    counterparty_user_id VARCHAR(191) NULL,
    from_user_id VARCHAR(191) NULL,
    to_user_id VARCHAR(191) NULL,
    asset_type VARCHAR(32) NOT NULL,
    action VARCHAR(32) NOT NULL,
    amount BIGINT NULL,
    quantity BIGINT NULL,
    balance_after BIGINT NULL,
    source_type VARCHAR(64) NOT NULL DEFAULT 'unknown',
    source_id VARCHAR(191) NULL,
    reason VARCHAR(120) NOT NULL,
    description VARCHAR(500) NULL,
    card_id BIGINT NULL,
    channel_id VARCHAR(191) NULL,
    serial_number BIGINT NULL,
    star INT NULL,
    item_id BIGINT NULL,
    item_type VARCHAR(64) NULL,
    metadata JSON NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_asset_event_key (event_key),
    KEY idx_asset_event_user (user_id, id),
    KEY idx_asset_event_counterparty (counterparty_user_id, id),
    KEY idx_asset_event_from_to (from_user_id, to_user_id, id),
    KEY idx_asset_event_asset_action (asset_type, action, id),
    KEY idx_asset_event_source (source_type, source_id),
    KEY idx_asset_event_card (card_id, id),
    KEY idx_asset_event_item (item_id, id),
    KEY idx_asset_event_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS market_transaction_audit_logs (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    audit_key VARCHAR(255) NOT NULL UNIQUE,
    listing_id BIGINT,
    event_type VARCHAR(64) NOT NULL,
    related_user_id VARCHAR(191),
    seller_id VARCHAR(191),
    buyer_id VARCHAR(191),
    current_bidder_id VARCHAR(191),
    user_card_id BIGINT,
    channel_id VARCHAR(191),
    serial_number BIGINT,
    star INT,
    price BIGINT,
    status VARCHAR(32),
    listing_type VARCHAR(32),
    current_bid BIGINT,
    bid_reserved BIGINT,
    fee BIGINT,
    settled_amount BIGINT,
    listing_created_at DATETIME,
    listing_updated_at DATETIME,
    recorded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_market_audit_listing (listing_id, event_type),
    KEY idx_market_audit_user (related_user_id, recorded_at),
    KEY idx_market_audit_seller (seller_id, recorded_at),
    KEY idx_market_audit_buyer (buyer_id, recorded_at),
    KEY idx_market_audit_bidder (current_bidder_id, recorded_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tutorial_rewards (
    user_id VARCHAR(191) NOT NULL,
    reward_key VARCHAR(191) NOT NULL,
    reward_type VARCHAR(64) NOT NULL,
    reward_amount BIGINT NOT NULL DEFAULT 0,
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    PRIMARY KEY(user_id, reward_key),
    CONSTRAINT fk_tutorial_rewards_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS titles (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    name VARCHAR(191) NOT NULL,
    description TEXT,
    css MEDIUMTEXT NOT NULL,
    icon_name VARCHAR(191),
    icon_color VARCHAR(32) NOT NULL DEFAULT '#ffffff',
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    updated_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP())
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_titles (
    user_id VARCHAR(191) NOT NULL,
    title_id BIGINT NOT NULL,
    awarded_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    is_equipped TINYINT NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, title_id),
    KEY idx_user_titles_user (user_id),
    KEY idx_user_titles_title (title_id),
    KEY idx_user_titles_equipped (user_id, is_equipped),
    CONSTRAINT fk_user_titles_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_user_titles_title FOREIGN KEY (title_id) REFERENCES titles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS streamers (
    channel_id VARCHAR(191) PRIMARY KEY,
    name VARCHAR(191) NOT NULL,
    logo_url TEXT,
    custom_image_url TEXT,
    custom_image_url_1 TEXT,
    custom_image_url_2 TEXT,
    custom_image_url_3 TEXT,
    custom_image_url_4 TEXT,
    custom_image_url_5 TEXT,
    is_image_banned TINYINT DEFAULT 0,
    follower_count BIGINT DEFAULT 0,
    activity_score BIGINT DEFAULT 0,
    base_value BIGINT DEFAULT 1000,
    is_active TINYINT DEFAULT 0,
    broadcast_count BIGINT DEFAULT 0,
    broadcast_minutes BIGINT DEFAULT 0,
    chat_count BIGINT DEFAULT 0,
    broadcast_multiplier DOUBLE DEFAULT 1.0,
    prev_value BIGINT DEFAULT 1000,
    last_broadcast_at VARCHAR(64),
    serial_number BIGINT,
    registered_by VARCHAR(191),
    lifecycle_id VARCHAR(64),
    updated_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    KEY idx_streamers_registered_by (registered_by),
    CONSTRAINT fk_streamers_registered_by FOREIGN KEY(registered_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS shop_items (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    type VARCHAR(64) NOT NULL,
    name VARCHAR(191) NOT NULL,
    description TEXT,
    price BIGINT NOT NULL DEFAULT 0,
    style_json LONGTEXT,
    font_url TEXT,
    font_family VARCHAR(191),
    active TINYINT DEFAULT 1,
    purchase_limit INT DEFAULT 0,
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP())
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_cards (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    user_id VARCHAR(191) NOT NULL,
    channel_id VARCHAR(191) NOT NULL,
    serial_number BIGINT NOT NULL,
    star INT DEFAULT 0,
    border_item_id BIGINT,
    name_effect_item_id BIGINT,
    is_hidden TINYINT NOT NULL DEFAULT 0,
    is_locked TINYINT NOT NULL DEFAULT 0,
    favorite_order BIGINT,
    favorite_at VARCHAR(64),
    acquired_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    KEY idx_user_cards_user_visible (user_id, is_hidden),
    KEY idx_user_cards_channel_id (channel_id, id),
    KEY idx_user_cards_channel_serial (channel_id, serial_number),
    KEY idx_user_cards_channel_star_visible (channel_id, star, is_hidden),
    KEY idx_user_cards_user_inventory_order (user_id, favorite_order, id),
    KEY idx_user_cards_user_favorite_max (user_id, favorite_order),
    KEY idx_user_cards_border_item (border_item_id),
    KEY idx_user_cards_name_effect_item (name_effect_item_id),
    CONSTRAINT fk_user_cards_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_user_cards_streamer FOREIGN KEY(channel_id) REFERENCES streamers(channel_id) ON DELETE CASCADE,
    CONSTRAINT fk_user_cards_border FOREIGN KEY(border_item_id) REFERENCES shop_items(id) ON DELETE SET NULL,
    CONSTRAINT fk_user_cards_name_effect FOREIGN KEY(name_effect_item_id) REFERENCES shop_items(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_card_serials (
    channel_id VARCHAR(191) PRIMARY KEY,
    last_serial BIGINT NOT NULL DEFAULT 0,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_user_card_serials_streamer FOREIGN KEY(channel_id) REFERENCES streamers(channel_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS trades (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    sender_id VARCHAR(191) NOT NULL,
    receiver_id VARCHAR(191) NOT NULL,
    sender_offer MEDIUMTEXT NOT NULL,
    receiver_offer MEDIUMTEXT NOT NULL,
    status VARCHAR(32) DEFAULT 'PENDING',
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    completed_at VARCHAR(64),
    KEY idx_trades_sender (sender_id),
    KEY idx_trades_receiver (receiver_id),
    CONSTRAINT fk_trades_sender FOREIGN KEY(sender_id) REFERENCES users(id),
    CONSTRAINT fk_trades_receiver FOREIGN KEY(receiver_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS value_history (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    channel_id VARCHAR(191) NOT NULL,
    value BIGINT NOT NULL,
    recorded_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    KEY idx_value_history_channel_recorded (channel_id, recorded_at),
    KEY idx_value_history_recorded_channel (recorded_at, channel_id),
    CONSTRAINT fk_value_history_streamer FOREIGN KEY(channel_id) REFERENCES streamers(channel_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS coupons (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    code VARCHAR(191) UNIQUE NOT NULL,
    coupon_type VARCHAR(32) NOT NULL,
    reward_type VARCHAR(64) NOT NULL DEFAULT 'point',
    points BIGINT NOT NULL DEFAULT 0,
    reward_channel_id VARCHAR(191),
    reward_item_id BIGINT,
    reward_quantity BIGINT DEFAULT 0,
    rewards JSON,
    max_uses BIGINT DEFAULT 1,
    used_count BIGINT DEFAULT 0,
    expires_at VARCHAR(64),
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    KEY idx_coupons_reward_streamer (reward_channel_id),
    KEY idx_coupons_reward_item (reward_item_id),
    CONSTRAINT fk_coupons_reward_streamer FOREIGN KEY(reward_channel_id) REFERENCES streamers(channel_id) ON DELETE SET NULL,
    CONSTRAINT fk_coupons_reward_item FOREIGN KEY(reward_item_id) REFERENCES shop_items(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS coupon_logs (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    coupon_id BIGINT NOT NULL,
    user_id VARCHAR(191) NOT NULL,
    redeemed_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    UNIQUE KEY idx_coupon_logs_coupon_user_unique (coupon_id, user_id),
    KEY idx_coupon_logs_user (user_id),
    CONSTRAINT fk_coupon_logs_coupon FOREIGN KEY(coupon_id) REFERENCES coupons(id) ON DELETE CASCADE,
    CONSTRAINT fk_coupon_logs_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS announcements (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    title VARCHAR(255) NOT NULL,
    content MEDIUMTEXT NOT NULL,
    is_popup TINYINT DEFAULT 0,
    is_pinned TINYINT DEFAULT 0,
    popup_expires_at VARCHAR(64),
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP())
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    user_id VARCHAR(191) NOT NULL,
    endpoint VARCHAR(768) NOT NULL,
    auth_key VARCHAR(512) NOT NULL,
    p256dh_key VARCHAR(512) NOT NULL,
    origin VARCHAR(255),
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    UNIQUE KEY idx_push_subscriptions_endpoint (endpoint),
    KEY idx_push_subscriptions_user (user_id),
    CONSTRAINT fk_push_subscriptions_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS push_notifications (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    title VARCHAR(255) NOT NULL,
    body TEXT NOT NULL,
    coupon_code VARCHAR(191),
    status VARCHAR(32) DEFAULT 'pending',
    scheduled_at VARCHAR(64),
    sent_at VARCHAR(64),
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP())
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS card_reports (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    reporter_id VARCHAR(191) NOT NULL,
    channel_id VARCHAR(191) NOT NULL,
    reported_image_url TEXT NOT NULL,
    star INT DEFAULT 0,
    reason TEXT NOT NULL,
    status VARCHAR(32) DEFAULT 'pending',
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    KEY idx_card_reports_reporter (reporter_id),
    KEY idx_card_reports_channel (channel_id),
    CONSTRAINT fk_card_reports_reporter FOREIGN KEY(reporter_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_card_reports_channel FOREIGN KEY(channel_id) REFERENCES streamers(channel_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS streamer_registration_blocks (
    channel_id VARCHAR(191) PRIMARY KEY,
    reason TEXT NOT NULL,
    blocked_by VARCHAR(191),
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    KEY idx_streamer_registration_blocks_blocked_by (blocked_by),
    CONSTRAINT fk_streamer_registration_blocks_blocked_by FOREIGN KEY(blocked_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS notifications (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    user_id VARCHAR(191) NOT NULL,
    title VARCHAR(255) NOT NULL,
    body TEXT,
    link TEXT,
    group_key VARCHAR(191) NULL,
    is_read TINYINT DEFAULT 0,
    deleted_at VARCHAR(64),
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    KEY idx_notifications_user (user_id, is_read),
    KEY idx_notifications_group_key (user_id, group_key, deleted_at),
    UNIQUE KEY uniq_notifications_group_key (user_id, group_key),
    CONSTRAINT fk_notifications_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_cosmetics (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    user_id VARCHAR(191) NOT NULL,
    item_id BIGINT NOT NULL,
    quantity BIGINT DEFAULT 0,
    UNIQUE KEY idx_user_cosmetics_user_item_unique (user_id, item_id),
    KEY idx_user_cosmetics_item (item_id),
    CONSTRAINT fk_user_cosmetics_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_user_cosmetics_item FOREIGN KEY(item_id) REFERENCES shop_items(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS card_stickers (
    user_id VARCHAR(191) NOT NULL,
    item_id BIGINT NOT NULL,
    sticker_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    copy_no INTEGER NOT NULL CHECK (copy_no > 0),
    card_id BIGINT NOT NULL,
    layer INTEGER NOT NULL CHECK (layer BETWEEN 0 AND 23),
    x DOUBLE NOT NULL CHECK (x BETWEEN 0 AND 100),
    y DOUBLE NOT NULL CHECK (y BETWEEN 0 AND 100),
    size DOUBLE NOT NULL CHECK (size BETWEEN 6 AND 80),
    rotation DOUBLE NOT NULL CHECK (rotation BETWEEN -180 AND 180),
    PRIMARY KEY (user_id, item_id, sticker_id, copy_no),
    UNIQUE (card_id, layer),
    FOREIGN KEY (card_id) REFERENCES user_cards(id) ON DELETE CASCADE,
    FOREIGN KEY (item_id) REFERENCES shop_items(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS shop_purchases (
    user_id VARCHAR(191) NOT NULL,
    item_id BIGINT NOT NULL,
    count BIGINT DEFAULT 0,
    PRIMARY KEY(user_id, item_id),
    KEY idx_shop_purchases_item (item_id),
    CONSTRAINT fk_shop_purchases_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_shop_purchases_item FOREIGN KEY(item_id) REFERENCES shop_items(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_blocks (
    blocker_id VARCHAR(191) NOT NULL,
    blocked_id VARCHAR(191) NOT NULL,
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    PRIMARY KEY(blocker_id, blocked_id),
    KEY idx_user_blocks_blocked (blocked_id),
    CONSTRAINT fk_user_blocks_blocker FOREIGN KEY(blocker_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_user_blocks_blocked FOREIGN KEY(blocked_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS friend_requests (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    requester_id VARCHAR(191) NOT NULL,
    receiver_id VARCHAR(191) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'pending',
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    responded_at VARCHAR(64),
    KEY idx_friend_requests_requester (requester_id, status),
    KEY idx_friend_requests_receiver (receiver_id, status),
    KEY idx_friend_requests_pair_status (requester_id, receiver_id, status),
    CONSTRAINT fk_friend_requests_requester FOREIGN KEY(requester_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_friend_requests_receiver FOREIGN KEY(receiver_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS friendships (
    user_a_id VARCHAR(191) NOT NULL,
    user_b_id VARCHAR(191) NOT NULL,
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    PRIMARY KEY(user_a_id, user_b_id),
    KEY idx_friendships_user_b (user_b_id),
    CONSTRAINT fk_friendships_user_a FOREIGN KEY(user_a_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_friendships_user_b FOREIGN KEY(user_b_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_rooms (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    user_a_id VARCHAR(191) NOT NULL,
    user_b_id VARCHAR(191) NOT NULL,
    is_admin_room TINYINT DEFAULT 0,
    closed_at VARCHAR(64),
    closed_by_user_id VARCHAR(191),
    deleted_for_a TINYINT DEFAULT 0,
    deleted_for_b TINYINT DEFAULT 0,
    hidden_after_a VARCHAR(64),
    hidden_after_b VARCHAR(64),
    muted_for_a TINYINT DEFAULT 0,
    muted_for_b TINYINT DEFAULT 0,
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    updated_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    UNIQUE KEY idx_chat_rooms_pair (user_a_id, user_b_id),
    KEY idx_chat_rooms_user_a (user_a_id, deleted_for_a, updated_at),
    KEY idx_chat_rooms_user_b (user_b_id, deleted_for_b, updated_at),
    KEY idx_chat_rooms_closed_by (closed_by_user_id),
    CONSTRAINT fk_chat_rooms_user_a FOREIGN KEY(user_a_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_chat_rooms_user_b FOREIGN KEY(user_b_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_chat_rooms_closed_by FOREIGN KEY(closed_by_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_messages (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    room_id BIGINT NOT NULL,
    sender_id VARCHAR(191) NOT NULL,
    body TEXT NOT NULL,
    message_type VARCHAR(16) NOT NULL DEFAULT 'text',
    attachment_url VARCHAR(512),
    attachment_mime VARCHAR(64),
    attachment_size_bytes BIGINT,
    attachment_width INT,
    attachment_height INT,
    attachment_expires_at DATETIME,
    attachment_deleted_at DATETIME,
    link_preview_json JSON,
    read_at VARCHAR(64),
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    KEY idx_chat_messages_room_id (room_id, id),
    KEY idx_chat_messages_unread (room_id, sender_id, read_at),
    KEY idx_chat_messages_attachment_expiry (message_type, attachment_expires_at, attachment_deleted_at),
    KEY idx_chat_messages_sender_attachments (sender_id, message_type, attachment_deleted_at, attachment_expires_at),
    KEY idx_chat_messages_sender (sender_id),
    CONSTRAINT fk_chat_messages_room FOREIGN KEY(room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE,
    CONSTRAINT fk_chat_messages_sender FOREIGN KEY(sender_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS link_previews (
    url_hash CHAR(64) PRIMARY KEY,
    normalized_url TEXT NOT NULL,
    preview_json JSON,
    status VARCHAR(16) NOT NULL DEFAULT 'success',
    fetched_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL,
    KEY idx_link_previews_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS system_configs (
    `key` VARCHAR(191) PRIMARY KEY,
    value TEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS market_listings (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    seller_id VARCHAR(191) NOT NULL,
    user_card_id BIGINT NOT NULL,
    price BIGINT NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    listing_type VARCHAR(32) NOT NULL DEFAULT 'fixed',
    buy_now_price BIGINT,
    starting_bid BIGINT,
    current_bid BIGINT,
    current_bidder_id VARCHAR(191),
    auction_ends_at VARCHAR(64),
    bid_reserved BIGINT DEFAULT 0,
    buyer_id VARCHAR(191),
    fee BIGINT DEFAULT 0,
    fee_rate INT DEFAULT 5,
    settled_amount BIGINT DEFAULT 0,
    with_cosmetics TINYINT DEFAULT 0,
    seller_hidden_at VARCHAR(64),
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    updated_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    pending_user_card_id BIGINT,
    KEY idx_market_listings_status (status),
    KEY idx_market_listings_created (created_at),
    KEY idx_market_listings_sold_updated_card (status, updated_at, user_card_id, price),
    UNIQUE KEY idx_market_listings_pending_card (pending_user_card_id),
    KEY idx_market_listings_seller (seller_id),
    KEY idx_market_listings_seller_status_type (seller_id, status, listing_type),
    KEY idx_market_listings_card (user_card_id),
    KEY idx_market_listings_buyer (buyer_id),
    KEY idx_market_listings_buyer_status (buyer_id, status),
    KEY idx_market_listings_current_bidder (current_bidder_id),
    KEY idx_market_listings_status_type_auction_end (status, listing_type, auction_ends_at, id),
    CONSTRAINT fk_market_listings_seller FOREIGN KEY(seller_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_market_listings_card FOREIGN KEY(user_card_id) REFERENCES user_cards(id) ON DELETE CASCADE,
    CONSTRAINT fk_market_listings_current_bidder FOREIGN KEY(current_bidder_id) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT fk_market_listings_buyer FOREIGN KEY(buyer_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS market_bids (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    listing_id BIGINT NOT NULL,
    bidder_id VARCHAR(191) NOT NULL,
    amount BIGINT NOT NULL,
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    KEY idx_market_bids_listing (listing_id, amount),
    KEY idx_market_bids_bidder (bidder_id),
    CONSTRAINT fk_market_bids_listing FOREIGN KEY(listing_id) REFERENCES market_listings(id) ON DELETE CASCADE,
    CONSTRAINT fk_market_bids_bidder FOREIGN KEY(bidder_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS market_watches (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    user_id VARCHAR(191) NOT NULL,
    channel_id VARCHAR(191) NOT NULL,
    star INT,
    max_price BIGINT,
    created_at VARCHAR(64) DEFAULT (UTC_TIMESTAMP()),
    UNIQUE KEY idx_market_watches_user_card (user_id, channel_id, star),
    KEY idx_market_watches_card (channel_id, star),
    CONSTRAINT fk_market_watches_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_market_watches_channel FOREIGN KEY(channel_id) REFERENCES streamers(channel_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_minigame_tickets (
    user_id VARCHAR(191) PRIMARY KEY,
    current_tickets INT NOT NULL DEFAULT 5,
    bonus_tickets INT NOT NULL DEFAULT 0,
    last_charged_at VARCHAR(64) NOT NULL DEFAULT (UTC_TIMESTAMP()),
    updated_at VARCHAR(64) NOT NULL DEFAULT (UTC_TIMESTAMP()),
    CONSTRAINT fk_user_minigame_tickets_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS minigame_sessions (
    id VARCHAR(191) PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL,
    game_type VARCHAR(64) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'STARTED',
    target_data MEDIUMTEXT,
    ticket_spent_type VARCHAR(32) DEFAULT 'NONE',
    created_at VARCHAR(64) NOT NULL DEFAULT (UTC_TIMESTAMP()),
    completed_at VARCHAR(64),
    earned_points BIGINT DEFAULT 0,
    validation_version INT NOT NULL DEFAULT 0,
    progress_data MEDIUMTEXT NOT NULL DEFAULT ('{}'),
    progress_revision INT NOT NULL DEFAULT 0,
    expires_at VARCHAR(64),
    result_data MEDIUMTEXT,
    KEY idx_minigame_sessions_user (user_id),
    KEY idx_minigame_sessions_status_created (status, created_at, id),
    KEY idx_minigame_sessions_user_game_status_created (user_id, game_type, status, created_at),
    KEY idx_minigame_sessions_user_status_paid_created (user_id, status, ticket_spent_type, created_at),
    CONSTRAINT fk_minigame_sessions_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO system_configs (`key`, value) VALUES ('free_draw_interval', '24');
INSERT IGNORE INTO system_configs (`key`, value) VALUES ('free_draw_max_stack', '1');
INSERT IGNORE INTO system_configs (`key`, value) VALUES ('draw_cost', '10000');
INSERT IGNORE INTO system_configs (`key`, value) VALUES ('draw_target_value', '2500');
INSERT IGNORE INTO system_configs (`key`, value) VALUES ('minigame_ticket_charge_interval_minutes', '240');
INSERT IGNORE INTO system_configs (`key`, value) VALUES ('minigame_reward_config', '{"success_points":1000,"bonus_points":200}');
INSERT IGNORE INTO system_configs (`key`, value) VALUES ('market_listing_limit', '5');
INSERT IGNORE INTO system_configs (`key`, value) VALUES ('maintenance_active', 'false');
INSERT IGNORE INTO system_configs (`key`, value) VALUES ('maintenance_start_at', '');
INSERT IGNORE INTO system_configs (`key`, value) VALUES ('maintenance_end_at', '');

-- 사이트 인사이트: KST wall-clock 기준 원시 이벤트·세션·시간 롤업
CREATE TABLE IF NOT EXISTS analytics_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_type VARCHAR(32) NOT NULL,
  session_id VARCHAR(96) NOT NULL,
  user_id VARCHAR(191) NULL,
  ip_hash VARCHAR(64) NULL,
  path VARCHAR(384) NULL,
  route_group VARCHAR(80) NULL,
  device_type VARCHAR(32) NULL,
  browser_name VARCHAR(64) NULL,
  os_name VARCHAR(64) NULL,
  viewport_width INT NULL,
  viewport_height INT NULL,
  timezone VARCHAR(80) NULL,
  language VARCHAR(32) NULL,
  is_authenticated TINYINT NOT NULL DEFAULT 0,
  user_role VARCHAR(32) NULL,
  duration_seconds INT NULL,
  feature_name VARCHAR(96) NULL,
  feature_props_json TEXT NULL,
  referrer_host VARCHAR(191) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_analytics_events_created (created_at),
  KEY idx_analytics_events_type_created (event_type, created_at),
  KEY idx_analytics_events_path_created (path, created_at),
  KEY idx_analytics_events_session_created (session_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS analytics_sessions (
  session_id VARCHAR(96) PRIMARY KEY,
  user_id VARCHAR(191) NULL,
  ip_hash VARCHAR(64) NULL,
  first_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_path VARCHAR(384) NULL,
  route_group VARCHAR(80) NULL,
  device_type VARCHAR(32) NULL,
  browser_name VARCHAR(64) NULL,
  os_name VARCHAR(64) NULL,
  timezone VARCHAR(80) NULL,
  language VARCHAR(32) NULL,
  is_authenticated TINYINT NOT NULL DEFAULT 0,
  user_role VARCHAR(32) NULL,
  KEY idx_analytics_sessions_last_seen (last_seen_at),
  KEY idx_analytics_sessions_user_seen (user_id, last_seen_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS analytics_hourly_rollups (
  bucket_at DATETIME NOT NULL,
  dimension_type VARCHAR(32) NOT NULL,
  dimension_key VARCHAR(384) NOT NULL,
  page_views BIGINT NOT NULL DEFAULT 0,
  duration_total_seconds BIGINT NOT NULL DEFAULT 0,
  duration_samples BIGINT NOT NULL DEFAULT 0,
  heartbeats BIGINT NOT NULL DEFAULT 0,
  feature_events BIGINT NOT NULL DEFAULT 0,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (bucket_at, dimension_type, dimension_key),
  KEY idx_analytics_rollups_dimension_bucket (dimension_type, bucket_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET FOREIGN_KEY_CHECKS = 1;

CREATE TABLE IF NOT EXISTS sticker_contests (
    id VARCHAR(36) PRIMARY KEY,
    title VARCHAR(64) NOT NULL,
    description TEXT NOT NULL,
    submit_start BIGINT NOT NULL,
    submit_end BIGINT NOT NULL,
    pack_limit INTEGER NOT NULL,
    awards_json TEXT NOT NULL,
    vote_start BIGINT,
    vote_end BIGINT,
    vote_limit INTEGER,
    winners_json TEXT,
    published_at BIGINT,
    closed_at BIGINT,
    created_ms BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS sticker_contest_entries (
    id VARCHAR(36) PRIMARY KEY,
    contest_id VARCHAR(36) NOT NULL,
    user_id VARCHAR(191) NOT NULL,
    owner_key VARCHAR(64) NOT NULL,
    name VARCHAR(40) NOT NULL,
    description TEXT NOT NULL,
    stickers_json TEXT NOT NULL,
    sticker_count INTEGER NOT NULL,
    owns_rights INTEGER NOT NULL CHECK (owns_rights = 1),
    agrees_to_use INTEGER NOT NULL CHECK (agrees_to_use = 1),
    consent_version INTEGER NOT NULL,
    consented_at BIGINT NOT NULL,
    submitted_at BIGINT NOT NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'pending',
    reason TEXT NOT NULL,
    UNIQUE (contest_id, user_id),
    UNIQUE (contest_id, owner_key),
    FOREIGN KEY (contest_id) REFERENCES sticker_contests(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS sticker_contest_activity (
    contest_id VARCHAR(36) NOT NULL,
    entry_id VARCHAR(36) NOT NULL,
    user_id VARCHAR(191) NOT NULL,
    first_view BIGINT,
    revisited INTEGER NOT NULL DEFAULT 0,
    bookmarked INTEGER NOT NULL DEFAULT 0,
    voted_at BIGINT,
    emoji VARCHAR(64) COLLATE utf8mb4_bin,
    KEY idx_contest_participation (contest_id, user_id, voted_at),
    PRIMARY KEY (entry_id, user_id),
    FOREIGN KEY (entry_id) REFERENCES sticker_contest_entries(id) ON DELETE CASCADE,
    FOREIGN KEY (contest_id) REFERENCES sticker_contests(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

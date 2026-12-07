-- =========================================================================
-- NUTRIX — Cloudflare D1 (SQLite) Schema для режима «Семья» и телеметрии
-- Команда применения:
--   npx wrangler d1 execute nutrix-db --remote --file=./worker/schema.sql
-- =========================================================================

CREATE TABLE IF NOT EXISTS families (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    invite_code TEXT NOT NULL UNIQUE,
    owner_tg_id INTEGER NOT NULL,
    shared_slots_json TEXT NOT NULL DEFAULT '["dinner"]',
    coop_streak INTEGER NOT NULL DEFAULT 0,
    last_coop_date TEXT,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_families_invite ON families(invite_code);

CREATE TABLE IF NOT EXISTS family_members (
    family_id TEXT NOT NULL,
    tg_id INTEGER NOT NULL,
    first_name TEXT NOT NULL,
    username TEXT DEFAULT '',
    role TEXT NOT NULL DEFAULT 'member', -- 'owner' | 'member' | 'shopper_only'
    daily_kcal INTEGER NOT NULL DEFAULT 2000,
    meals_count INTEGER NOT NULL DEFAULT 4,
    preferences_text TEXT DEFAULT '',
    streak_days INTEGER NOT NULL DEFAULT 0,
    share_wins INTEGER NOT NULL DEFAULT 1,
    grocery_contrib_json TEXT DEFAULT '[]',
    in_store_since INTEGER DEFAULT 0,
    last_day_done_date TEXT DEFAULT '',
    joined_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (family_id, tg_id),
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_family_members_tg ON family_members(tg_id);

CREATE TABLE IF NOT EXISTS family_shared_meals (
    family_id TEXT NOT NULL,
    day_index INTEGER NOT NULL,
    slot_key TEXT NOT NULL,
    recipe_id TEXT NOT NULL,
    dish_title TEXT NOT NULL,
    cook_tg_id INTEGER,
    cook_name TEXT DEFAULT '',
    updated_by INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (family_id, day_index, slot_key),
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS family_eating_out (
    family_id TEXT NOT NULL,
    date_str TEXT NOT NULL,
    slot_key TEXT NOT NULL,
    tg_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (family_id, date_str, slot_key, tg_id),
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS family_dinner_votes (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    day_index INTEGER NOT NULL,
    slot_key TEXT NOT NULL DEFAULT 'dinner',
    status TEXT NOT NULL DEFAULT 'open', -- 'open' | 'applied'
    candidates_json TEXT NOT NULL,       -- [{ recipe_id, title_ru, kcal, time_min }]
    votes_json TEXT NOT NULL DEFAULT '{}', -- { "<tg_id>": { "<recipe_id>": 2|1|-1 } }
    created_by INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_votes_family ON family_dinner_votes(family_id, status);

CREATE TABLE IF NOT EXISTS family_grocery_checks (
    family_id TEXT NOT NULL,
    item_key TEXT NOT NULL,
    checked INTEGER NOT NULL DEFAULT 0,
    actor_tg_id INTEGER NOT NULL,
    actor_name TEXT DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (family_id, item_key),
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS family_grocery_urgent (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    name TEXT NOT NULL,
    note TEXT DEFAULT '',
    added_by_tg_id INTEGER NOT NULL,
    added_by_name TEXT NOT NULL,
    checked INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_urgent_family ON family_grocery_urgent(family_id, created_at);

CREATE TABLE IF NOT EXISTS family_achievement_pushes (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    actor_tg_id INTEGER NOT NULL,
    recipient_tg_id INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    date_str TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ach_limit ON family_achievement_pushes(recipient_tg_id, date_str);

CREATE TABLE IF NOT EXISTS telemetry_users (
    tg_id INTEGER PRIMARY KEY,
    platform TEXT DEFAULT 'web',
    db_count INTEGER DEFAULT 0,
    last_seen INTEGER NOT NULL
);

-- =========================================================================
-- NUTRIX v15 — AI-кэш, дневные квоты в D1 и умные уведомления Нико (Cron)
-- =========================================================================

CREATE TABLE IF NOT EXISTS ai_nutrition_cache (
    query_hash TEXT PRIMARY KEY,
    query_text TEXT NOT NULL,
    result_json TEXT NOT NULL,
    hits INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_usage_daily (
    user_key TEXT NOT NULL,
    date_str TEXT NOT NULL,
    req_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_key, date_str)
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_date ON ai_usage_daily(date_str);

CREATE TABLE IF NOT EXISTS user_push_prefs (
    tg_id INTEGER PRIMARY KEY,
    first_name TEXT DEFAULT '',
    tz_offset_min INTEGER NOT NULL DEFAULT 180,
    morning_enabled INTEGER NOT NULL DEFAULT 1,
    evening_enabled INTEGER NOT NULL DEFAULT 1,
    sunday_enabled INTEGER NOT NULL DEFAULT 1,
    daily_kcal INTEGER NOT NULL DEFAULT 2000,
    streak_days INTEGER NOT NULL DEFAULT 0,
    last_day_done_date TEXT DEFAULT '',
    last_morning_date TEXT DEFAULT '',
    last_evening_date TEXT DEFAULT '',
    last_sunday_date TEXT DEFAULT '',
    updated_at INTEGER NOT NULL
);


-- =========================================================================
-- NUTRIX v17 — Подписка NutriX PRO (Platega СБП + Telegram Stars + Семья -40%)
-- =========================================================================

CREATE TABLE IF NOT EXISTS user_subscriptions (
    tg_id INTEGER PRIMARY KEY,
    plan TEXT NOT NULL DEFAULT 'pro',
    pro_until INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'platega', -- 'platega' | 'stars'
    last_tx_id TEXT DEFAULT '',
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_transactions (
    id TEXT PRIMARY KEY,
    tg_id INTEGER NOT NULL,
    provider TEXT NOT NULL, -- 'platega' | 'stars'
    external_id TEXT DEFAULT '',
    amount_rub INTEGER NOT NULL DEFAULT 0,
    amount_stars INTEGER NOT NULL DEFAULT 0,
    discount_pct INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'confirmed' | 'failed'
    created_at INTEGER NOT NULL,
    confirmed_at INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_pay_tx_tg ON payment_transactions(tg_id, created_at);
CREATE INDEX IF NOT EXISTS idx_pay_tx_ext ON payment_transactions(external_id);

CREATE TABLE IF NOT EXISTS family_pro_discounts (
    tg_id INTEGER PRIMARY KEY,
    family_id TEXT NOT NULL,
    granted_by_tg_id INTEGER NOT NULL,
    granted_by_name TEXT NOT NULL DEFAULT 'Участник семьи',
    discount_pct INTEGER NOT NULL DEFAULT 40,
    expires_at INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    last_used_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_photo_usage (
    id TEXT PRIMARY KEY,
    tg_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_photo_usage_tg ON ai_photo_usage(tg_id, created_at);


-- =========================================================================
-- NUTRIX v1.0 — Каталог 6 500 брендовых продуктов РФ/СНГ, кафе и спортпита
-- Импорт сида: npx wrangler d1 execute nutrix-db --remote --file=./worker/catalog_seed.sql
-- =========================================================================

CREATE TABLE IF NOT EXISTS catalog_products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    brand TEXT DEFAULT '',
    category TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'retail', -- 'retail' | 'cafe' | 'sport'
    barcode TEXT DEFAULT '',
    serving_g INTEGER NOT NULL DEFAULT 100,
    price_rub INTEGER NOT NULL DEFAULT 0,
    kcal REAL NOT NULL DEFAULT 0,
    p REAL NOT NULL DEFAULT 0,
    f REAL NOT NULL DEFAULT 0,
    c REAL NOT NULL DEFAULT 0,
    fiber REAL NOT NULL DEFAULT 0,
    micro_json TEXT DEFAULT '[0,0,0,0,0]',
    diets_mask INTEGER NOT NULL DEFAULT 0,
    allergens_mask INTEGER NOT NULL DEFAULT 0,
    search_text TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cat_type ON catalog_products(type);
CREATE INDEX IF NOT EXISTS idx_cat_barcode ON catalog_products(barcode);


-- =========================================================================
-- NUTRIX v1.0 — Тикет-система бота «NutriX Поддержка»
-- =========================================================================

CREATE TABLE IF NOT EXISTS support_tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    user_tg_id INTEGER NOT NULL,
    user_name TEXT DEFAULT '',
    user_username TEXT DEFAULT '',
    topic TEXT DEFAULT 'Общий вопрос',
    status TEXT NOT NULL DEFAULT 'open', -- 'open' | 'closed'
    admin_msg_id INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_support_user ON support_tickets(user_tg_id, status);
CREATE INDEX IF NOT EXISTS idx_support_admin_msg ON support_tickets(admin_msg_id);

CREATE TABLE IF NOT EXISTS support_ticket_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL,
    sender_role TEXT NOT NULL, -- 'user' | 'admin'
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
);


-- =========================================================================
-- NUTRIX v1.0 — Комплаенс РФ (152-ФЗ аудит согласий, ЗоЗПП автопродление)
-- Примечание по 152-ФЗ ст. 18 ч. 5: при промышленной эксплуатации в РФ
-- первичная запись ПДн и таблица связки internal_uuid <-> tg_id должны
-- располагаться на сервере в РФ; edge-слой работает по обезличенному UUID.
-- =========================================================================

CREATE TABLE IF NOT EXISTS user_consents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,                  -- internal_uuid (обезличенный ключ)
    consent_type TEXT NOT NULL,             -- 'pd_processing' | 'offer' | 'marketing' | 'recurring_payment'
    document_version TEXT NOT NULL DEFAULT '1.0.0',
    accepted_at TEXT NOT NULL,              -- ISO-8601 UTC timestamp
    telegram_init_data_hash TEXT NOT NULL   -- SHA-256 доказательство факта акцепта
);

CREATE INDEX IF NOT EXISTS idx_consents_user ON user_consents(user_id, consent_type);

CREATE TABLE IF NOT EXISTS user_privacy_settings (
    tg_id INTEGER PRIMARY KEY,
    internal_uuid TEXT NOT NULL UNIQUE,
    marketing_consent INTEGER NOT NULL DEFAULT 0,
    receipt_email TEXT DEFAULT '',
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS subscription_renew_settings (
    tg_id INTEGER PRIMARY KEY,
    auto_renew INTEGER NOT NULL DEFAULT 1,
    payment_method_id TEXT DEFAULT '',
    updated_at INTEGER NOT NULL
);

-- Административный доступ PRO, отдельно от оплаченных периодов.
CREATE TABLE IF NOT EXISTS pro_access_overrides (
    tg_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    updated_at INTEGER NOT NULL, updated_by INTEGER NOT NULL
);

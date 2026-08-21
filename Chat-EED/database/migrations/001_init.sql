-- ============================================
-- CHAT EED — Schéma initial de base de données
-- PostgreSQL
-- ============================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- =============== USERS ===============
CREATE TABLE IF NOT EXISTS users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name       VARCHAR(120) NOT NULL,
    username        VARCHAR(32) UNIQUE NOT NULL,
    email           VARCHAR(255) UNIQUE NOT NULL,
    password_hash   VARCHAR(255),              -- NULL si connexion Google uniquement
    google_id       VARCHAR(255) UNIQUE,
    is_dev_seed     BOOLEAN DEFAULT FALSE,      -- marque les comptes de démonstration
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_users_username ON users (LOWER(username));
CREATE INDEX IF NOT EXISTS idx_users_email ON users (LOWER(email));

-- =============== PROFILES ===============
CREATE TABLE IF NOT EXISTS profiles (
    user_id             UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    avatar_url          TEXT,
    bio                 VARCHAR(280) DEFAULT '',
    status_message      VARCHAR(100) DEFAULT '',
    theme               VARCHAR(20) DEFAULT 'dark',      -- 'light' | 'dark' | 'chateed'
    show_last_seen      BOOLEAN DEFAULT TRUE,
    show_online_status  BOOLEAN DEFAULT TRUE,
    show_profile_photo  VARCHAR(20) DEFAULT 'everyone',  -- 'everyone' | 'nobody'
    notif_messages      BOOLEAN DEFAULT TRUE,
    notif_sound         BOOLEAN DEFAULT TRUE,
    notif_browser       BOOLEAN DEFAULT TRUE,
    last_seen_at        TIMESTAMPTZ,
    is_online           BOOLEAN DEFAULT FALSE,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =============== PASSWORD RESET TOKENS ===============
CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash  VARCHAR(255) NOT NULL,
    expires_at  TIMESTAMPTZ NOT NULL,
    used_at     TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_prt_user ON password_reset_tokens (user_id);

-- =============== SESSIONS (connect-pg-simple) ===============
CREATE TABLE IF NOT EXISTS sessions (
    sid     VARCHAR NOT NULL COLLATE "default" PRIMARY KEY,
    sess    JSON NOT NULL,
    expire  TIMESTAMP(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_expire ON sessions (expire);

-- =============== CONVERSATIONS ===============
-- Une conversation peut être 'direct' (2 membres) ou 'group'
CREATE TABLE IF NOT EXISTS conversations (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type          VARCHAR(10) NOT NULL CHECK (type IN ('direct', 'group')),
    created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_message_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS conversation_members (
    conversation_id  UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_admin         BOOLEAN DEFAULT FALSE,
    joined_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_read_at     TIMESTAMPTZ,
    is_archived      BOOLEAN DEFAULT FALSE,
    left_at          TIMESTAMPTZ,
    PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_conv_members_user ON conversation_members (user_id);

-- =============== GROUPS (métadonnées additionnelles pour conversations de type 'group') ===============
CREATE TABLE IF NOT EXISTS groups (
    conversation_id  UUID PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    name             VARCHAR(100) NOT NULL,
    description      VARCHAR(280) DEFAULT '',
    avatar_url       TEXT,
    created_by       UUID REFERENCES users(id) ON DELETE SET NULL
);

-- =============== MESSAGES ===============
CREATE TABLE IF NOT EXISTS messages (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id  UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    receiver_id      UUID REFERENCES users(id) ON DELETE SET NULL, -- NULL pour messages de groupe
    content          TEXT,
    message_type     VARCHAR(20) NOT NULL DEFAULT 'text', -- text | image | video | file | voice | system
    reply_to_id      UUID REFERENCES messages(id) ON DELETE SET NULL,
    status           VARCHAR(10) NOT NULL DEFAULT 'sent', -- sent | delivered | read
    is_edited        BOOLEAN DEFAULT FALSE,
    deleted_for_all  BOOLEAN DEFAULT FALSE,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages (sender_id);

-- suppression "pour soi" : par utilisateur
CREATE TABLE IF NOT EXISTS message_deletions (
    message_id  UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    deleted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (message_id, user_id)
);

CREATE TABLE IF NOT EXISTS message_attachments (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    message_id    UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    file_name     VARCHAR(255) NOT NULL,
    file_path     TEXT NOT NULL,
    mime_type     VARCHAR(120) NOT NULL,
    size_bytes    BIGINT NOT NULL,
    duration_sec  INTEGER,          -- pour messages vocaux / vidéos
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_attachments_message ON message_attachments (message_id);

-- =============== GROUP MEMBERS (rôles avancés) — vue logique sur conversation_members ===============
-- conversation_members.is_admin sert de flag admin pour les groupes.

-- =============== NOTIFICATIONS ===============
CREATE TABLE IF NOT EXISTS notifications (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type        VARCHAR(30) NOT NULL, -- new_message | added_to_group | mention | etc.
    payload     JSONB NOT NULL DEFAULT '{}',
    is_read     BOOLEAN DEFAULT FALSE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, is_read);

-- =============== BLOCKED USERS ===============
CREATE TABLE IF NOT EXISTS blocked_users (
    blocker_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (blocker_id, blocked_id)
);

-- Trigger générique pour updated_at
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_users_updated ON users;
CREATE TRIGGER trg_users_updated BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_messages_updated ON messages;
CREATE TRIGGER trg_messages_updated BEFORE UPDATE ON messages
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Stage 1: Google Auth & Multi-Device Cloud Sessions (OGame Nexus)
-- Additive migration: zero impact on existing Overwatch, Top/Flop, or Vault tables.

CREATE TABLE IF NOT EXISTS nexus_users (
  user_id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  name TEXT,
  picture TEXT,
  consent_version TEXT NOT NULL DEFAULT 'v1',
  consent_accepted_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nexus_sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  device_label TEXT NOT NULL,
  browser TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  FOREIGN KEY (user_id) REFERENCES nexus_users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS nexus_oauth_pending (
  state_id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  login_code TEXT UNIQUE,
  user_id TEXT,
  device_label TEXT,
  browser TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE IF NOT EXISTS nexus_linked_accounts (
  user_id TEXT NOT NULL,
  universe_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  player_name TEXT,
  sync_enabled INTEGER NOT NULL DEFAULT 1,
  linked_at INTEGER NOT NULL,
  last_synced_at INTEGER,
  PRIMARY KEY (user_id, universe_id, player_id),
  FOREIGN KEY (user_id) REFERENCES nexus_users(user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_nexus_sessions_user_id ON nexus_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_nexus_sessions_expires_at ON nexus_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_nexus_oauth_pending_login_code ON nexus_oauth_pending(login_code);
CREATE INDEX IF NOT EXISTS idx_nexus_oauth_pending_expires_at ON nexus_oauth_pending(expires_at);

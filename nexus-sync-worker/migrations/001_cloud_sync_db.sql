-- Dedicated D1 Database: nexus-cloud-sync-db (SYNC_DB)
-- Hot Append-Only Delta Log + Cold R2 Compaction Metadata

CREATE TABLE IF NOT EXISTS cloud_sync_accounts (
  user_id TEXT NOT NULL,
  universe_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  player_name TEXT,
  universe_name TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, universe_id, player_id)
);

CREATE TABLE IF NOT EXISTS cloud_sync_categories (
  user_id TEXT NOT NULL,
  universe_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  category TEXT NOT NULL,
  head_seq INTEGER NOT NULL DEFAULT 0,
  compacted_seq INTEGER NOT NULL DEFAULT 0,
  record_count INTEGER NOT NULL DEFAULT 0,
  secondary_count INTEGER NOT NULL DEFAULT 0,
  tertiary_count INTEGER NOT NULL DEFAULT 0,
  hot_delta_count INTEGER NOT NULL DEFAULT 0,
  hot_bytes INTEGER NOT NULL DEFAULT 0,
  snapshot_etag TEXT,
  snapshot_bytes INTEGER NOT NULL DEFAULT 0,
  max_record_ts INTEGER NOT NULL DEFAULT 0,
  last_push_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, universe_id, player_id, category)
);

CREATE TABLE IF NOT EXISTS cloud_sync_deltas (
  user_id TEXT NOT NULL,
  universe_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  category TEXT NOT NULL,
  seq INTEGER NOT NULL,
  payload_gz TEXT NOT NULL,
  record_count INTEGER NOT NULL,
  byte_size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, universe_id, player_id, category, seq)
);

CREATE TABLE IF NOT EXISTS cloud_sync_usage (
  user_id TEXT NOT NULL,
  day_key TEXT NOT NULL,
  push_count INTEGER NOT NULL DEFAULT 0,
  snapshot_pull_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day_key)
);

CREATE INDEX IF NOT EXISTS idx_sync_accounts_user ON cloud_sync_accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_sync_categories_user ON cloud_sync_categories(user_id);

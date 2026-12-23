-- Migration 003 (SYNC_DB / Cloud Sync database): E2EE v1 encrypted delta & snapshot columns
-- Existing v0 rows keep enc_version = 0 and continue working seamlessly during transition.

ALTER TABLE cloud_sync_deltas ADD COLUMN enc_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cloud_sync_deltas ADD COLUMN enc_iv TEXT;

ALTER TABLE cloud_sync_categories ADD COLUMN enc_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cloud_sync_categories ADD COLUMN snapshot_iv TEXT;

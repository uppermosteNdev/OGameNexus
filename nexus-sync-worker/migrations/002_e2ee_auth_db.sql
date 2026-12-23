-- Migration 002 (DB / Auth database): E2EE Vault Metadata & Google PII Minimization
-- Safe additive migration: existing v0 users keep encryption_version = 0 until upgrade.

ALTER TABLE nexus_users ADD COLUMN google_sub_hash TEXT;
ALTER TABLE nexus_users ADD COLUMN encryption_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE nexus_users ADD COLUMN vault_epoch INTEGER NOT NULL DEFAULT 1;
ALTER TABLE nexus_users ADD COLUMN wrapped_vmk TEXT;
ALTER TABLE nexus_users ADD COLUMN key_rotated_at INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS idx_nexus_users_google_sub_hash
  ON nexus_users(google_sub_hash)
  WHERE google_sub_hash IS NOT NULL;

-- Migration 002: Track daily R2 snapshot reads alongside pushes for read-abuse protection
ALTER TABLE cloud_sync_usage ADD COLUMN snapshot_pull_count INTEGER NOT NULL DEFAULT 0;

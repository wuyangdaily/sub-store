CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'file',
  source TEXT NOT NULL DEFAULT 'local',
  source_type TEXT NOT NULL DEFAULT '',
  source_name TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'config',
  url TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  process_json TEXT NOT NULL DEFAULT '[]',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Deleted files go to the recycle bin like other resources; widen its
-- resource_type check (SQLite cannot alter a CHECK in place).
CREATE TABLE recycle_bin_new (
  id TEXT PRIMARY KEY,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('source', 'collection', 'template', 'share', 'file')),
  resource_id TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  deleted_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO recycle_bin_new (id, resource_type, resource_id, snapshot_json, deleted_at)
SELECT id, resource_type, resource_id, snapshot_json, deleted_at FROM recycle_bin;

DROP TABLE recycle_bin;
ALTER TABLE recycle_bin_new RENAME TO recycle_bin;

CREATE INDEX IF NOT EXISTS idx_recycle_bin_deleted_at
ON recycle_bin(deleted_at DESC);

-- Official share management (B7) on the existing scoped-grant table:
-- toolbox grants and official shares are the same rows. Widen
-- resource_type to files and add the official share fields. The plain
-- token is stored for shares created from now on (the official page
-- lists/edits by token and builds the public URL from it); legacy
-- toolbox grants keep token NULL and are addressed by their grant id
-- in the official page. token_hash stays the download lookup key and
-- is no longer unique: the official model allows one custom token to
-- be reused for different resources (identity is type+name+token).
CREATE TABLE download_grants_new (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  token TEXT,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('source', 'collection', 'file')),
  resource_id TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  expires_at INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  display_name TEXT NOT NULL DEFAULT '',
  remark TEXT NOT NULL DEFAULT '',
  tag_json TEXT NOT NULL DEFAULT '[]',
  icon TEXT NOT NULL DEFAULT '',
  is_icon_color INTEGER,
  icon_fit TEXT NOT NULL DEFAULT '',
  age_public_key TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT '',
  expires_in TEXT NOT NULL DEFAULT '',
  expires_value TEXT NOT NULL DEFAULT '',
  expires_unit TEXT NOT NULL DEFAULT '',
  count_limit INTEGER,
  used_count INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO download_grants_new
  (id, token_hash, resource_type, resource_id, target, expires_at, enabled, created_at, updated_at)
SELECT id, token_hash, resource_type, resource_id, target, expires_at, enabled, created_at, updated_at
FROM download_grants;

DROP TABLE download_grants;
ALTER TABLE download_grants_new RENAME TO download_grants;

CREATE INDEX IF NOT EXISTS idx_download_grants_token_hash
ON download_grants(token_hash);

CREATE INDEX IF NOT EXISTS idx_download_grants_resource
ON download_grants(resource_type, resource_id);

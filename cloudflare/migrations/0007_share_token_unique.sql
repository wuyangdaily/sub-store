-- Share identity (resource_type + resource_id + token) becomes unique at
-- the database level, not just via the API's pre-check, so concurrent
-- creates cannot mint duplicate shares. The same custom token may still
-- be reused for different resources (official model).
--
-- Existing shares are unaffected: exact duplicate identity rows (only
-- reachable through the old race) collapse to the earliest row, so the
-- share link itself keeps working; and custom tokens shorter than the
-- new 8-character minimum are recorded in legacy_share_tokens so their
-- owners can still edit them (edit is delete + recreate with the same
-- token) instead of being locked out by the new minimum.
CREATE TABLE IF NOT EXISTS legacy_share_tokens (
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  PRIMARY KEY (resource_type, resource_id, token_hash)
);

INSERT OR IGNORE INTO legacy_share_tokens (resource_type, resource_id, token_hash)
SELECT resource_type, resource_id, token_hash
FROM download_grants
WHERE token IS NOT NULL AND length(token) < 8;

DELETE FROM download_grants
WHERE EXISTS (
  SELECT 1 FROM download_grants AS earlier
  WHERE earlier.resource_type = download_grants.resource_type
    AND earlier.resource_id = download_grants.resource_id
    AND earlier.token_hash = download_grants.token_hash
    AND (earlier.created_at < download_grants.created_at
      OR (earlier.created_at = download_grants.created_at AND earlier.id < download_grants.id))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_download_grants_identity_unique
ON download_grants(resource_type, resource_id, token_hash);

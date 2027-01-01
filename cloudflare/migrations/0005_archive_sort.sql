-- The archive page (/archives) is a second view over recycle_bin and lets
-- the user drag entries into a manual order. deleted_at stays the real
-- archive time, so the manual order lives in its own column: lower sorts
-- first, existing rows keep 0 and fall back to newest-first, and each new
-- archive inserts below the current minimum so it lands on top.
ALTER TABLE recycle_bin ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

BEGIN;
SET LOCAL search_path TO family_direct, pg_catalog, pg_temp;

-- Additive only. The previous Edge never reads these tables, so it keeps working
-- after this migration and after a function rollback.
CREATE TABLE IF NOT EXISTS family_direct.parent_credits (
  profile_id TEXT NOT NULL REFERENCES family_direct.profiles(id) ON DELETE CASCADE,
  credit_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  points BIGINT NOT NULL CHECK (points > 0),
  credited_at_utc TEXT NOT NULL,
  month TEXT NOT NULL,
  available_before BIGINT NOT NULL,
  available_after BIGINT NOT NULL,
  revision_before BIGINT NOT NULL,
  revision_after BIGINT NOT NULL,
  PRIMARY KEY (profile_id, credit_id)
);
CREATE INDEX IF NOT EXISTS parent_credits_revision ON family_direct.parent_credits(profile_id, revision_after);

CREATE TABLE IF NOT EXISTS family_direct.quota_resets (
  profile_id TEXT NOT NULL REFERENCES family_direct.profiles(id) ON DELETE CASCADE,
  reset_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  game TEXT NOT NULL,
  day TEXT NOT NULL,
  reset_at_utc TEXT NOT NULL,
  PRIMARY KEY (profile_id, reset_id)
);
CREATE INDEX IF NOT EXISTS quota_resets_day ON family_direct.quota_resets(profile_id, game, day);

CREATE TABLE IF NOT EXISTS family_direct.play_credit_rebases (
  profile_id TEXT NOT NULL REFERENCES family_direct.profiles(id) ON DELETE CASCADE,
  revision_after BIGINT NOT NULL,
  revision_before BIGINT NOT NULL,
  PRIMARY KEY (profile_id, revision_after)
);


REVOKE ALL ON family_direct.parent_credits, family_direct.quota_resets, family_direct.play_credit_rebases
  FROM PUBLIC, anon, authenticated, authenticator, service_role;
-- The game Edge reads credits/resets/rebases; parents write credits and resets.
GRANT SELECT ON family_direct.parent_credits, family_direct.quota_resets, family_direct.play_credit_rebases TO sudoku_family_edge;
GRANT SELECT, INSERT ON family_direct.parent_credits, family_direct.quota_resets TO sudoku_family_parent_edge;
GRANT SELECT, INSERT ON family_direct.play_credit_rebases TO sudoku_family_edge;

COMMIT;

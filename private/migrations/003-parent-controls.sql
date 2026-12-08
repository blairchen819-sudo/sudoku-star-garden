-- Parent-issued credits and per-game daily quota resets. Each request ID applies once.
CREATE TABLE IF NOT EXISTS parent_credits (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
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
CREATE INDEX IF NOT EXISTS parent_credits_revision ON parent_credits(profile_id, revision_after);

CREATE TABLE IF NOT EXISTS quota_resets (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  reset_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  game TEXT NOT NULL,
  day TEXT NOT NULL,
  reset_at_utc TEXT NOT NULL,
  PRIMARY KEY (profile_id, reset_id)
);
CREATE INDEX IF NOT EXISTS quota_resets_day ON quota_resets(profile_id, game, day);

CREATE TABLE IF NOT EXISTS play_credit_rebases (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  revision_after INTEGER NOT NULL,
  revision_before INTEGER NOT NULL,
  PRIMARY KEY (profile_id, revision_after)
);


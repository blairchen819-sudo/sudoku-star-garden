BEGIN;
SET LOCAL search_path TO family_direct, pg_catalog, pg_temp;

CREATE TABLE IF NOT EXISTS account_sessions (
  token_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS play_state (
  profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  revision BIGINT NOT NULL CHECK (revision > 0),
  snapshot TEXT NOT NULL,
  import_hash TEXT
);

CREATE TABLE IF NOT EXISTS play_operations (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  revision BIGINT NOT NULL,
  PRIMARY KEY (profile_id, operation_id)
);

-- Operational quota/synchronization records live independently of event retention.
CREATE TABLE IF NOT EXISTS play_rounds (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  round_id TEXT NOT NULL,
  game TEXT NOT NULL,
  day TEXT,
  started_at_utc TEXT,
  deadline_utc TEXT,
  imported INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (profile_id, round_id)
);
CREATE INDEX IF NOT EXISTS play_rounds_quota ON play_rounds(profile_id, game, day);

COMMIT;

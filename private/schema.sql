PRAGMA foreign_keys = ON;
PRAGMA secure_delete = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS retention_policy (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  approved_days INTEGER NOT NULL CHECK (approved_days BETWEEN 8 AND 365)
) STRICT;

CREATE TABLE IF NOT EXISTS families (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL REFERENCES families(id),
  consent INTEGER NOT NULL DEFAULT 0 CHECK (consent IN (0, 1)),
  epoch INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  family_id TEXT NOT NULL REFERENCES families(id),
  profile_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
  epoch INTEGER,
  expires_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS rounds (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  round_id TEXT NOT NULL,
  game TEXT NOT NULL,
  mode TEXT NOT NULL,
  started_at_utc TEXT NOT NULL,
  start_shanghai_date TEXT NOT NULL,
  deadline_utc TEXT,
  epoch INTEGER NOT NULL,
  PRIMARY KEY (profile_id, round_id)
) STRICT;
CREATE TABLE IF NOT EXISTS session_rounds (
  token_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  profile_id TEXT NOT NULL,
  round_id TEXT NOT NULL,
  PRIMARY KEY (token_hash, round_id),
  FOREIGN KEY (profile_id, round_id) REFERENCES rounds(profile_id, round_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS rounds_quota ON rounds(profile_id, game, start_shanghai_date);
CREATE TABLE IF NOT EXISTS events (
  profile_id TEXT NOT NULL,
  round_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  game TEXT NOT NULL,
  mode TEXT NOT NULL,
  phase TEXT NOT NULL,
  category TEXT NOT NULL,
  item_id TEXT,
  bank_version TEXT NOT NULL,
  difficulty TEXT,
  condition TEXT,
  presentation_order INTEGER,
  frozen_ref TEXT,
  occurred_at_utc TEXT,
  shanghai_date TEXT NOT NULL,
  received_at_utc TEXT NOT NULL,
  time_source TEXT NOT NULL,
  event_type TEXT NOT NULL,
  response TEXT,
  outcome TEXT,
  hint TEXT,
  feedback TEXT,
  end_reason TEXT,
  active_ms INTEGER,
  schema_version INTEGER NOT NULL,
  details TEXT,
  PRIMARY KEY (profile_id, event_id),
  UNIQUE (profile_id, round_id, seq),
  FOREIGN KEY (profile_id, round_id) REFERENCES rounds(profile_id, round_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS events_timeline ON events(profile_id, shanghai_date, occurred_at_utc);

CREATE TABLE IF NOT EXISTS game_limits (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  game TEXT NOT NULL,
  daily_limit INTEGER NOT NULL,
  observation_limit INTEGER NOT NULL,
  paused INTEGER NOT NULL,
  PRIMARY KEY (profile_id, game)
) STRICT;
CREATE TABLE IF NOT EXISTS observation_assignments (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  game TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  round_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  started_shanghai_date TEXT NOT NULL,
  condition TEXT NOT NULL,
  plan TEXT NOT NULL,
  PRIMARY KEY (profile_id, round_id),
  UNIQUE (profile_id, game, item_id)
) STRICT;

CREATE TABLE IF NOT EXISTS dino_observation_seen (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  signature TEXT NOT NULL,
  round_id TEXT NOT NULL,
  PRIMARY KEY (profile_id, signature)
) STRICT;

CREATE TABLE IF NOT EXISTS away_slots (
  slot_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL,
  game TEXT NOT NULL,
  day TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  ticket TEXT,
  UNIQUE(token_hash, game, day)
) STRICT;
CREATE INDEX IF NOT EXISTS away_slots_quota ON away_slots(profile_id, game, day, epoch);

CREATE TABLE IF NOT EXISTS paired_devices (
  token_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS revoked_devices (
  token_hash TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS account_sessions (
  token_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS play_state (
  profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision > 0),
  snapshot TEXT NOT NULL,
  import_hash TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS play_operations (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  revision INTEGER NOT NULL,
  PRIMARY KEY (profile_id, operation_id)
) STRICT;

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
) STRICT;
CREATE INDEX IF NOT EXISTS play_rounds_quota ON play_rounds(profile_id, game, day);

-- Parent-issued credits and per-game daily quota resets. Each request ID applies once.
CREATE TABLE IF NOT EXISTS parent_credits (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  credit_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  points INTEGER NOT NULL CHECK (points > 0),
  credited_at_utc TEXT NOT NULL,
  month TEXT NOT NULL,
  available_before INTEGER NOT NULL,
  available_after INTEGER NOT NULL,
  revision_before INTEGER NOT NULL,
  revision_after INTEGER NOT NULL,
  PRIMARY KEY (profile_id, credit_id)
) STRICT;
CREATE INDEX IF NOT EXISTS parent_credits_revision ON parent_credits(profile_id, revision_after);

CREATE TABLE IF NOT EXISTS quota_resets (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  reset_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  game TEXT NOT NULL,
  day TEXT NOT NULL,
  reset_at_utc TEXT NOT NULL,
  PRIMARY KEY (profile_id, reset_id)
) STRICT;
CREATE INDEX IF NOT EXISTS quota_resets_day ON quota_resets(profile_id, game, day);

CREATE TABLE IF NOT EXISTS play_credit_rebases (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  revision_after INTEGER NOT NULL,
  revision_before INTEGER NOT NULL,
  PRIMARY KEY (profile_id, revision_after)
) STRICT;


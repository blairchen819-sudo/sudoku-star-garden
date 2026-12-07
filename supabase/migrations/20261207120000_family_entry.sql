BEGIN;

-- One family digit code opens one game profile. Only a salted hash of
-- HMAC(SUDOKU_FAMILY_ENTRY_KEY, code) is stored; the row is written by
-- scripts/family-entry-code.mjs output through an operator SQL session.
-- The guard columns throttle guesses for every source together.
CREATE TABLE family_direct.family_entry (
  singleton integer PRIMARY KEY CHECK (singleton = 1),
  profile_id text NOT NULL REFERENCES family_direct.profiles(id) ON DELETE CASCADE,
  salt text NOT NULL CHECK (salt ~ '^[a-f0-9]{32}$'),
  code_hash text NOT NULL CHECK (code_hash ~ '^[a-f0-9]{128}$'),
  generation integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  enabled boolean NOT NULL DEFAULT true,
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  window_start text,
  window_failures integer NOT NULL DEFAULT 0 CHECK (window_failures >= 0),
  locked_until text
);

-- A code change bumps generation and closes every grant issued under the old code.
CREATE TABLE family_direct.family_entry_sessions (
  token_hash text PRIMARY KEY REFERENCES family_direct.account_sessions(token_hash) ON DELETE CASCADE,
  profile_id text NOT NULL REFERENCES family_direct.profiles(id) ON DELETE CASCADE,
  generation integer NOT NULL
);
CREATE INDEX family_entry_sessions_profile ON family_direct.family_entry_sessions(profile_id);

REVOKE ALL ON family_direct.family_entry, family_direct.family_entry_sessions
  FROM PUBLIC, anon, authenticated, authenticator, service_role;
GRANT SELECT ON family_direct.family_entry TO sudoku_family_edge;
GRANT UPDATE (failures, window_start, window_failures, locked_until) ON family_direct.family_entry TO sudoku_family_edge;
GRANT SELECT, INSERT ON family_direct.family_entry_sessions TO sudoku_family_edge;

COMMIT;

BEGIN;

-- Independent digit-code entry for selected family profiles only. Families without
-- a row keep the original email play login. Operator SQL writes the salted hash;
-- the Edge role may only read the row, update the guess guard, and register sessions.
CREATE TABLE family_direct.family_code_entries (
  public_id text PRIMARY KEY CHECK (public_id ~ '^[a-f0-9]{32}$'),
  profile_id text NOT NULL UNIQUE REFERENCES family_direct.profiles(id) ON DELETE CASCADE,
  salt text NOT NULL CHECK (salt ~ '^[a-f0-9]{32}$'),
  code_hash text NOT NULL CHECK (code_hash ~ '^[a-f0-9]{128}$'),
  generation integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  enabled boolean NOT NULL DEFAULT true,
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  window_start text,
  window_failures integer NOT NULL DEFAULT 0 CHECK (window_failures >= 0),
  locked_until text
);

CREATE TABLE family_direct.family_code_sessions (
  token_hash text PRIMARY KEY REFERENCES family_direct.account_sessions(token_hash) ON DELETE CASCADE,
  profile_id text NOT NULL REFERENCES family_direct.profiles(id) ON DELETE CASCADE,
  generation integer NOT NULL
);
CREATE INDEX family_code_sessions_profile ON family_direct.family_code_sessions(profile_id);

REVOKE ALL ON family_direct.family_code_entries, family_direct.family_code_sessions
  FROM PUBLIC, anon, authenticated, authenticator, service_role;
GRANT SELECT ON family_direct.family_code_entries TO sudoku_family_edge;
GRANT UPDATE (failures, window_start, window_failures, locked_until) ON family_direct.family_code_entries
  TO sudoku_family_edge;
GRANT SELECT, INSERT ON family_direct.family_code_sessions TO sudoku_family_edge;

COMMIT;

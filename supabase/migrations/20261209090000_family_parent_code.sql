BEGIN;

-- Independent parent digit codes for lobby settings (separate from family play entry
-- and from email parent login). Operator SQL writes the salted hash; Edge roles only
-- manage the guess guard and short-lived parent tickets.
CREATE TABLE family_direct.family_parent_codes (
  family_id text PRIMARY KEY REFERENCES family_direct.families(id) ON DELETE CASCADE,
  salt text NOT NULL CHECK (salt ~ '^[a-f0-9]{32}$'),
  code_hash text NOT NULL CHECK (code_hash ~ '^[a-f0-9]{128}$'),
  generation integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  enabled boolean NOT NULL DEFAULT true,
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  window_start text,
  window_failures integer NOT NULL DEFAULT 0 CHECK (window_failures >= 0),
  locked_until text
);

CREATE TABLE family_direct.family_parent_sessions (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  family_id text NOT NULL REFERENCES family_direct.families(id) ON DELETE CASCADE,
  profile_id text NOT NULL REFERENCES family_direct.profiles(id) ON DELETE CASCADE,
  generation integer NOT NULL,
  expires_at text NOT NULL
);
CREATE INDEX family_parent_sessions_family ON family_direct.family_parent_sessions(family_id);

REVOKE ALL ON family_direct.family_parent_codes, family_direct.family_parent_sessions
  FROM PUBLIC, anon, authenticated, authenticator, service_role;

-- Game Edge opens the gate from a play grant and registers the ticket.
GRANT SELECT ON family_direct.family_parent_codes TO sudoku_family_edge;
GRANT UPDATE (failures, window_start, window_failures, locked_until) ON family_direct.family_parent_codes
  TO sudoku_family_edge;
GRANT SELECT, INSERT ON family_direct.family_parent_sessions TO sudoku_family_edge;

-- Parent Edge accepts the digit ticket for settings writes and can clear locks.
GRANT SELECT ON family_direct.family_parent_codes TO sudoku_family_parent_edge;
GRANT UPDATE (failures, window_start, window_failures, locked_until) ON family_direct.family_parent_codes
  TO sudoku_family_parent_edge;
GRANT SELECT ON family_direct.family_parent_sessions TO sudoku_family_parent_edge;

COMMIT;

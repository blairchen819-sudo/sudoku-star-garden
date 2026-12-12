BEGIN;

CREATE TABLE family_direct.game_accounts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  profile_id text UNIQUE NOT NULL REFERENCES family_direct.profiles(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false
);

-- Existing grants have no corresponding row and cannot be used on the public Edge.
CREATE TABLE family_direct.public_game_sessions (
  token_hash text PRIMARY KEY REFERENCES family_direct.account_sessions(token_hash) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES family_direct.game_accounts(user_id) ON DELETE CASCADE
);
CREATE INDEX public_game_sessions_user ON family_direct.public_game_sessions(user_id);

-- Expose only active game bindings to the public application role. Even an
-- erroneous dual assignment cannot turn a parent credential into a game grant.
CREATE VIEW family_direct.public_game_accounts WITH (security_barrier = true) AS
  SELECT g.user_id, g.profile_id, p.family_id
  FROM family_direct.game_accounts g JOIN family_direct.profiles p ON p.id = g.profile_id
  WHERE g.enabled AND NOT EXISTS (SELECT 1 FROM family_direct.parent_accounts a WHERE a.user_id = g.user_id);

CREATE ROLE sudoku_family_lan NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA family_direct FROM PUBLIC, anon, authenticated, authenticator, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA family_direct FROM PUBLIC, anon, authenticated, authenticator, service_role, sudoku_family_edge;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA family_direct FROM PUBLIC, anon, authenticated, authenticator, service_role, sudoku_family_edge;
REVOKE ALL ON ALL ROUTINES IN SCHEMA family_direct FROM PUBLIC, anon, authenticated, authenticator, service_role, sudoku_family_edge;

GRANT USAGE ON SCHEMA family_direct TO sudoku_family_edge, sudoku_family_lan;
GRANT SELECT ON family_direct.profiles, family_direct.retention_policy, family_direct.game_limits,
  family_direct.away_slots, family_direct.public_game_accounts TO sudoku_family_edge;
GRANT SELECT, INSERT ON family_direct.sessions, family_direct.account_sessions, family_direct.public_game_sessions,
  family_direct.rounds, family_direct.session_rounds, family_direct.events, family_direct.observation_assignments,
  family_direct.dino_observation_seen, family_direct.play_operations, family_direct.play_rounds TO sudoku_family_edge;
GRANT SELECT, INSERT, UPDATE ON family_direct.play_state TO sudoku_family_edge;

GRANT SELECT ON family_direct.parent_accounts, family_direct.sessions, family_direct.rounds, family_direct.events,
  family_direct.retention_policy, family_direct.away_slots, family_direct.observation_assignments TO sudoku_family_lan;
GRANT SELECT, UPDATE, DELETE ON family_direct.profiles TO sudoku_family_lan;
GRANT SELECT, UPDATE (enabled) ON family_direct.game_accounts TO sudoku_family_lan;
GRANT SELECT, INSERT ON family_direct.play_rounds TO sudoku_family_lan;
GRANT SELECT, INSERT, UPDATE ON family_direct.play_state, family_direct.game_limits TO sudoku_family_lan;

COMMIT;

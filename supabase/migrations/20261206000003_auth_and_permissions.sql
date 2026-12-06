BEGIN;
CREATE TABLE family_direct.parent_accounts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  family_id text NOT NULL REFERENCES family_direct.families(id)
);

-- The credential is provisioned separately in the existing project.
CREATE ROLE sudoku_family_edge NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA family_direct FROM PUBLIC, anon, authenticated, authenticator, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA family_direct FROM PUBLIC, anon, authenticated, authenticator, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA family_direct FROM PUBLIC, anon, authenticated, authenticator, service_role;
REVOKE ALL ON ALL ROUTINES IN SCHEMA family_direct FROM PUBLIC, anon, authenticated, authenticator, service_role;
GRANT USAGE ON SCHEMA family_direct TO sudoku_family_edge;
GRANT SELECT ON family_direct.parent_accounts, family_direct.retention_policy TO sudoku_family_edge;
GRANT SELECT, INSERT, UPDATE ON family_direct.play_state, family_direct.game_limits TO sudoku_family_edge;
GRANT SELECT, UPDATE, DELETE ON family_direct.profiles TO sudoku_family_edge;
GRANT SELECT, INSERT, DELETE ON family_direct.sessions, family_direct.rounds TO sudoku_family_edge;
GRANT SELECT, INSERT ON family_direct.account_sessions, family_direct.play_operations, family_direct.play_rounds,
  family_direct.session_rounds, family_direct.events, family_direct.observation_assignments,
  family_direct.dino_observation_seen TO sudoku_family_edge;
GRANT SELECT, DELETE ON family_direct.away_slots, family_direct.revoked_devices TO sudoku_family_edge;
GRANT SELECT ON family_direct.paired_devices TO sudoku_family_edge;
COMMIT;

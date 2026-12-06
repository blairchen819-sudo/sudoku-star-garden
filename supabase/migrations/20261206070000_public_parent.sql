BEGIN;

-- Keep the 00005 legacy role untouched during cutover. The new login has
-- no memberships and never shares the game Edge connection or credentials.
CREATE ROLE sudoku_family_parent_edge NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

CREATE VIEW family_direct.public_parent_accounts WITH (security_barrier = true) AS
  SELECT p.user_id, p.family_id
  FROM family_direct.parent_accounts p
  WHERE NOT EXISTS (SELECT 1 FROM family_direct.game_accounts g WHERE g.user_id = p.user_id);

REVOKE ALL ON family_direct.public_parent_accounts FROM PUBLIC, anon, authenticated, authenticator, service_role;
GRANT USAGE ON SCHEMA family_direct TO sudoku_family_parent_edge;
GRANT SELECT ON family_direct.public_parent_accounts, family_direct.rounds, family_direct.events,
  family_direct.retention_policy, family_direct.away_slots, family_direct.observation_assignments TO sudoku_family_parent_edge;
GRANT SELECT (profile_id, token_hash) ON family_direct.sessions TO sudoku_family_parent_edge;
GRANT SELECT, DELETE ON family_direct.profiles TO sudoku_family_parent_edge;
GRANT UPDATE (consent, epoch) ON family_direct.profiles TO sudoku_family_parent_edge;
GRANT SELECT (profile_id, enabled), UPDATE (enabled) ON family_direct.game_accounts TO sudoku_family_parent_edge;
GRANT SELECT, INSERT ON family_direct.play_rounds TO sudoku_family_parent_edge;
GRANT SELECT, INSERT, UPDATE ON family_direct.play_state, family_direct.game_limits TO sudoku_family_parent_edge;

COMMIT;

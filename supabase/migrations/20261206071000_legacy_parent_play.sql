BEGIN;

-- v4 authorized play through family membership. Track later opt-outs
-- independently of observation consent and optional game account bindings.
ALTER TABLE family_direct.profiles ADD COLUMN parent_play_enabled boolean NOT NULL DEFAULT true;
GRANT UPDATE (parent_play_enabled) ON family_direct.profiles TO sudoku_family_parent_edge;

CREATE TABLE family_direct.parent_play_sessions (
  token_hash text PRIMARY KEY REFERENCES family_direct.account_sessions(token_hash) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES family_direct.parent_accounts(user_id) ON DELETE CASCADE
);

CREATE VIEW family_direct.active_parent_play_sessions WITH (security_barrier = true) AS
  SELECT b.token_hash
  FROM family_direct.parent_play_sessions b
  JOIN family_direct.sessions s USING (token_hash)
  JOIN family_direct.public_parent_accounts a ON a.user_id = b.user_id AND a.family_id = s.family_id
  JOIN family_direct.profiles p ON p.id = s.profile_id AND p.family_id = s.family_id
  WHERE p.parent_play_enabled AND p.epoch = s.epoch;

CREATE FUNCTION family_direct.issue_parent_play(p_user uuid, p_profile text, p_hash text)
RETURNS TABLE (expires_at text, epoch integer, consent integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  profile family_direct.profiles%ROWTYPE;
  expiry text;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sudoku-private-store:family_direct', 0));
  SELECT p.* INTO profile
  FROM family_direct.profiles p
  JOIN family_direct.public_parent_accounts a USING (family_id)
  WHERE a.user_id = p_user AND p.id = p_profile AND p.parent_play_enabled;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  expiry := to_char((clock_timestamp() + interval '1 hour') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  INSERT INTO family_direct.sessions (token_hash, family_id, profile_id, epoch, expires_at)
  VALUES (p_hash, profile.family_id, profile.id, profile.epoch, expiry);
  INSERT INTO family_direct.account_sessions (token_hash) VALUES (p_hash);
  INSERT INTO family_direct.parent_play_sessions (token_hash, user_id) VALUES (p_hash, p_user);
  RETURN QUERY SELECT expiry, profile.epoch, profile.consent;
END;
$$;

REVOKE ALL ON family_direct.parent_play_sessions, family_direct.active_parent_play_sessions
  FROM PUBLIC, anon, authenticated, authenticator, service_role;
REVOKE ALL ON FUNCTION family_direct.issue_parent_play(uuid, text, text)
  FROM PUBLIC, anon, authenticated, authenticator, service_role;
GRANT SELECT ON family_direct.active_parent_play_sessions TO sudoku_family_edge;
GRANT EXECUTE ON FUNCTION family_direct.issue_parent_play(uuid, text, text) TO sudoku_family_parent_edge;

COMMIT;

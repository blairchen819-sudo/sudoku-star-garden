BEGIN;

CREATE INDEX IF NOT EXISTS rounds_retention ON family_direct.rounds (started_at_utc);

CREATE OR REPLACE FUNCTION family_direct.prune_expired_family_data()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  days integer;
  cutoff text;
  deleted_rounds bigint;
BEGIN
  -- Use the same transaction lock as the Edge store. Fail visibly if busy,
  -- so a contended run cannot look like a successful cleanup.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('sudoku-private-store:family_direct', 0)) THEN
    RAISE EXCEPTION 'Family retention lock unavailable' USING ERRCODE = '55P03';
  END IF;

  SELECT approved_days INTO days FROM family_direct.retention_policy WHERE singleton = 1;
  IF days IS NULL THEN
    RETURN 0;
  END IF;

  -- Match the store's UTC millisecond strings, strict cutoff, and 24-hour days.
  cutoff := to_char((clock_timestamp() - make_interval(secs => days * 86400)) AT TIME ZONE 'UTC',
    'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  DELETE FROM family_direct.rounds WHERE started_at_utc < cutoff;
  GET DIAGNOSTICS deleted_rounds = ROW_COUNT;
  RETURN deleted_rounds;
END;
$$;

REVOKE ALL ON FUNCTION family_direct.prune_expired_family_data()
  FROM PUBLIC, anon, authenticated, authenticator, service_role, sudoku_family_edge;

COMMIT;

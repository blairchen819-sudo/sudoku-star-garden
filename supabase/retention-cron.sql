BEGIN;

-- Run as the function owner after enabling Supabase Cron (pg_cron).
-- A named pg_cron job is an upsert for the same owner.
DO $$
DECLARE
  prune_owner name;
BEGIN
  SELECT pg_get_userbyid(proowner) INTO STRICT prune_owner FROM pg_catalog.pg_proc
    WHERE oid = 'family_direct.prune_expired_family_data()'::regprocedure;
  IF current_user <> prune_owner THEN
    RAISE EXCEPTION 'Use the family retention function owner to schedule its job';
  END IF;
END;
$$;

SELECT cron.schedule(
  'sudoku-family-retention',
  '17 * * * *',
  $job$SET statement_timeout = '5min';
SET lock_timeout = '3s';
SELECT family_direct.prune_expired_family_data();$job$
);

COMMIT;

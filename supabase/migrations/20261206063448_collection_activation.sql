BEGIN;

-- NULL is the shared off switch. A new activation must be mirrored in the
-- server environments and requires a new explicit opt-in for each profile.
ALTER TABLE family_direct.retention_policy ADD COLUMN collection_activation uuid;

CREATE FUNCTION family_direct.lock_collection_policy() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('sudoku-private-store:family_direct', 0));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION family_direct.lock_collection_policy() FROM PUBLIC;
CREATE TRIGGER collection_policy_lock
BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON family_direct.retention_policy
FOR EACH STATEMENT EXECUTE FUNCTION family_direct.lock_collection_policy();

CREATE FUNCTION family_direct.invalidate_collection_consent() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (OLD.approved_days, OLD.collection_activation)
       IS NOT DISTINCT FROM (NEW.approved_days, NEW.collection_activation) THEN
      RETURN NULL;
    END IF;
  END IF;
  UPDATE family_direct.profiles SET consent = 0, epoch = epoch + 1 WHERE consent <> 0;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION family_direct.invalidate_collection_consent() FROM PUBLIC;
CREATE TRIGGER collection_policy_changed
AFTER INSERT OR UPDATE OR DELETE ON family_direct.retention_policy
FOR EACH ROW EXECUTE FUNCTION family_direct.invalidate_collection_consent();
CREATE TRIGGER collection_policy_truncated
AFTER TRUNCATE ON family_direct.retention_policy
FOR EACH STATEMENT EXECUTE FUNCTION family_direct.invalidate_collection_consent();

-- The old consent did not cover a hosted activation. Fence all old collecting
-- grants, while leaving minimum play state and previously stored events intact.
UPDATE family_direct.profiles SET consent = 0, epoch = epoch + 1 WHERE consent <> 0;

COMMIT;

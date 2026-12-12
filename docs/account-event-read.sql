-- Replace values in filters with the authorized profile and inclusive Shanghai
-- dates. Null game/mode/version/condition selects all values for that dimension.
-- Run only as the authorized database reader in the Supabase SQL editor.
BEGIN READ ONLY;
WITH filters AS (
  SELECT 'REPLACE_WITH_AUTHORIZED_PROFILE_ID'::text AS profile_id,
         '2026-12-05'::text AS start_day, '2026-12-06'::text AS end_day,
         NULL::text AS game, NULL::text AS mode, NULL::text AS bank_version, NULL::text AS condition,
         NULL::integer AS schema_version
)
SELECT e.shanghai_date, r.start_shanghai_date, e.game, CASE WHEN e.mode = 'practice' THEN 'play' ELSE e.mode END AS mode, e.phase, e.category,
       e.bank_version, e.schema_version, e.condition, e.difficulty, e.round_id,
       e.seq, e.event_type, e.item_id, e.presentation_order, e.frozen_ref,
       e.occurred_at_utc, e.received_at_utc, e.time_source,
       e.response::jsonb, e.outcome, e.hint::jsonb, e.feedback::jsonb,
       e.end_reason, e.active_ms, e.details::jsonb
FROM family_direct.events e
JOIN family_direct.rounds r USING (profile_id, round_id)
JOIN filters f ON e.profile_id = f.profile_id
WHERE e.shanghai_date BETWEEN f.start_day AND f.end_day
  AND (f.mode IS NULL OR e.mode = f.mode OR (f.mode = 'play' AND e.mode = 'practice'))
  AND (f.game IS NULL OR e.game = f.game)
  AND (f.bank_version IS NULL OR e.bank_version = f.bank_version)
  AND (f.condition IS NULL OR e.condition = f.condition)
  AND (f.schema_version IS NULL OR e.schema_version = f.schema_version)
ORDER BY e.shanghai_date, e.round_id, e.seq
LIMIT 1000;
ROLLBACK;

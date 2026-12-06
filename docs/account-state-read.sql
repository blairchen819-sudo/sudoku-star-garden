-- Replace both profile placeholders with the same authorized profile ID.
-- Dates are inclusive Shanghai days for openings. NULL game selects all games.
-- The sync state is the latest saved archive and has no day or game filter.
-- To verify ownership, look up the profile ID in family_direct.profiles.
-- Do not include parent or game account identifiers in the output.
BEGIN READ ONLY;

WITH filters AS (
  SELECT 'REPLACE_WITH_AUTHORIZED_PROFILE_ID'::text AS profile_id,
         '2026-12-05'::text AS start_day, '2026-12-06'::text AS end_day,
         NULL::text AS game
)
SELECT r.profile_id, r.round_id, r.game, r.day, r.started_at_utc, r.deadline_utc, r.imported
FROM family_direct.play_rounds r
JOIN filters f ON r.profile_id = f.profile_id
WHERE r.day BETWEEN f.start_day AND f.end_day
  AND (f.game IS NULL OR r.game = f.game)
ORDER BY r.day, r.started_at_utc, r.round_id
LIMIT 1000;

SELECT s.profile_id, s.revision, s.import_hash, length(s.snapshot) AS snapshot_length,
       s.snapshot::jsonb ->> 'score' AS score,
       s.snapshot::jsonb ->> 'version' AS save_version
FROM family_direct.play_state s
WHERE s.profile_id = 'REPLACE_WITH_AUTHORIZED_PROFILE_ID';

-- Optional. Contains the full family play archive. Run only when needed.
-- SELECT profile_id, revision, snapshot
-- FROM family_direct.play_state
-- WHERE profile_id = 'REPLACE_WITH_AUTHORIZED_PROFILE_ID';

ROLLBACK;

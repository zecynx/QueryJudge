-- Backfill: concurrent recovery retries could write exact duplicate
-- resample_records rows. resample_records has no assignment_id, so associating
-- a record with a particular duplicate judgment/assignment is inherently
-- ambiguous. Merge only rows identical on every available grading key
-- (pair_id, created_at, original_grade, regrade), retaining the lowest id;
-- legitimate re-resample history with a different timestamp is left untouched.
-- The CTE is replay-safe because exact duplicates are gone after the first pass.
WITH ranked_records AS (
  SELECT `id`, ROW_NUMBER() OVER (
    PARTITION BY `pair_id`, `created_at`, `original_grade`, `regrade`
    ORDER BY `id` ASC
  ) AS `row_num`
  FROM `resample_records`
)
DELETE FROM `resample_records`
WHERE `id` IN (SELECT `id` FROM ranked_records WHERE `row_num` > 1);--> statement-breakpoint
-- Keep the latest judgment (created_at DESC, id DESC) for each duplicated
-- assignment, matching the read-side latest-wins fallback. This is deterministic
-- even when a retry batch shares one timestamp.
DELETE FROM `judgments`
WHERE `source` = 'resample' AND `assignment_id` IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM `judgments` newer
    WHERE newer.`assignment_id` = `judgments`.`assignment_id`
      AND newer.`source` = 'resample'
      AND (
        newer.`created_at` > `judgments`.`created_at`
        OR (newer.`created_at` = `judgments`.`created_at` AND newer.`id` > `judgments`.`id`)
      )
  );--> statement-breakpoint
CREATE UNIQUE INDEX `judgments_assignment_id_resample_unique` ON `judgments` (`assignment_id`) WHERE source = 'resample' AND assignment_id IS NOT NULL;

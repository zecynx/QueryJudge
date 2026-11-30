-- Backfill: concurrent recovery retries could commit one judgment and one
-- resample_records row per attempt. resample_records has no assignment_id, so
-- pair_id + created_at + regrade are the only legacy fields that correlate the
-- two writes from the same batch. Restrict cleanup to duplicate-assignment
-- groups and those matching records; unrelated re-resamples must survive.
-- Keep the record corresponding to the retained judgment first, then use
-- created_at + id for deterministic ties. The CTE is replay-safe: after the
-- judgment cleanup below, duplicate_assignments is empty on a second pass.
WITH duplicate_assignments AS (
  SELECT `assignment_id`
  FROM `judgments`
  WHERE `source` = 'resample' AND `assignment_id` IS NOT NULL
  GROUP BY `assignment_id`
  HAVING COUNT(*) > 1
), ranked_records AS (
  SELECT `id`, ROW_NUMBER() OVER (
    PARTITION BY `assignment_id`
    ORDER BY `matches_kept_judgment` DESC, `created_at` ASC, `id` ASC
  ) AS `row_num`
  FROM (
    SELECT DISTINCT
      record.`id`,
      duplicate.`assignment_id`,
      record.`created_at`,
      CASE
        WHEN record.`created_at` = kept.`created_at`
          AND record.`regrade` = kept.`grade`
        THEN 1
        ELSE 0
      END AS `matches_kept_judgment`
    FROM `resample_records` record
    JOIN `judgments` duplicate
      ON duplicate.`pair_id` = record.`pair_id`
      AND duplicate.`source` = 'resample'
      AND duplicate.`assignment_id` IS NOT NULL
      AND duplicate.`created_at` = record.`created_at`
      AND duplicate.`grade` = record.`regrade`
    JOIN duplicate_assignments groups
      ON groups.`assignment_id` = duplicate.`assignment_id`
    JOIN `judgments` kept
      ON kept.`assignment_id` = duplicate.`assignment_id`
      AND kept.`source` = 'resample'
      AND NOT EXISTS (
        SELECT 1 FROM `judgments` older
        WHERE older.`assignment_id` = kept.`assignment_id`
          AND older.`source` = 'resample'
          AND (
            older.`created_at` < kept.`created_at`
            OR (older.`created_at` = kept.`created_at` AND older.`id` < kept.`id`)
          )
      )
  ) candidates
)
DELETE FROM `resample_records`
WHERE `id` IN (SELECT `id` FROM ranked_records WHERE `row_num` > 1);--> statement-breakpoint
-- Keep the earliest judgment (created_at, then id) for each duplicated
-- assignment. This is deterministic even when a batch shares one timestamp.
DELETE FROM `judgments`
WHERE `source` = 'resample' AND `assignment_id` IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM `judgments` older
    WHERE older.`assignment_id` = `judgments`.`assignment_id`
      AND older.`source` = 'resample'
      AND (
        older.`created_at` < `judgments`.`created_at`
        OR (older.`created_at` = `judgments`.`created_at` AND older.`id` < `judgments`.`id`)
      )
  );--> statement-breakpoint
CREATE UNIQUE INDEX `judgments_assignment_id_resample_unique` ON `judgments` (`assignment_id`) WHERE source = 'resample' AND assignment_id IS NOT NULL;

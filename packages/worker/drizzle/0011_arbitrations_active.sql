ALTER TABLE `arbitrations` ADD `active` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- Backfill: the new column defaults every existing row to active = 1, which
-- would violate the partial unique index for any pair that already has
-- multiple rulings (a past concurrent-submit race or a re-arbitration after
-- a resample overturn). A pair currently awaiting re-arbitration has no
-- current ruling: all of its existing rows are history and must be closed so
-- the next submission can create the sole active row.
UPDATE `arbitrations` SET `active` = 0
WHERE `pair_id` IN (SELECT `id` FROM `pairs` WHERE `status` = 'arbitration');--> statement-breakpoint
-- For finalized pairs, keep only the latest ruling active and close the older
-- ones before building the index.
UPDATE `arbitrations` SET `active` = 0
WHERE EXISTS (
  SELECT 1 FROM `arbitrations` newer
  WHERE newer.`pair_id` = `arbitrations`.`pair_id`
    AND (
      newer.`created_at` > `arbitrations`.`created_at`
      OR (newer.`created_at` = `arbitrations`.`created_at` AND newer.`id` > `arbitrations`.`id`)
    )
);--> statement-breakpoint
CREATE UNIQUE INDEX `arbitrations_pair_id_active_unique` ON `arbitrations` (`pair_id`) WHERE active = 1;

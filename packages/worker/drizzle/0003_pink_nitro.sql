ALTER TABLE `gold_labels` ADD `fingerprint` text;--> statement-breakpoint
ALTER TABLE `pairs` ADD `prev_grade` integer;--> statement-breakpoint
ALTER TABLE `pairs` ADD `prev_fingerprint` text;
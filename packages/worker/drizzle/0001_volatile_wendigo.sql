CREATE TABLE `setup_state` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
INSERT INTO `setup_state` (`id`)
SELECT 'bootstrap'
WHERE EXISTS (SELECT 1 FROM `users`);

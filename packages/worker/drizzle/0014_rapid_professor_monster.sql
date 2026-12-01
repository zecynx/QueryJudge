CREATE TABLE `query_set_members` (
	`query_set_id` text NOT NULL,
	`query_id` text NOT NULL,
	`stratum` text,
	`inclusion_prob` real NOT NULL,
	`source` text DEFAULT 'sampled' NOT NULL,
	`source_round_id` text,
	`note` text,
	PRIMARY KEY(`query_set_id`, `query_id`),
	FOREIGN KEY (`query_set_id`) REFERENCES `query_sets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`query_id`) REFERENCES `queries`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `query_set_members_query_set_id_idx` ON `query_set_members` (`query_set_id`);--> statement-breakpoint
CREATE INDEX `query_set_members_query_id_idx` ON `query_set_members` (`query_id`);--> statement-breakpoint
CREATE TABLE `query_sets` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`method` text NOT NULL,
	`spec` text NOT NULL,
	`parent_set_id` text,
	`created_by` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`parent_set_id`) REFERENCES `query_sets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `query_sets_project_id_created_at_idx` ON `query_sets` (`project_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `eval_rounds` ADD `query_set_id` text REFERENCES query_sets(id);
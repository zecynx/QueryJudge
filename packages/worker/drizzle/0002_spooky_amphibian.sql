CREATE TABLE `arbitrations` (
	`id` text PRIMARY KEY NOT NULL,
	`pair_id` text NOT NULL,
	`arbitrator_id` text NOT NULL,
	`grade` integer NOT NULL,
	`reason` text NOT NULL,
	`overruled_assignment_ids` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`pair_id`) REFERENCES `pairs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`arbitrator_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`pair_id` text NOT NULL,
	`user_id` text NOT NULL,
	`kind` text DEFAULT 'initial' NOT NULL,
	`seq` integer NOT NULL,
	`status` text DEFAULT 'assigned' NOT NULL,
	`assigned_at` integer DEFAULT (unixepoch()) NOT NULL,
	`submitted_at` integer,
	FOREIGN KEY (`pair_id`) REFERENCES `pairs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `assignments_pair_id_user_id_unique` ON `assignments` (`pair_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `eval_rounds` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `gold_labels` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`query_id` text NOT NULL,
	`product_id` text NOT NULL,
	`grade` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`source` text NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`superseded_by` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`query_id`) REFERENCES `queries`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `gold_labels_active_key_unique` ON `gold_labels` (`project_id`,`query_id`,`product_id`) WHERE active = 1;--> statement-breakpoint
CREATE TABLE `judgments` (
	`id` text PRIMARY KEY NOT NULL,
	`pair_id` text NOT NULL,
	`assignment_id` text,
	`source` text NOT NULL,
	`grade` integer NOT NULL,
	`reason` text,
	`judge_id` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`pair_id`) REFERENCES `pairs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assignment_id`) REFERENCES `assignments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`judge_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `judgments_pair_id_idx` ON `judgments` (`pair_id`);--> statement-breakpoint
CREATE TABLE `pairs` (
	`id` text PRIMARY KEY NOT NULL,
	`round_id` text NOT NULL,
	`query_id` text NOT NULL,
	`product_id` text NOT NULL,
	`snapshot_id` text NOT NULL,
	`rank` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`reuse_flag` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`round_id`) REFERENCES `eval_rounds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`query_id`) REFERENCES `queries`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`snapshot_id`) REFERENCES `product_snapshots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pairs_round_id_query_id_product_id_unique` ON `pairs` (`round_id`,`query_id`,`product_id`);--> statement-breakpoint
CREATE INDEX `pairs_round_id_status_idx` ON `pairs` (`round_id`,`status`);--> statement-breakpoint
CREATE TABLE `product_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`product_id` text NOT NULL,
	`title` text NOT NULL,
	`category` text,
	`image_url` text,
	`price` text,
	`attrs` text,
	`fingerprint` text NOT NULL,
	`captured_at` integer DEFAULT (unixepoch()) NOT NULL,
	`round_id` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`round_id`) REFERENCES `eval_rounds`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_snapshots_round_id_product_id_unique` ON `product_snapshots` (`round_id`,`product_id`);--> statement-breakpoint
CREATE TABLE `queries` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`text` text NOT NULL,
	`category` text,
	`query_type` text,
	`frequency` integer,
	`hash` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `queries_project_id_hash_unique` ON `queries` (`project_id`,`hash`);
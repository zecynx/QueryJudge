CREATE TABLE `golden_results` (
	`id` text PRIMARY KEY NOT NULL,
	`golden_task_id` text NOT NULL,
	`user_id` text NOT NULL,
	`assignment_id` text,
	`grade` integer NOT NULL,
	`correct` integer NOT NULL,
	`context` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`golden_task_id`) REFERENCES `golden_tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assignment_id`) REFERENCES `assignments`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `golden_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`query_id` text NOT NULL,
	`product_id` text NOT NULL,
	`grade` integer NOT NULL,
	`rationale` text NOT NULL,
	`use_count` integer DEFAULT 0 NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`query_id`) REFERENCES `queries`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `rater_qualifications` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`user_id` text NOT NULL,
	`status` text DEFAULT 'qualified' NOT NULL,
	`exam_score` real,
	`qualified_at` integer DEFAULT (unixepoch()) NOT NULL,
	`suspended_at` integer,
	`suspend_reason` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rater_qualifications_project_id_user_id_unique` ON `rater_qualifications` (`project_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `resample_records` (
	`id` text PRIMARY KEY NOT NULL,
	`round_id` text NOT NULL,
	`pair_id` text NOT NULL,
	`original_grade` integer NOT NULL,
	`regrade` integer NOT NULL,
	`overturned` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`round_id`) REFERENCES `eval_rounds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pair_id`) REFERENCES `pairs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
-- drizzle-kit generated this rebuild as CREATE __new + copy + DROP + RENAME
-- guarded by PRAGMA foreign_keys=OFF/ON, with the copy selecting
-- `golden_task_id` FROM the old table. Two manual fixes:
--
-- 1. Data copy: the old table has no `golden_task_id` column, and in SQLite
--    a double-quoted unknown identifier degrades to a string literal, so
--    every migrated row would have stored the bogus string 'golden_task_id'
--    (with FK checks off it would have stuck silently). The copy below lists
--    only the 8 pre-existing columns; `golden_task_id` defaults to NULL.
-- 2. FK handling: PRAGMA foreign_keys is a no-op inside a transaction (D1
--    runs each migration in one), so DROP TABLE failed on the FK from
--    judgments.assignment_id. The D1-documented PRAGMA defer_foreign_keys
--    crashes local D1 (workerd "internal error") when a deferred violation
--    meets DROP/RENAME. This rebuild therefore runs under immediate FK
--    enforcement: judgments is stashed into a constraint-free table and
--    rebuilt around the assignments rebuild. golden_results (the only other
--    table referencing assignments) is empty at this point, so it does not
--    block the DROP. Every copy lists all columns explicitly — no data loss.
CREATE TABLE `__new_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`pair_id` text,
	`user_id` text NOT NULL,
	`kind` text DEFAULT 'initial' NOT NULL,
	`seq` integer NOT NULL,
	`status` text DEFAULT 'assigned' NOT NULL,
	`assigned_at` integer DEFAULT (unixepoch()) NOT NULL,
	`submitted_at` integer,
	`golden_task_id` text,
	FOREIGN KEY (`pair_id`) REFERENCES `pairs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`golden_task_id`) REFERENCES `golden_tasks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_assignments`("id", "pair_id", "user_id", "kind", "seq", "status", "assigned_at", "submitted_at") SELECT "id", "pair_id", "user_id", "kind", "seq", "status", "assigned_at", "submitted_at" FROM `assignments`;--> statement-breakpoint
CREATE TABLE `__stash_judgments` (
	`id` text PRIMARY KEY NOT NULL,
	`pair_id` text NOT NULL,
	`assignment_id` text,
	`source` text NOT NULL,
	`grade` integer NOT NULL,
	`reason` text,
	`judge_id` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
INSERT INTO `__stash_judgments`("id", "pair_id", "assignment_id", "source", "grade", "reason", "judge_id", "created_at") SELECT "id", "pair_id", "assignment_id", "source", "grade", "reason", "judge_id", "created_at" FROM `judgments`;--> statement-breakpoint
DROP TABLE `judgments`;--> statement-breakpoint
DROP TABLE `assignments`;--> statement-breakpoint
ALTER TABLE `__new_assignments` RENAME TO `assignments`;--> statement-breakpoint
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
INSERT INTO `judgments`("id", "pair_id", "assignment_id", "source", "grade", "reason", "judge_id", "created_at") SELECT "id", "pair_id", "assignment_id", "source", "grade", "reason", "judge_id", "created_at" FROM `__stash_judgments`;--> statement-breakpoint
DROP TABLE `__stash_judgments`;--> statement-breakpoint
CREATE INDEX `judgments_pair_id_idx` ON `judgments` (`pair_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `assignments_pair_id_user_id_unique` ON `assignments` (`pair_id`,`user_id`) WHERE pair_id IS NOT NULL;
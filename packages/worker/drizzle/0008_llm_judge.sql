CREATE TABLE `llm_calibration_items` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`golden_task_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`expected_grade` integer NOT NULL,
	`llm_grade` integer,
	`correct` integer,
	`reason` text,
	`error` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `llm_calibration_runs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`golden_task_id`) REFERENCES `golden_tasks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `llm_calibration_items_run_id_golden_task_id_unique` ON `llm_calibration_items` (`run_id`,`golden_task_id`);--> statement-breakpoint
CREATE TABLE `llm_calibration_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`llm_config_id` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`prompt_version` integer NOT NULL,
	`model` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`llm_config_id`) REFERENCES `llm_configs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `llm_configs` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`provider` text NOT NULL,
	`endpoint` text,
	`model` text NOT NULL,
	`api_key` text,
	`enabled` integer DEFAULT 1 NOT NULL,
	`prompt_template` text NOT NULL,
	`prompt_version` integer DEFAULT 1 NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `llm_configs_project_id_idx` ON `llm_configs` (`project_id`);--> statement-breakpoint
CREATE TABLE `llm_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`round_id` text NOT NULL,
	`pair_id` text NOT NULL,
	`llm_config_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`error` text,
	`prompt_version` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`round_id`) REFERENCES `eval_rounds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pair_id`) REFERENCES `pairs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`llm_config_id`) REFERENCES `llm_configs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `llm_jobs_round_id_pair_id_llm_config_id_unique` ON `llm_jobs` (`round_id`,`pair_id`,`llm_config_id`);--> statement-breakpoint
ALTER TABLE `judgments` ADD `llm_config_id` text REFERENCES llm_configs(id);--> statement-breakpoint
ALTER TABLE `pairs` ADD `human_votes_required` integer DEFAULT 2 NOT NULL;
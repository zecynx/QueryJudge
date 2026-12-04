PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_llm_cascade_routings` (
	`id` text PRIMARY KEY NOT NULL,
	`pair_id` text NOT NULL,
	`round_id` text NOT NULL,
	`decision` text NOT NULL,
	`triggers` text DEFAULT '[]' NOT NULL,
	`primary_confidence` real,
	`secondary_job_id` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`pair_id`) REFERENCES `pairs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`round_id`) REFERENCES `eval_rounds`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_llm_cascade_routings`("id", "pair_id", "round_id", "decision", "triggers", "primary_confidence", "secondary_job_id", "note", "created_at") SELECT "id", "pair_id", "round_id", "decision", COALESCE("triggers", '[]'), "primary_confidence", "secondary_job_id", "note", "created_at" FROM `llm_cascade_routings`;--> statement-breakpoint
DROP TABLE `llm_cascade_routings`;--> statement-breakpoint
ALTER TABLE `__new_llm_cascade_routings` RENAME TO `llm_cascade_routings`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `llm_cascade_routings_pair_id_unique` ON `llm_cascade_routings` (`pair_id`);--> statement-breakpoint
CREATE INDEX `llm_cascade_routings_round_id_decision_idx` ON `llm_cascade_routings` (`round_id`,`decision`);--> statement-breakpoint
CREATE INDEX `llm_calibration_runs_gate_lookup_idx` ON `llm_calibration_runs` (`llm_config_id`,`status`,`model`,`prompt_version`,`created_at`);
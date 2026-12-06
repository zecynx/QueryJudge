CREATE TABLE "api_tokens" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"tenant_id" text COLLATE "C" NOT NULL,
	"user_id" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"token_hash" text COLLATE "C" NOT NULL,
	"prefix" text COLLATE "C" NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp (0) with time zone,
	"revoked_at" timestamp (0) with time zone
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"tenant_id" text COLLATE "C" NOT NULL,
	"project_id" text COLLATE "C",
	"user_id" text COLLATE "C",
	"action" text COLLATE "C" NOT NULL,
	"entity" text COLLATE "C" NOT NULL,
	"entity_id" text COLLATE "C",
	"detail" text COLLATE "C",
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_calibration_items" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"run_id" text COLLATE "C" NOT NULL,
	"golden_task_id" text COLLATE "C" NOT NULL,
	"status" text COLLATE "C" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expected_grade" integer NOT NULL,
	"llm_grade" integer,
	"correct" integer,
	"reason" text COLLATE "C",
	"confidence" double precision,
	"error" text COLLATE "C",
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_calibration_runs" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"project_id" text COLLATE "C" NOT NULL,
	"llm_config_id" text COLLATE "C" NOT NULL,
	"status" text COLLATE "C" DEFAULT 'running' NOT NULL,
	"prompt_version" integer NOT NULL,
	"model" text COLLATE "C" NOT NULL,
	"prompt_template" text COLLATE "C",
	"kappa" double precision,
	"ece" double precision,
	"confidence_gate" integer,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_configs" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"project_id" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"provider" text COLLATE "C" NOT NULL,
	"endpoint" text COLLATE "C",
	"model" text COLLATE "C" NOT NULL,
	"api_key" text COLLATE "C",
	"enabled" integer DEFAULT 1 NOT NULL,
	"prompt_template" text COLLATE "C" NOT NULL,
	"prompt_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"user_id" text COLLATE "C" NOT NULL,
	"tenant_id" text COLLATE "C" NOT NULL,
	"role" text COLLATE "C" NOT NULL,
	"project_id" text COLLATE "C",
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"tenant_id" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"grading_config" text COLLATE "C" DEFAULT '{"levels":4}' NOT NULL,
	"fingerprint_fields" text COLLATE "C" DEFAULT '["title","category","image_url","price"]' NOT NULL,
	"dispatch_config" text COLLATE "C" DEFAULT '{}' NOT NULL,
	"qc_config" text COLLATE "C" DEFAULT '{}' NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "search_sources" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"project_id" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"type" text COLLATE "C" NOT NULL,
	"endpoint" text COLLATE "C" NOT NULL,
	"auth_config" text COLLATE "C" NOT NULL,
	"request_tpl" text COLLATE "C" NOT NULL,
	"response_map" text COLLATE "C" NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "setup_state" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"tenant_id" text COLLATE "C" NOT NULL,
	"email" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"password_hash" text COLLATE "C" NOT NULL,
	"status" text COLLATE "C" DEFAULT 'active' NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "arbitrations" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"pair_id" text COLLATE "C" NOT NULL,
	"arbitrator_id" text COLLATE "C" NOT NULL,
	"grade" integer NOT NULL,
	"reason" text COLLATE "C" NOT NULL,
	"overruled_assignment_ids" text COLLATE "C" NOT NULL,
	"active" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assignments" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"pair_id" text COLLATE "C",
	"user_id" text COLLATE "C" NOT NULL,
	"kind" text COLLATE "C" DEFAULT 'initial' NOT NULL,
	"seq" integer NOT NULL,
	"status" text COLLATE "C" DEFAULT 'assigned' NOT NULL,
	"assigned_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp (0) with time zone,
	"golden_task_id" text COLLATE "C",
	"round_id" text COLLATE "C"
);
--> statement-breakpoint
CREATE TABLE "eval_rounds" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"project_id" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"status" text COLLATE "C" DEFAULT 'draft' NOT NULL,
	"config" text COLLATE "C" DEFAULT '{}' NOT NULL,
	"search_source_id" text COLLATE "C",
	"query_set_id" text COLLATE "C",
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fetch_jobs" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"round_id" text COLLATE "C" NOT NULL,
	"query_id" text COLLATE "C" NOT NULL,
	"status" text COLLATE "C" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text COLLATE "C",
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gold_labels" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"project_id" text COLLATE "C" NOT NULL,
	"query_id" text COLLATE "C" NOT NULL,
	"product_id" text COLLATE "C" NOT NULL,
	"grade" integer NOT NULL,
	"fingerprint" text COLLATE "C",
	"version" integer DEFAULT 1 NOT NULL,
	"source" text COLLATE "C" NOT NULL,
	"active" integer DEFAULT 1 NOT NULL,
	"superseded_by" text COLLATE "C",
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "golden_results" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"golden_task_id" text COLLATE "C" NOT NULL,
	"user_id" text COLLATE "C" NOT NULL,
	"assignment_id" text COLLATE "C",
	"grade" integer NOT NULL,
	"correct" integer NOT NULL,
	"reason" text COLLATE "C",
	"context" text COLLATE "C" NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "golden_tasks" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"project_id" text COLLATE "C" NOT NULL,
	"query_id" text COLLATE "C" NOT NULL,
	"product_id" text COLLATE "C" NOT NULL,
	"grade" integer NOT NULL,
	"rationale" text COLLATE "C" NOT NULL,
	"use_count" integer DEFAULT 0 NOT NULL,
	"active" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "judgments" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"pair_id" text COLLATE "C" NOT NULL,
	"assignment_id" text COLLATE "C",
	"source" text COLLATE "C" NOT NULL,
	"grade" integer NOT NULL,
	"reason" text COLLATE "C",
	"confidence" double precision,
	"judge_id" text COLLATE "C",
	"llm_config_id" text COLLATE "C",
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_cascade_routings" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"pair_id" text COLLATE "C" NOT NULL,
	"round_id" text COLLATE "C" NOT NULL,
	"decision" text COLLATE "C" NOT NULL,
	"triggers" text COLLATE "C" DEFAULT '[]' NOT NULL,
	"primary_confidence" double precision,
	"secondary_job_id" text COLLATE "C",
	"note" text COLLATE "C",
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_cascade_routings_pair_id_unique" UNIQUE("pair_id")
);
--> statement-breakpoint
CREATE TABLE "llm_jobs" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"round_id" text COLLATE "C" NOT NULL,
	"pair_id" text COLLATE "C" NOT NULL,
	"llm_config_id" text COLLATE "C" NOT NULL,
	"status" text COLLATE "C" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text COLLATE "C",
	"prompt_version" integer NOT NULL,
	"model" text COLLATE "C",
	"prompt_template" text COLLATE "C",
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pairs" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"round_id" text COLLATE "C" NOT NULL,
	"query_id" text COLLATE "C" NOT NULL,
	"product_id" text COLLATE "C" NOT NULL,
	"snapshot_id" text COLLATE "C" NOT NULL,
	"rank" integer NOT NULL,
	"status" text COLLATE "C" DEFAULT 'pending' NOT NULL,
	"reuse_flag" integer DEFAULT 0 NOT NULL,
	"prev_grade" integer,
	"prev_fingerprint" text COLLATE "C",
	"skip_reuse_detection" integer DEFAULT 0 NOT NULL,
	"human_votes_required" integer DEFAULT 2 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_snapshots" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"project_id" text COLLATE "C" NOT NULL,
	"product_id" text COLLATE "C" NOT NULL,
	"title" text COLLATE "C" NOT NULL,
	"category" text COLLATE "C",
	"image_url" text COLLATE "C",
	"price" text COLLATE "C",
	"attrs" text COLLATE "C",
	"fingerprint" text COLLATE "C" NOT NULL,
	"captured_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	"round_id" text COLLATE "C"
);
--> statement-breakpoint
CREATE TABLE "queries" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"project_id" text COLLATE "C" NOT NULL,
	"text" text COLLATE "C" NOT NULL,
	"category" text COLLATE "C",
	"query_type" text COLLATE "C",
	"frequency" integer,
	"hash" text COLLATE "C" NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rater_qualifications" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"project_id" text COLLATE "C" NOT NULL,
	"user_id" text COLLATE "C" NOT NULL,
	"status" text COLLATE "C" DEFAULT 'qualified' NOT NULL,
	"exam_score" double precision,
	"qualified_at" timestamp (0) with time zone DEFAULT now() NOT NULL,
	"suspended_at" timestamp (0) with time zone,
	"suspend_reason" text COLLATE "C"
);
--> statement-breakpoint
CREATE TABLE "resample_records" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"round_id" text COLLATE "C" NOT NULL,
	"pair_id" text COLLATE "C" NOT NULL,
	"original_grade" integer NOT NULL,
	"regrade" integer NOT NULL,
	"overturned" integer NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "query_set_members" (
	"query_set_id" text COLLATE "C" NOT NULL,
	"query_id" text COLLATE "C" NOT NULL,
	"stratum" text COLLATE "C",
	"inclusion_prob" double precision NOT NULL,
	"source" text COLLATE "C" DEFAULT 'sampled' NOT NULL,
	"source_round_id" text COLLATE "C",
	"note" text COLLATE "C",
	CONSTRAINT "query_set_members_query_set_id_query_id_pk" PRIMARY KEY("query_set_id","query_id")
);
--> statement-breakpoint
CREATE TABLE "query_sets" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"project_id" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"description" text COLLATE "C",
	"method" text COLLATE "C" NOT NULL,
	"spec" text COLLATE "C" NOT NULL,
	"parent_set_id" text COLLATE "C",
	"created_by" text COLLATE "C" NOT NULL,
	"created_at" timestamp (0) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calibration_items" ADD CONSTRAINT "llm_calibration_items_run_id_llm_calibration_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "llm_calibration_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calibration_items" ADD CONSTRAINT "llm_calibration_items_golden_task_id_golden_tasks_id_fk" FOREIGN KEY ("golden_task_id") REFERENCES "golden_tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calibration_runs" ADD CONSTRAINT "llm_calibration_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calibration_runs" ADD CONSTRAINT "llm_calibration_runs_llm_config_id_llm_configs_id_fk" FOREIGN KEY ("llm_config_id") REFERENCES "llm_configs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_configs" ADD CONSTRAINT "llm_configs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_sources" ADD CONSTRAINT "search_sources_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "arbitrations" ADD CONSTRAINT "arbitrations_pair_id_pairs_id_fk" FOREIGN KEY ("pair_id") REFERENCES "pairs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "arbitrations" ADD CONSTRAINT "arbitrations_arbitrator_id_users_id_fk" FOREIGN KEY ("arbitrator_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_pair_id_pairs_id_fk" FOREIGN KEY ("pair_id") REFERENCES "pairs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_golden_task_id_golden_tasks_id_fk" FOREIGN KEY ("golden_task_id") REFERENCES "golden_tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_round_id_eval_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "eval_rounds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_rounds" ADD CONSTRAINT "eval_rounds_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_rounds" ADD CONSTRAINT "eval_rounds_search_source_id_search_sources_id_fk" FOREIGN KEY ("search_source_id") REFERENCES "search_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_rounds" ADD CONSTRAINT "eval_rounds_query_set_id_query_sets_id_fk" FOREIGN KEY ("query_set_id") REFERENCES "query_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fetch_jobs" ADD CONSTRAINT "fetch_jobs_round_id_eval_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "eval_rounds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fetch_jobs" ADD CONSTRAINT "fetch_jobs_query_id_queries_id_fk" FOREIGN KEY ("query_id") REFERENCES "queries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_labels" ADD CONSTRAINT "gold_labels_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_labels" ADD CONSTRAINT "gold_labels_query_id_queries_id_fk" FOREIGN KEY ("query_id") REFERENCES "queries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "golden_results" ADD CONSTRAINT "golden_results_golden_task_id_golden_tasks_id_fk" FOREIGN KEY ("golden_task_id") REFERENCES "golden_tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "golden_results" ADD CONSTRAINT "golden_results_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "golden_results" ADD CONSTRAINT "golden_results_assignment_id_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "golden_tasks" ADD CONSTRAINT "golden_tasks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "golden_tasks" ADD CONSTRAINT "golden_tasks_query_id_queries_id_fk" FOREIGN KEY ("query_id") REFERENCES "queries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgments" ADD CONSTRAINT "judgments_pair_id_pairs_id_fk" FOREIGN KEY ("pair_id") REFERENCES "pairs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgments" ADD CONSTRAINT "judgments_assignment_id_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgments" ADD CONSTRAINT "judgments_judge_id_users_id_fk" FOREIGN KEY ("judge_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgments" ADD CONSTRAINT "judgments_llm_config_id_llm_configs_id_fk" FOREIGN KEY ("llm_config_id") REFERENCES "llm_configs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_cascade_routings" ADD CONSTRAINT "llm_cascade_routings_pair_id_pairs_id_fk" FOREIGN KEY ("pair_id") REFERENCES "pairs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_cascade_routings" ADD CONSTRAINT "llm_cascade_routings_round_id_eval_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "eval_rounds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_jobs" ADD CONSTRAINT "llm_jobs_round_id_eval_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "eval_rounds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_jobs" ADD CONSTRAINT "llm_jobs_pair_id_pairs_id_fk" FOREIGN KEY ("pair_id") REFERENCES "pairs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_jobs" ADD CONSTRAINT "llm_jobs_llm_config_id_llm_configs_id_fk" FOREIGN KEY ("llm_config_id") REFERENCES "llm_configs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pairs" ADD CONSTRAINT "pairs_round_id_eval_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "eval_rounds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pairs" ADD CONSTRAINT "pairs_query_id_queries_id_fk" FOREIGN KEY ("query_id") REFERENCES "queries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pairs" ADD CONSTRAINT "pairs_snapshot_id_product_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "product_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_snapshots" ADD CONSTRAINT "product_snapshots_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_snapshots" ADD CONSTRAINT "product_snapshots_round_id_eval_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "eval_rounds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "queries" ADD CONSTRAINT "queries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rater_qualifications" ADD CONSTRAINT "rater_qualifications_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rater_qualifications" ADD CONSTRAINT "rater_qualifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resample_records" ADD CONSTRAINT "resample_records_round_id_eval_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "eval_rounds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resample_records" ADD CONSTRAINT "resample_records_pair_id_pairs_id_fk" FOREIGN KEY ("pair_id") REFERENCES "pairs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_set_members" ADD CONSTRAINT "query_set_members_query_set_id_query_sets_id_fk" FOREIGN KEY ("query_set_id") REFERENCES "query_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_set_members" ADD CONSTRAINT "query_set_members_query_id_queries_id_fk" FOREIGN KEY ("query_id") REFERENCES "queries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_sets" ADD CONSTRAINT "query_sets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_sets" ADD CONSTRAINT "query_sets_parent_set_id_query_sets_id_fk" FOREIGN KEY ("parent_set_id") REFERENCES "query_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "api_tokens_token_hash_unique" ON "api_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "api_tokens_user_id_idx" ON "api_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "api_tokens_tenant_id_idx" ON "api_tokens" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "audit_logs_tenant_id_created_at_idx" ON "audit_logs" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_logs_project_id_created_at_idx" ON "audit_logs" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "llm_calibration_items_run_id_golden_task_id_unique" ON "llm_calibration_items" USING btree ("run_id","golden_task_id");--> statement-breakpoint
CREATE INDEX "llm_calibration_runs_gate_lookup_idx" ON "llm_calibration_runs" USING btree ("llm_config_id","status","model","prompt_version","created_at");--> statement-breakpoint
CREATE INDEX "llm_configs_project_id_idx" ON "llm_configs" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_user_id_role_project_id_unique" ON "memberships" USING btree ("user_id","role",COALESCE("project_id", ''));--> statement-breakpoint
CREATE UNIQUE INDEX "arbitrations_pair_id_active_unique" ON "arbitrations" USING btree ("pair_id") WHERE active = 1;--> statement-breakpoint
CREATE UNIQUE INDEX "assignments_pair_id_user_id_unique" ON "assignments" USING btree ("pair_id","user_id") WHERE pair_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "fetch_jobs_round_id_query_id_unique" ON "fetch_jobs" USING btree ("round_id","query_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gold_labels_active_key_unique" ON "gold_labels" USING btree ("project_id","query_id","product_id") WHERE active = 1;--> statement-breakpoint
CREATE INDEX "judgments_pair_id_idx" ON "judgments" USING btree ("pair_id");--> statement-breakpoint
CREATE UNIQUE INDEX "judgments_assignment_id_resample_unique" ON "judgments" USING btree ("assignment_id") WHERE source = 'resample' AND assignment_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "llm_cascade_routings_round_id_decision_idx" ON "llm_cascade_routings" USING btree ("round_id","decision");--> statement-breakpoint
CREATE UNIQUE INDEX "llm_jobs_round_id_pair_id_llm_config_id_unique" ON "llm_jobs" USING btree ("round_id","pair_id","llm_config_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pairs_round_id_query_id_product_id_unique" ON "pairs" USING btree ("round_id","query_id","product_id");--> statement-breakpoint
CREATE INDEX "pairs_round_id_status_idx" ON "pairs" USING btree ("round_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "product_snapshots_round_id_product_id_unique" ON "product_snapshots" USING btree ("round_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "queries_project_id_hash_unique" ON "queries" USING btree ("project_id","hash");--> statement-breakpoint
CREATE UNIQUE INDEX "rater_qualifications_project_id_user_id_unique" ON "rater_qualifications" USING btree ("project_id","user_id");--> statement-breakpoint
CREATE INDEX "query_set_members_query_set_id_idx" ON "query_set_members" USING btree ("query_set_id");--> statement-breakpoint
CREATE INDEX "query_set_members_query_id_idx" ON "query_set_members" USING btree ("query_id");--> statement-breakpoint
CREATE INDEX "query_sets_project_id_created_at_idx" ON "query_sets" USING btree ("project_id","created_at");

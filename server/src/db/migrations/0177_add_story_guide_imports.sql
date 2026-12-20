CREATE TABLE "story_guide_imports" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer,
	"file_name" varchar(255) NOT NULL,
	"file_sha256" varchar(64) NOT NULL,
	"size" integer NOT NULL,
	"file" "bytea",
	"hints" jsonb,
	"book_id" integer,
	"file_id" integer,
	"status" varchar(16) NOT NULL,
	"reason" varchar(16),
	"text_key" varchar(64),
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_error" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "story_guide_imports_status_chk" CHECK ("story_guide_imports"."status" in ('checking', 'choose', 'attached', 'unchanged', 'kept', 'refused')),
	CONSTRAINT "story_guide_imports_file_chk" CHECK ("story_guide_imports"."status" not in ('checking', 'choose') or "story_guide_imports"."file" is not null)
);
--> statement-breakpoint
CREATE TABLE "story_guide_previous" (
	"text_key" varchar(64) PRIMARY KEY NOT NULL,
	"format" smallint NOT NULL,
	"pipeline" varchar(100) NOT NULL,
	"generation" integer NOT NULL,
	"payload" "bytea" NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"size" integer NOT NULL,
	"coverage" double precision NOT NULL,
	"models" jsonb,
	"cost_micros" bigint,
	"job_id" uuid,
	"built_at" timestamp with time zone NOT NULL,
	"copy_of" varchar(128),
	"origin" jsonb,
	"replaced_by" varchar(64) NOT NULL,
	"fix_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"replaced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "story_guide_previous_coverage_chk" CHECK ("story_guide_previous"."coverage" >= 0 and "story_guide_previous"."coverage" <= 1)
);
--> statement-breakpoint
ALTER TABLE "story_guide_imports" ADD CONSTRAINT "story_guide_imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_guide_imports" ADD CONSTRAINT "story_guide_imports_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_guide_imports" ADD CONSTRAINT "story_guide_imports_file_id_book_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."book_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_guide_previous" ADD CONSTRAINT "story_guide_previous_job_id_ai_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."ai_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "story_guide_imports_open_uidx" ON "story_guide_imports" USING btree ("user_id","file_sha256","book_id") WHERE "story_guide_imports"."status" in ('checking', 'choose');--> statement-breakpoint
CREATE INDEX "story_guide_imports_status_idx" ON "story_guide_imports" USING btree ("status","id");--> statement-breakpoint
CREATE INDEX "story_guide_imports_user_idx" ON "story_guide_imports" USING btree ("user_id","id");--> statement-breakpoint
CREATE INDEX "story_guide_imports_book_idx" ON "story_guide_imports" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "story_guide_imports_file_idx" ON "story_guide_imports" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "story_guide_imports_text_idx" ON "story_guide_imports" USING btree ("text_key");--> statement-breakpoint
CREATE INDEX "story_guide_previous_expires_idx" ON "story_guide_previous" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "story_guide_previous_job_idx" ON "story_guide_previous" USING btree ("job_id");
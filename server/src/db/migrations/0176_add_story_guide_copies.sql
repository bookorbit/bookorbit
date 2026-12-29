CREATE TABLE "story_guide_matches" (
	"text_key" varchar(64) NOT NULL,
	"source_key" varchar(64) NOT NULL,
	"version" smallint NOT NULL,
	"verdict" varchar(8),
	"reason" varchar(16),
	"located" double precision,
	"covers" double precision,
	"missing" jsonb,
	"choice" varchar(4),
	"chosen_by" integer,
	"carried_sha256" varchar(64),
	"places" "bytea",
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_error" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "story_guide_matches_text_key_source_key_pk" PRIMARY KEY("text_key","source_key"),
	CONSTRAINT "story_guide_matches_self_chk" CHECK ("story_guide_matches"."text_key" <> "story_guide_matches"."source_key"),
	CONSTRAINT "story_guide_matches_verdict_chk" CHECK ("story_guide_matches"."verdict" in ('accept', 'ask', 'refuse')),
	CONSTRAINT "story_guide_matches_choice_chk" CHECK ("story_guide_matches"."choice" in ('use', 'skip'))
);
--> statement-breakpoint
CREATE TABLE "story_guide_prints" (
	"text_key" varchar(64) PRIMARY KEY NOT NULL,
	"version" smallint NOT NULL,
	"artifact_sha256" varchar(64) NOT NULL,
	"language" varchar(16),
	"words" integer NOT NULL,
	"letters" integer NOT NULL,
	"sketch" bigint[] NOT NULL,
	"landmarks" "bytea" NOT NULL,
	"spots" "bytea" NOT NULL,
	"sections" jsonb NOT NULL,
	"hints" jsonb NOT NULL,
	"candidates_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "story_guide_prints_letters_chk" CHECK ("story_guide_prints"."letters" > 0 and "story_guide_prints"."words" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ai_artifacts" ALTER COLUMN "pipeline" SET DATA TYPE varchar(100);--> statement-breakpoint
ALTER TABLE "ai_artifacts" ADD COLUMN "copy_of" varchar(128);--> statement-breakpoint
ALTER TABLE "ai_artifacts" ADD COLUMN "origin" jsonb;--> statement-breakpoint
ALTER TABLE "book_file_texts" ADD COLUMN "sketch" bigint[];--> statement-breakpoint
ALTER TABLE "book_file_texts" ADD COLUMN "sketch_version" smallint;--> statement-breakpoint
ALTER TABLE "story_guide_matches" ADD CONSTRAINT "story_guide_matches_chosen_by_users_id_fk" FOREIGN KEY ("chosen_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "story_guide_matches_source_idx" ON "story_guide_matches" USING btree ("source_key");--> statement-breakpoint
CREATE INDEX "story_guide_matches_chosen_by_idx" ON "story_guide_matches" USING btree ("chosen_by");--> statement-breakpoint
CREATE INDEX "story_guide_prints_sketch_idx" ON "story_guide_prints" USING gin ("sketch");--> statement-breakpoint
CREATE INDEX "story_guide_prints_candidates_idx" ON "story_guide_prints" USING btree ("candidates_at");--> statement-breakpoint
CREATE INDEX "ai_artifacts_copy_of_idx" ON "ai_artifacts" USING btree ("feature","copy_of") WHERE "ai_artifacts"."copy_of" is not null;--> statement-breakpoint
CREATE INDEX "book_file_texts_sketch_idx" ON "book_file_texts" USING gin ("sketch");--> statement-breakpoint
ALTER TABLE "ai_artifacts" ADD CONSTRAINT "ai_artifacts_copy_chk" CHECK ("ai_artifacts"."copy_of" is null or ("ai_artifacts"."copy_of" <> "ai_artifacts"."subject_key" and "ai_artifacts"."origin" is not null));
CREATE TABLE "reading_session_deletions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"book_id" integer NOT NULL,
	"session_id" varchar(64) NOT NULL,
	"source" varchar(10),
	"source_device_key" varchar(128),
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"duration_seconds" integer NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD COLUMN "start_inferred" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reading_sessions" ADD COLUMN "edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reading_sessions" ADD COLUMN "original_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reading_sessions" ADD COLUMN "original_ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reading_sessions" ADD COLUMN "original_duration_seconds" integer;--> statement-breakpoint
ALTER TABLE "reading_session_deletions" ADD CONSTRAINT "reading_session_deletions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_session_deletions" ADD CONSTRAINT "reading_session_deletions_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rsd_user_session_id_uidx" ON "reading_session_deletions" USING btree ("user_id","session_id");--> statement-breakpoint
CREATE INDEX "rsd_user_book_started_at_idx" ON "reading_session_deletions" USING btree ("user_id","book_id","started_at");--> statement-breakpoint
CREATE INDEX "rsd_book_id_idx" ON "reading_session_deletions" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "book_journal_entries_user_created_active_idx" ON "book_journal_entries" USING btree ("user_id","created_at") WHERE "book_journal_entries"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "reading_sessions" ADD CONSTRAINT "reading_sessions_edited_keeps_original_chk" CHECK ("reading_sessions"."edited_at" is null or ("reading_sessions"."original_started_at" is not null and "reading_sessions"."original_ended_at" is not null and "reading_sessions"."original_duration_seconds" is not null));
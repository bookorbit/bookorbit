CREATE TABLE "story_guide_import_batches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"files" integer NOT NULL,
	"received" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_file_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "story_guide_imports" DROP CONSTRAINT "story_guide_imports_status_chk";--> statement-breakpoint
ALTER TABLE "story_guide_imports" DROP CONSTRAINT "story_guide_imports_file_chk";--> statement-breakpoint
ALTER TABLE "story_guide_imports" DROP CONSTRAINT "story_guide_imports_user_id_users_id_fk";
--> statement-breakpoint
DROP INDEX "story_guide_imports_user_idx";--> statement-breakpoint
ALTER TABLE "story_guide_imports" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "story_guide_imports" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "story_guide_imports" ADD COLUMN "sketch" bigint[];--> statement-breakpoint
ALTER TABLE "story_guide_imports" ADD COLUMN "any_book" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "story_guide_import_batches" ADD CONSTRAINT "story_guide_import_batches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "story_guide_import_batches_user_idx" ON "story_guide_import_batches" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "story_guide_import_batches_open_idx" ON "story_guide_import_batches" USING btree ("created_at") WHERE "story_guide_import_batches"."finished_at" is null;--> statement-breakpoint
ALTER TABLE "story_guide_imports" ADD CONSTRAINT "story_guide_imports_batch_id_story_guide_import_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."story_guide_import_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_guide_imports" ADD CONSTRAINT "story_guide_imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "story_guide_imports_any_book_uidx" ON "story_guide_imports" USING btree ("user_id","file_sha256") WHERE "story_guide_imports"."any_book" and "story_guide_imports"."status" in ('checking', 'choose', 'waiting');--> statement-breakpoint
CREATE INDEX "story_guide_imports_batch_idx" ON "story_guide_imports" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "story_guide_imports_user_idx" ON "story_guide_imports" USING btree ("user_id","status","id");--> statement-breakpoint
ALTER TABLE "story_guide_imports" ADD CONSTRAINT "story_guide_imports_status_chk" CHECK ("story_guide_imports"."status" in ('checking', 'choose', 'attached', 'unchanged', 'kept', 'refused', 'waiting'));--> statement-breakpoint
ALTER TABLE "story_guide_imports" ADD CONSTRAINT "story_guide_imports_file_chk" CHECK ("story_guide_imports"."status" not in ('checking', 'choose', 'waiting') or "story_guide_imports"."file" is not null);
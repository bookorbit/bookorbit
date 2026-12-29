ALTER TABLE "bulk_runs" DROP CONSTRAINT "bulk_runs_kind_chk";--> statement-breakpoint
ALTER TABLE "book_series" ADD COLUMN "sort_name" varchar(600);--> statement-breakpoint
ALTER TABLE "book_series" ADD COLUMN "sort_name_source" varchar(8) DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "book_series" ADD COLUMN "sort_name_rules_version" integer;--> statement-breakpoint
ALTER TABLE "book_series" ADD COLUMN "name_key" text GENERATED ALWAYS AS (public.bookorbit_natural_key_v1(name)) STORED;--> statement-breakpoint
ALTER TABLE "book_series" ADD COLUMN "sort_name_key" text GENERATED ALWAYS AS (public.bookorbit_natural_key_v1(COALESCE(sort_name, name))) STORED;--> statement-breakpoint
ALTER TABLE "book_metadata" ADD COLUMN "sort_title" varchar(1100);--> statement-breakpoint
ALTER TABLE "book_metadata" ADD COLUMN "sort_title_source" varchar(8) DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "book_metadata" ADD COLUMN "sort_title_rules_version" integer;--> statement-breakpoint
ALTER TABLE "book_metadata" ADD COLUMN "title_key" text GENERATED ALWAYS AS (public.bookorbit_natural_key_v1(title)) STORED;--> statement-breakpoint
ALTER TABLE "book_metadata" ADD COLUMN "sort_title_key" text GENERATED ALWAYS AS (public.bookorbit_natural_key_v1(COALESCE(sort_title, title))) STORED;--> statement-breakpoint
CREATE INDEX "book_series_name_key_idx" ON "book_series" USING btree (("name_key" COLLATE "C"),"id");--> statement-breakpoint
CREATE INDEX "book_series_sort_name_key_idx" ON "book_series" USING btree (("sort_name_key" COLLATE "C"),"id");--> statement-breakpoint
CREATE INDEX "bm_title_key_book_id_idx" ON "book_metadata" USING btree (("title_key" COLLATE "C"),"book_id");--> statement-breakpoint
CREATE INDEX "bm_sort_title_key_book_id_idx" ON "book_metadata" USING btree (("sort_title_key" COLLATE "C"),"book_id");--> statement-breakpoint
ALTER TABLE "bulk_runs" ADD CONSTRAINT "bulk_runs_kind_chk" CHECK ("bulk_runs"."kind" in ('book-refresh-metadata', 'book-re-extract-cover', 'book-embed-audio-cover', 'author-refresh-metadata', 'book-move', 'book-read-aloud', 'book-story-guide', 'book-reset-sort-title'));--> statement-breakpoint
ALTER TABLE "book_series" ADD CONSTRAINT "book_series_sort_name_source_chk" CHECK ("book_series"."sort_name_source" in ('auto', 'embedded', 'manual'));--> statement-breakpoint
ALTER TABLE "book_metadata" ADD CONSTRAINT "bm_sort_title_source_chk" CHECK ("book_metadata"."sort_title_source" in ('auto', 'embedded', 'manual'));
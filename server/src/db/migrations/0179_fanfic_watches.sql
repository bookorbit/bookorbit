CREATE TABLE "fanfic_watches" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"book_id" integer NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"source_url" text NOT NULL,
	"site" varchar(20) DEFAULT 'unknown' NOT NULL,
	"baseline_chapter_count" integer,
	"baseline_updated_at" timestamp with time zone,
	"baseline_word_count" integer,
	"remote_chapter_count" integer,
	"remote_updated_at" timestamp with time zone,
	"remote_word_count" integer,
	"update_available" boolean DEFAULT false NOT NULL,
	"update_available_at" timestamp with time zone,
	"dismissed_remote_chapter_count" integer,
	"last_checked_at" timestamp with time zone,
	"pull_requested_at" timestamp with time zone,
	"last_pulled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fanfic_watches_site_chk" CHECK ("fanfic_watches"."site" in ('ao3', 'ffn', 'wattpad', 'unknown')),
	CONSTRAINT "fanfic_watches_baseline_chapter_nonneg_chk" CHECK ("fanfic_watches"."baseline_chapter_count" is null or "fanfic_watches"."baseline_chapter_count" >= 0),
	CONSTRAINT "fanfic_watches_remote_chapter_nonneg_chk" CHECK ("fanfic_watches"."remote_chapter_count" is null or "fanfic_watches"."remote_chapter_count" >= 0),
	CONSTRAINT "fanfic_watches_baseline_word_nonneg_chk" CHECK ("fanfic_watches"."baseline_word_count" is null or "fanfic_watches"."baseline_word_count" >= 0),
	CONSTRAINT "fanfic_watches_remote_word_nonneg_chk" CHECK ("fanfic_watches"."remote_word_count" is null or "fanfic_watches"."remote_word_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "fanfic_watches" ADD CONSTRAINT "fanfic_watches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fanfic_watches" ADD CONSTRAINT "fanfic_watches_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fanfic_watches_user_book_uidx" ON "fanfic_watches" USING btree ("user_id","book_id");--> statement-breakpoint
CREATE INDEX "fanfic_watches_user_update_idx" ON "fanfic_watches" USING btree ("user_id","update_available");--> statement-breakpoint
CREATE INDEX "fanfic_watches_user_pull_idx" ON "fanfic_watches" USING btree ("user_id","pull_requested_at");--> statement-breakpoint
CREATE INDEX "fanfic_watches_enabled_checked_idx" ON "fanfic_watches" USING btree ("enabled","last_checked_at");--> statement-breakpoint
CREATE INDEX "fanfic_watches_book_idx" ON "fanfic_watches" USING btree ("book_id");
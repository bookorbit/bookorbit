CREATE TABLE "discovery_dismissals" (
	"user_id" integer NOT NULL,
	"work_hash" varchar(64) NOT NULL,
	"reason" varchar(8) DEFAULT 'hidden' NOT NULL,
	"work" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discovery_dismissals_user_id_work_hash_pk" PRIMARY KEY("user_id","work_hash")
);
--> statement-breakpoint
CREATE TABLE "discovery_mutes" (
	"user_id" integer NOT NULL,
	"kind" varchar(8) NOT NULL,
	"key" varchar(500) NOT NULL,
	"name" varchar(500) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discovery_mutes_user_id_kind_key_pk" PRIMARY KEY("user_id","kind","key")
);
--> statement-breakpoint
CREATE TABLE "discovery_saved" (
	"user_id" integer NOT NULL,
	"work_hash" varchar(64) NOT NULL,
	"work" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discovery_saved_user_id_work_hash_pk" PRIMARY KEY("user_id","work_hash")
);
--> statement-breakpoint
CREATE TABLE "discovery_seed_exclusions" (
	"user_id" integer NOT NULL,
	"book_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discovery_seed_exclusions_user_id_book_id_pk" PRIMARY KEY("user_id","book_id")
);
--> statement-breakpoint
ALTER TABLE "provider_metadata_cache" DROP CONSTRAINT "provider_metadata_cache_namespace_chk";--> statement-breakpoint
ALTER TABLE "discovery_dismissals" ADD CONSTRAINT "discovery_dismissals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_mutes" ADD CONSTRAINT "discovery_mutes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_saved" ADD CONSTRAINT "discovery_saved_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_seed_exclusions" ADD CONSTRAINT "discovery_seed_exclusions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_seed_exclusions" ADD CONSTRAINT "discovery_seed_exclusions_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "discovery_dismissals_user_created_idx" ON "discovery_dismissals" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "discovery_saved_user_created_idx" ON "discovery_saved" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "bm_discovery_title_idx" ON "book_metadata" USING btree (btrim(regexp_replace(lower(public.bookorbit_unaccent(replace(split_part(split_part(split_part("title", ':', 1), '(', 1), '[', 1), '&', ' and '))), '[[:space:][:punct:]]+', ' ', 'g')));--> statement-breakpoint
ALTER TABLE "provider_metadata_cache" ADD CONSTRAINT "provider_metadata_cache_namespace_chk" CHECK ("provider_metadata_cache"."namespace" in ('book', 'author', 'discover'));
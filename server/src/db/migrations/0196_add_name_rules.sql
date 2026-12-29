CREATE TABLE "genre_blocks" (
	"token" varchar(200) PRIMARY KEY NOT NULL,
	"books_changed" integer DEFAULT 0 NOT NULL,
	"blocked_by" integer,
	"blocked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "name_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" varchar(50) NOT NULL,
	"from_name" varchar(500) NOT NULL,
	"from_key" varchar(500) NOT NULL,
	"to_names" text[] NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "name_rules_kind_from_key_unique" UNIQUE("kind","from_key")
);
--> statement-breakpoint
CREATE TABLE "name_undos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" varchar(50) NOT NULL,
	"user_id" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "genre_blocks" ADD CONSTRAINT "genre_blocks_blocked_by_users_id_fk" FOREIGN KEY ("blocked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "name_rules" ADD CONSTRAINT "name_rules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "name_undos" ADD CONSTRAINT "name_undos_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "genre_blocks_blocked_by_idx" ON "genre_blocks" USING btree ("blocked_by");--> statement-breakpoint
CREATE INDEX "name_rules_created_at_idx" ON "name_rules" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "name_rules_created_by_idx" ON "name_rules" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "name_undos_expires_at_idx" ON "name_undos" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "name_undos_user_id_idx" ON "name_undos" USING btree ("user_id");
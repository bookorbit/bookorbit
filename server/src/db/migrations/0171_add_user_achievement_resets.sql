CREATE TABLE "user_achievement_resets" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"count_from" date NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"reset_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_achievement_resets_generation_chk" CHECK ("user_achievement_resets"."generation" >= 1)
);
--> statement-breakpoint
ALTER TABLE "user_achievement_resets" ADD CONSTRAINT "user_achievement_resets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
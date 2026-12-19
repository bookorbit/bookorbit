ALTER TABLE "remarkable_user_settings" ADD COLUMN IF NOT EXISTS "transport_mode" text DEFAULT 'cloud' NOT NULL;
--> statement-breakpoint
ALTER TABLE "remarkable_user_settings" ADD COLUMN IF NOT EXISTS "ssh_host" text;
--> statement-breakpoint
ALTER TABLE "remarkable_user_settings" ADD COLUMN IF NOT EXISTS "ssh_port" integer DEFAULT 22 NOT NULL;
--> statement-breakpoint
ALTER TABLE "remarkable_user_settings" ADD COLUMN IF NOT EXISTS "ssh_username" text DEFAULT 'root' NOT NULL;
--> statement-breakpoint
ALTER TABLE "remarkable_user_settings" ADD COLUMN IF NOT EXISTS "ssh_password" text;

CREATE TABLE "notification_channel_codes" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"channel_id" integer,
	"kind" varchar(20) NOT NULL,
	"code_hash" varchar(64) NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_channel_codes_kind_chk" CHECK ("notification_channel_codes"."kind" in ('email', 'telegram')),
	CONSTRAINT "notification_channel_codes_tries_chk" CHECK ("notification_channel_codes"."tries" >= 0)
);
--> statement-breakpoint
CREATE TABLE "notification_channels" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer,
	"service" varchar(20) NOT NULL,
	"name" varchar(100) NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secrets_enc" text,
	"base_channel_id" integer,
	"uses_shared" boolean DEFAULT false NOT NULL,
	"open_to_readers" boolean DEFAULT false NOT NULL,
	"reader_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"events" jsonb NOT NULL,
	"hide_details" boolean DEFAULT false NOT NULL,
	"locale" varchar(16),
	"body_template" text,
	"status" varchar(12) DEFAULT 'active' NOT NULL,
	"confirmed" boolean DEFAULT true NOT NULL,
	"pause_reason" varchar(40),
	"paused_at" timestamp with time zone,
	"failing_since" timestamp with time zone,
	"next_attempt_at" timestamp with time zone,
	"failed_tries" integer DEFAULT 0 NOT NULL,
	"rejected_in_a_row" integer DEFAULT 0 NOT NULL,
	"lease_owner" varchar(64),
	"lease_until" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"session_id" integer,
	"endpoint_hash" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_channels_service_chk" CHECK ("notification_channels"."service" in ('webhook', 'ntfy', 'discord', 'pushover', 'apprise', 'telegram', 'email', 'web_push')),
	CONSTRAINT "notification_channels_status_chk" CHECK ("notification_channels"."status" in ('active', 'off', 'paused', 'unconfirmed')),
	CONSTRAINT "notification_channels_confirmed_chk" CHECK (case "notification_channels"."status" when 'active' then "notification_channels"."confirmed" when 'unconfirmed' then not "notification_channels"."confirmed" else true end),
	CONSTRAINT "notification_channels_web_push_personal_chk" CHECK ("notification_channels"."service" <> 'web_push' or "notification_channels"."user_id" is not null),
	CONSTRAINT "notification_channels_uses_shared_personal_chk" CHECK (not "notification_channels"."uses_shared" or "notification_channels"."user_id" is not null),
	CONSTRAINT "notification_channels_open_to_readers_shared_chk" CHECK (not "notification_channels"."open_to_readers" or "notification_channels"."user_id" is null),
	CONSTRAINT "notification_channels_counts_nonnegative_chk" CHECK ("notification_channels"."failed_tries" >= 0 and "notification_channels"."rejected_in_a_row" >= 0 and "notification_channels"."skipped_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "notification_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" integer NOT NULL,
	"event" varchar(60) NOT NULL,
	"facts" jsonb NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"group_key" varchar(160),
	"recipient" varchar(320),
	"audience" jsonb,
	"status" varchar(12) DEFAULT 'waiting' NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"response_status" integer,
	"error_code" varchar(40),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "notification_deliveries_status_chk" CHECK ("notification_deliveries"."status" in ('waiting', 'sending', 'delivered', 'failed', 'dropped')),
	CONSTRAINT "notification_deliveries_counts_chk" CHECK ("notification_deliveries"."count" >= 1 and "notification_deliveries"."tries" >= 0)
);
--> statement-breakpoint
ALTER TABLE "notification_channel_codes" ADD CONSTRAINT "notification_channel_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channel_codes" ADD CONSTRAINT "notification_channel_codes_channel_id_notification_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."notification_channels"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_base_channel_id_notification_channels_id_fk" FOREIGN KEY ("base_channel_id") REFERENCES "public"."notification_channels"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_session_id_auth_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."auth_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_channel_id_notification_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."notification_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_channel_codes_user_kind_created_idx" ON "notification_channel_codes" USING btree ("user_id","kind","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "notification_channel_codes_channel_id_idx" ON "notification_channel_codes" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "notification_channel_codes_created_idx" ON "notification_channel_codes" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "notification_channels_user_id_idx" ON "notification_channels" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "notification_channels_base_channel_id_idx" ON "notification_channels" USING btree ("base_channel_id") WHERE "notification_channels"."base_channel_id" is not null;--> statement-breakpoint
CREATE INDEX "notification_channels_session_id_idx" ON "notification_channels" USING btree ("session_id") WHERE "notification_channels"."session_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_channels_endpoint_hash_uidx" ON "notification_channels" USING btree ("endpoint_hash");--> statement-breakpoint
CREATE INDEX "notification_deliveries_open_idx" ON "notification_deliveries" USING btree ("channel_id","due_at") WHERE "notification_deliveries"."status" in ('waiting', 'sending');--> statement-breakpoint
CREATE INDEX "notification_deliveries_problems_idx" ON "notification_deliveries" USING btree ("channel_id","created_at" DESC NULLS FIRST) WHERE "notification_deliveries"."status" in ('failed', 'dropped');--> statement-breakpoint
CREATE INDEX "notification_deliveries_channel_created_idx" ON "notification_deliveries" USING btree ("channel_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "notification_deliveries_created_idx" ON "notification_deliveries" USING btree ("created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "notification_deliveries_group_idx" ON "notification_deliveries" USING btree ("channel_id","group_key","finished_at");--> statement-breakpoint
CREATE INDEX "notification_deliveries_finished_idx" ON "notification_deliveries" USING btree ("finished_at") WHERE "notification_deliveries"."finished_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_deliveries_waiting_group_uidx" ON "notification_deliveries" USING btree ("channel_id","group_key",coalesce("recipient", '')) WHERE "notification_deliveries"."status" = 'waiting' and "notification_deliveries"."group_key" is not null;
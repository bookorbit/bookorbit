CREATE TABLE "ai_quota_waits" (
	"connection_id" integer NOT NULL,
	"model" varchar(200) NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"until" timestamp with time zone NOT NULL,
	"known" boolean NOT NULL,
	"message" text,
	"checked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ai_quota_waits_connection_id_model_pk" PRIMARY KEY("connection_id","model")
);
--> statement-breakpoint
ALTER TABLE "ai_quota_waits" ADD CONSTRAINT "ai_quota_waits_connection_id_ai_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ai_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_quota_waits_until_idx" ON "ai_quota_waits" USING btree ("until");
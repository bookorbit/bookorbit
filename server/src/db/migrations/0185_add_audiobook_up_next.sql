CREATE TABLE "audiobook_up_next_items" (
	"user_id" integer NOT NULL,
	"book_id" integer NOT NULL,
	"position" integer NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audiobook_up_next_items_user_id_book_id_pk" PRIMARY KEY("user_id","book_id")
);
--> statement-breakpoint
ALTER TABLE "audiobook_progress" ADD COLUMN "client_kind" text;--> statement-breakpoint
ALTER TABLE "audiobook_up_next_items" ADD CONSTRAINT "audiobook_up_next_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_up_next_items" ADD CONSTRAINT "audiobook_up_next_items_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audiobook_up_next_items_user_position_idx" ON "audiobook_up_next_items" USING btree ("user_id","position");--> statement-breakpoint
CREATE INDEX "audiobook_up_next_items_book_id_idx" ON "audiobook_up_next_items" USING btree ("book_id");
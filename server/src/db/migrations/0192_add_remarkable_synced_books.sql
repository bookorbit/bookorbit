CREATE TABLE IF NOT EXISTS "remarkable_synced_books" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"book_id" integer NOT NULL,
	"file_id" integer NOT NULL,
	"remote_id" text NOT NULL,
	"visible_name" text NOT NULL,
	"transport_mode" text DEFAULT 'ssh' NOT NULL,
	"last_synced_page" integer,
	"last_synced_percentage" real,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "remarkable_synced_books_user_file_unique" UNIQUE("user_id","file_id"),
	CONSTRAINT "remarkable_synced_books_user_remote_unique" UNIQUE("user_id","remote_id")
);
--> statement-breakpoint
ALTER TABLE "remarkable_synced_books" ADD CONSTRAINT "remarkable_synced_books_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "remarkable_synced_books" ADD CONSTRAINT "remarkable_synced_books_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "remarkable_synced_books" ADD CONSTRAINT "remarkable_synced_books_file_id_book_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."book_files"("id") ON DELETE cascade ON UPDATE no action;

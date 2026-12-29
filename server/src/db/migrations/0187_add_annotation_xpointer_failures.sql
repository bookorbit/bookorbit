CREATE TABLE "annotation_xpointer_failures" (
	"annotation_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"book_file_id" integer NOT NULL,
	"annotation_version" integer NOT NULL,
	"converter_version" integer NOT NULL,
	"retry_after" timestamp with time zone NOT NULL,
	CONSTRAINT "annotation_xpointer_failures_annotation_id_book_file_id_pk" PRIMARY KEY("annotation_id","book_file_id")
);
--> statement-breakpoint
ALTER TABLE "annotation_xpointer_failures" ADD CONSTRAINT "annotation_xpointer_failures_annotation_id_annotations_id_fk" FOREIGN KEY ("annotation_id") REFERENCES "public"."annotations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "annotation_xpointer_failures" ADD CONSTRAINT "annotation_xpointer_failures_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "annotation_xpointer_failures" ADD CONSTRAINT "annotation_xpointer_failures_book_file_id_book_files_id_fk" FOREIGN KEY ("book_file_id") REFERENCES "public"."book_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "annotation_xpointer_failures_file_idx" ON "annotation_xpointer_failures" USING btree ("book_file_id");
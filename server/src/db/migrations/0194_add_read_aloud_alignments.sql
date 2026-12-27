CREATE TABLE "read_aloud_alignment_audio_files" (
	"alignment_id" integer NOT NULL,
	"position" integer NOT NULL,
	"audio_file_id" integer NOT NULL,
	"file_hash" varchar(32) NOT NULL,
	"duration_seconds" double precision NOT NULL,
	CONSTRAINT "read_aloud_alignment_audio_files_alignment_id_position_pk" PRIMARY KEY("alignment_id","position")
);
--> statement-breakpoint
CREATE TABLE "read_aloud_alignments" (
	"id" serial PRIMARY KEY NOT NULL,
	"epub_file_id" integer NOT NULL,
	"epub_hash" varchar(32) NOT NULL,
	"job_id" uuid,
	"audio_file_count" integer NOT NULL,
	"chapters" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "read_aloud_alignments_audio_file_count_chk" CHECK ("read_aloud_alignments"."audio_file_count" > 0)
);
--> statement-breakpoint
ALTER TABLE "read_aloud_alignment_audio_files" ADD CONSTRAINT "read_aloud_alignment_audio_files_alignment_id_read_aloud_alignments_id_fk" FOREIGN KEY ("alignment_id") REFERENCES "public"."read_aloud_alignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "read_aloud_alignment_audio_files" ADD CONSTRAINT "read_aloud_alignment_audio_files_audio_file_id_book_files_id_fk" FOREIGN KEY ("audio_file_id") REFERENCES "public"."book_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "read_aloud_alignments" ADD CONSTRAINT "read_aloud_alignments_epub_file_id_book_files_id_fk" FOREIGN KEY ("epub_file_id") REFERENCES "public"."book_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "read_aloud_alignments" ADD CONSTRAINT "read_aloud_alignments_job_id_read_aloud_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."read_aloud_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "read_aloud_alignment_audio_files_file_uidx" ON "read_aloud_alignment_audio_files" USING btree ("alignment_id","audio_file_id");--> statement-breakpoint
CREATE INDEX "read_aloud_alignment_audio_files_audio_idx" ON "read_aloud_alignment_audio_files" USING btree ("audio_file_id");--> statement-breakpoint
CREATE UNIQUE INDEX "read_aloud_alignments_epub_file_uidx" ON "read_aloud_alignments" USING btree ("epub_file_id");--> statement-breakpoint
CREATE INDEX "read_aloud_alignments_job_idx" ON "read_aloud_alignments" USING btree ("job_id");
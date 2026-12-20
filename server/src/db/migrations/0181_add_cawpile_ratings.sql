ALTER TABLE "reading_attempts" ADD COLUMN "cawpile_variant" varchar(20);--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD COLUMN "cawpile_c" smallint;--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD COLUMN "cawpile_a" smallint;--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD COLUMN "cawpile_w" smallint;--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD COLUMN "cawpile_p" smallint;--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD COLUMN "cawpile_i" smallint;--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD COLUMN "cawpile_l" smallint;--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD COLUMN "cawpile_e" smallint;--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD COLUMN "cawpile_score_tenths" smallint GENERATED ALWAYS AS (round((cawpile_c + cawpile_a + cawpile_w + cawpile_p + cawpile_i + cawpile_l + cawpile_e) * 10 / 7.0)::smallint) STORED;--> statement-breakpoint
ALTER TABLE "user_book_ratings" ADD COLUMN "cawpile_variant" varchar(20);--> statement-breakpoint
ALTER TABLE "user_book_ratings" ADD COLUMN "cawpile_c" smallint;--> statement-breakpoint
ALTER TABLE "user_book_ratings" ADD COLUMN "cawpile_a" smallint;--> statement-breakpoint
ALTER TABLE "user_book_ratings" ADD COLUMN "cawpile_w" smallint;--> statement-breakpoint
ALTER TABLE "user_book_ratings" ADD COLUMN "cawpile_p" smallint;--> statement-breakpoint
ALTER TABLE "user_book_ratings" ADD COLUMN "cawpile_i" smallint;--> statement-breakpoint
ALTER TABLE "user_book_ratings" ADD COLUMN "cawpile_l" smallint;--> statement-breakpoint
ALTER TABLE "user_book_ratings" ADD COLUMN "cawpile_e" smallint;--> statement-breakpoint
ALTER TABLE "user_book_ratings" ADD COLUMN "cawpile_score_tenths" smallint GENERATED ALWAYS AS (round((cawpile_c + cawpile_a + cawpile_w + cawpile_p + cawpile_i + cawpile_l + cawpile_e) * 10 / 7.0)::smallint) STORED;--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD CONSTRAINT "reading_attempts_cawpile_variant_chk" CHECK ("reading_attempts"."cawpile_variant" is null or "reading_attempts"."cawpile_variant" in ('fiction', 'nonfiction'));--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD CONSTRAINT "reading_attempts_cawpile_complete_chk" CHECK (num_nulls("reading_attempts"."cawpile_variant", "reading_attempts"."cawpile_c", "reading_attempts"."cawpile_a", "reading_attempts"."cawpile_w", "reading_attempts"."cawpile_p", "reading_attempts"."cawpile_i", "reading_attempts"."cawpile_l", "reading_attempts"."cawpile_e") in (0, 8));--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD CONSTRAINT "reading_attempts_cawpile_range_chk" CHECK (least("reading_attempts"."cawpile_c", "reading_attempts"."cawpile_a", "reading_attempts"."cawpile_w", "reading_attempts"."cawpile_p", "reading_attempts"."cawpile_i", "reading_attempts"."cawpile_l", "reading_attempts"."cawpile_e") >= 1 and greatest("reading_attempts"."cawpile_c", "reading_attempts"."cawpile_a", "reading_attempts"."cawpile_w", "reading_attempts"."cawpile_p", "reading_attempts"."cawpile_i", "reading_attempts"."cawpile_l", "reading_attempts"."cawpile_e") <= 10);--> statement-breakpoint
ALTER TABLE "user_book_ratings" ADD CONSTRAINT "user_book_ratings_cawpile_variant_chk" CHECK ("user_book_ratings"."cawpile_variant" is null or "user_book_ratings"."cawpile_variant" in ('fiction', 'nonfiction'));--> statement-breakpoint
ALTER TABLE "user_book_ratings" ADD CONSTRAINT "user_book_ratings_cawpile_complete_chk" CHECK (num_nulls("user_book_ratings"."cawpile_variant", "user_book_ratings"."cawpile_c", "user_book_ratings"."cawpile_a", "user_book_ratings"."cawpile_w", "user_book_ratings"."cawpile_p", "user_book_ratings"."cawpile_i", "user_book_ratings"."cawpile_l", "user_book_ratings"."cawpile_e") in (0, 8));--> statement-breakpoint
ALTER TABLE "user_book_ratings" ADD CONSTRAINT "user_book_ratings_cawpile_range_chk" CHECK (least("user_book_ratings"."cawpile_c", "user_book_ratings"."cawpile_a", "user_book_ratings"."cawpile_w", "user_book_ratings"."cawpile_p", "user_book_ratings"."cawpile_i", "user_book_ratings"."cawpile_l", "user_book_ratings"."cawpile_e") >= 1 and greatest("user_book_ratings"."cawpile_c", "user_book_ratings"."cawpile_a", "user_book_ratings"."cawpile_w", "user_book_ratings"."cawpile_p", "user_book_ratings"."cawpile_i", "user_book_ratings"."cawpile_l", "user_book_ratings"."cawpile_e") <= 10);
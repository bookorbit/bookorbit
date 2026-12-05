ALTER TABLE "custom_metadata_fields" DROP CONSTRAINT "custom_metadata_fields_type_chk";--> statement-breakpoint
ALTER TABLE "custom_metadata_fields" ADD CONSTRAINT "custom_metadata_fields_type_chk" CHECK ("custom_metadata_fields"."type" in ('text', 'url', 'number', 'date', 'boolean', 'list'));--> statement-breakpoint
ALTER TABLE "book_custom_metadata_values" ADD COLUMN "value_json" jsonb;--> statement-breakpoint
ALTER TABLE "book_custom_metadata_values" DROP CONSTRAINT "book_custom_metadata_values_single_value_chk";--> statement-breakpoint
ALTER TABLE "book_custom_metadata_values" ADD CONSTRAINT "book_custom_metadata_values_single_value_chk" CHECK ((
        ("book_custom_metadata_values"."value_text" is not null)::int +
        ("book_custom_metadata_values"."value_number" is not null)::int +
        ("book_custom_metadata_values"."value_date" is not null)::int +
        ("book_custom_metadata_values"."value_boolean" is not null)::int +
        ("book_custom_metadata_values"."value_json" is not null)::int
      ) <= 1);

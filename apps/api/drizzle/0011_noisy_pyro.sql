-- Events were stored as a JSON string holding the array. Unwrap them, and sign the new form so the
-- next refresh sees no change. Rows that jsonb rejects stay as they are: the app still reads them.
UPDATE "plannings_backup" SET
	"events" = ("events" #>> '{}')::jsonb,
	"signature" = md5(("events" #>> '{}')::jsonb::text)
WHERE jsonb_typeof("events") = 'string' AND pg_input_is_valid("events" #>> '{}', 'jsonb');--> statement-breakpoint
ALTER TABLE "plannings_backup" ADD COLUMN "fetched_at" timestamp with time zone;

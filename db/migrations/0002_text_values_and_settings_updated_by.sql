ALTER TABLE "audit_logs" ALTER COLUMN "old_value" SET DATA TYPE text USING "old_value" #>> '{}';--> statement-breakpoint
ALTER TABLE "audit_logs" ALTER COLUMN "new_value" SET DATA TYPE text USING "new_value" #>> '{}';--> statement-breakpoint
ALTER TABLE "settings" ALTER COLUMN "value" SET DATA TYPE text USING "value" #>> '{}';--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "updated_by" text DEFAULT 'System' NOT NULL;
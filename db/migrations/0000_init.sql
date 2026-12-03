CREATE TYPE "public"."payment_mode" AS ENUM('Cash', 'UPI');--> statement-breakpoint
CREATE TYPE "public"."record_status" AS ENUM('Active', 'Cancelled');--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('SuperAdmin', 'Admin', 'Volunteer', 'Viewer');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('Active', 'Disabled');--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text,
	"user_name" text DEFAULT 'System' NOT NULL,
	"action" text NOT NULL,
	"module" text NOT NULL,
	"record_id" text,
	"old_value" jsonb,
	"new_value" jsonb
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "categories_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "counters" (
	"key" text PRIMARY KEY NOT NULL,
	"value" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "donations" (
	"id" text PRIMARY KEY NOT NULL,
	"receipt_id" text NOT NULL,
	"event_id" integer NOT NULL,
	"donor_name" text NOT NULL,
	"phone" text,
	"amount" numeric(12, 2) NOT NULL,
	"payment_mode" "payment_mode" NOT NULL,
	"upi_ref" text,
	"collector_id" text NOT NULL,
	"purpose" text DEFAULT 'General' NOT NULL,
	"remarks" text,
	"proof_url" text,
	"status" "record_status" DEFAULT 'Active' NOT NULL,
	"cancel_reason" text,
	"transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "donations_receipt_id_unique" UNIQUE("receipt_id"),
	CONSTRAINT "donations_transaction_id_unique" UNIQUE("transaction_id"),
	CONSTRAINT "donations_amount_range" CHECK ("donations"."amount" > 0 and "donations"."amount" <= 9999999)
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" serial PRIMARY KEY NOT NULL,
	"year" integer NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "events_year_unique" UNIQUE("year")
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" text PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"category_id" integer NOT NULL,
	"description" text NOT NULL,
	"vendor" text,
	"amount" numeric(12, 2) NOT NULL,
	"paid_by_id" text NOT NULL,
	"bill_url" text,
	"status" "record_status" DEFAULT 'Active' NOT NULL,
	"cancel_reason" text,
	"transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expenses_transaction_id_unique" UNIQUE("transaction_id"),
	CONSTRAINT "expenses_amount_range" CHECK ("expenses"."amount" > 0 and "expenses"."amount" <= 9999999)
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"full_name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text,
	"role" "role" DEFAULT 'Volunteer' NOT NULL,
	"status" "user_status" DEFAULT 'Active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donations" ADD CONSTRAINT "donations_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donations" ADD CONSTRAINT "donations_collector_id_users_id_fk" FOREIGN KEY ("collector_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_paid_by_id_users_id_fk" FOREIGN KEY ("paid_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_logs_at_idx" ON "audit_logs" USING btree ("at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_logs_record_idx" ON "audit_logs" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "donations_event_created_idx" ON "donations" USING btree ("event_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "donations_donor_name_idx" ON "donations" USING btree (lower("donor_name"));--> statement-breakpoint
CREATE INDEX "donations_collector_idx" ON "donations" USING btree ("collector_id");--> statement-breakpoint
CREATE INDEX "expenses_event_created_idx" ON "expenses" USING btree ("event_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "expenses_category_idx" ON "expenses" USING btree ("category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_key" ON "users" USING btree (lower("email"));
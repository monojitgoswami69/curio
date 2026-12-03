ALTER TABLE "dashboard_users" ADD COLUMN "token_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "dashboard_users" ADD COLUMN "reset_token_hash" varchar(128);--> statement-breakpoint
ALTER TABLE "dashboard_users" ADD COLUMN "reset_token_expires" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "student_users" ADD COLUMN "token_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "student_users" ADD COLUMN "reset_token_hash" varchar(128);--> statement-breakpoint
ALTER TABLE "student_users" ADD COLUMN "reset_token_expires" timestamp with time zone;
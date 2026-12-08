ALTER TABLE "assignments" ADD COLUMN "opens_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "assignments" ADD COLUMN "result_release" varchar(20) DEFAULT 'immediate' NOT NULL;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_result_release_check" CHECK ("result_release" IN ('immediate', 'after_close', 'manual'));--> statement-breakpoint
ALTER TABLE "assignments" ADD COLUMN "results_released_at" timestamp with time zone;

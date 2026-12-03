CREATE TABLE "assignment_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assignment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"answers" jsonb NOT NULL,
	"score" integer NOT NULL,
	"percentage" integer NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "assignment_submissions_unique_attempt" UNIQUE("assignment_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_by" uuid NOT NULL,
	"title" varchar(255) NOT NULL,
	"description" text,
	"subject" varchar(200) NOT NULL,
	"stream" varchar(100) NOT NULL,
	"semester" varchar(20) NOT NULL,
	"section" varchar(50) NOT NULL,
	"questions" jsonb NOT NULL,
	"num_questions" integer NOT NULL,
	"due_at" timestamp with time zone,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "concept_mastery" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"subject" varchar(200) NOT NULL,
	"p_known" real DEFAULT 0.15 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"correct_count" integer DEFAULT 0 NOT NULL,
	"last_outcome" varchar(12),
	"updated_at" timestamp with time zone DEFAULT now(),
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "concept_mastery_user_subject_key" UNIQUE("user_id","subject")
);
--> statement-breakpoint
CREATE TABLE "document_concepts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"term" varchar(200) NOT NULL,
	"definition" text,
	"page" integer,
	"created_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "highlights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"chunk_id" uuid,
	"page" integer,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "feedback" varchar(8);--> statement-breakpoint
ALTER TABLE "query_logs" ADD COLUMN "gap_reason" varchar(20);--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_assignment_id_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_user_id_student_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."student_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_created_by_dashboard_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."dashboard_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "concept_mastery" ADD CONSTRAINT "concept_mastery_user_id_student_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."student_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_concepts" ADD CONSTRAINT "document_concepts_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlights" ADD CONSTRAINT "highlights_user_id_student_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."student_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlights" ADD CONSTRAINT "highlights_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlights" ADD CONSTRAINT "highlights_chunk_id_document_chunks_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."document_chunks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_assignment_submissions_assignment" ON "assignment_submissions" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "idx_assignments_created_by" ON "assignments" USING btree ("created_by","created_at");--> statement-breakpoint
CREATE INDEX "idx_assignments_scope" ON "assignments" USING btree ("stream","semester","section","subject");--> statement-breakpoint
CREATE INDEX "idx_mastery_user_pknown" ON "concept_mastery" USING btree ("user_id","p_known");--> statement-breakpoint
CREATE INDEX "idx_doc_concepts_document" ON "document_concepts" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "idx_highlights_user" ON "highlights" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_highlights_document" ON "highlights" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "idx_query_logs_gap" ON "query_logs" USING btree ("gap_reason","created_at");
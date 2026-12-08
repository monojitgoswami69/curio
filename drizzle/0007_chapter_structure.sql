CREATE TABLE "document_chapters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"chapter_index" integer NOT NULL,
	"title" varchar(255) NOT NULL,
	"start_page" integer NOT NULL,
	"end_page" integer NOT NULL,
	"detection_method" varchar(40) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "document_chapters_document_index_key" UNIQUE("document_id","chapter_index")
);
--> statement-breakpoint
ALTER TABLE "document_chunks" ADD COLUMN "chapter_id" uuid;--> statement-breakpoint
ALTER TABLE "document_chapters" ADD CONSTRAINT "document_chapters_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_document_chapters_doc_page" ON "document_chapters" USING btree ("document_id","start_page","end_page");--> statement-breakpoint
ALTER TABLE "document_chunks" ADD CONSTRAINT "document_chunks_chapter_id_document_chapters_id_fk" FOREIGN KEY ("chapter_id") REFERENCES "public"."document_chapters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_chunks_chapter" ON "document_chunks" USING btree ("document_id","chapter_id","chunk_index");
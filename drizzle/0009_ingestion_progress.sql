ALTER TABLE "documents" ADD COLUMN "processing_stage" varchar(32);--> statement-breakpoint
-- Older reindex handlers could enqueue twice. Retain the history and let the
-- most recent active job finish; superseded jobs cannot be claimed or retried.
WITH active AS (
  SELECT id, row_number() OVER (PARTITION BY document_id ORDER BY created_at DESC NULLS LAST, id DESC) AS n
  FROM ingestion_jobs WHERE status IN ('pending', 'running')
)
UPDATE ingestion_jobs SET status = 'superseded', locked_at = NULL, updated_at = now(),
  error = 'Superseded by a newer ingestion job for this document'
FROM active WHERE ingestion_jobs.id = active.id AND active.n > 1;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_ingestion_jobs_active_document" ON "ingestion_jobs" ("document_id") WHERE status IN ('pending', 'running');

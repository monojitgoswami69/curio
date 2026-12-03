DROP INDEX "idx_chunks_embedding";--> statement-breakpoint
ALTER TABLE "document_chunks" DROP COLUMN "embedding";--> statement-breakpoint
ALTER TABLE "document_chunks" ADD COLUMN "embedding_local" vector(384);--> statement-breakpoint
CREATE INDEX "idx_chunks_embedding_local" ON "document_chunks" USING hnsw ("embedding_local" vector_cosine_ops);

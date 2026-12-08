# Archived standalone embedding service

This code is not part of Curio's current runtime. The supported application backend is `optimized-worker/`, which owns embedding, chat/RAG, ingestion, and generation.

The archive remains because historical benchmark runners in `benchmark/run_local_benchmarks.py` and `benchmark/rag_matrix/compose.yaml` use this implementation to reproduce measurements recorded in the adjacent reports. Do not deploy this archive for a new Curio environment.

Current local and hosted run instructions are in [`../../optimized-worker/DEPLOYMENT.md`](../../optimized-worker/DEPLOYMENT.md).

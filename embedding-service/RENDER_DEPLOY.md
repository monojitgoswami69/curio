# Standalone service deployment retired

The standalone embedding service is no longer the deployment target. Embedding inference, RAG, chat, generation, and ingestion now run in the unified Python backend under [`optimized-worker/`](../optimized-worker/).

Use the root [`render.yaml`](../render.yaml) Blueprint and follow [`optimized-worker/DEPLOYMENT.md`](../optimized-worker/DEPLOYMENT.md). Do not create a second Render service from this directory; the Dockerfile and backend modules here remain as historical benchmark/reference material while the unified backend cutover is validated.

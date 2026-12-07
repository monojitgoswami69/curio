FROM python:3.11-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 TOKENIZERS_PARALLELISM=false OMP_NUM_THREADS=1
WORKDIR /bench
RUN pip install --no-cache-dir fastapi uvicorn onnxruntime onnx onnxconverter-common tokenizers numpy httpx 'psycopg[binary]'
COPY serve.py /bench/serve.py
EXPOSE 8100
CMD ["python", "/bench/serve.py"]

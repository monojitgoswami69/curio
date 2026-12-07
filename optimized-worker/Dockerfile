FROM python:3.11-slim

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/app \
    TRANSFORMERS_CACHE=/tmp/huggingface/hub \
    HF_HOME=/tmp/huggingface

# Install system dependencies for OCR & document parsing
RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr \
    tesseract-ocr-eng \
    tesseract-ocr-hin \
    libmupdf-dev \
    build-essential \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Install lean PyTorch CPU build
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch

# Install python dependencies
COPY requirements.txt requirements-common.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# Copy worker application
COPY worker/ ./worker/

CMD ["python", "-m", "worker.api.supervisor"]

FROM python:3.11-slim

WORKDIR /app

# Instala dependências do sistema para o PostgreSQL
RUN apt-get update && apt-get install -y \
    libpq-dev \
    gcc \
    tesseract-ocr \
    tesseract-ocr-por \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# Usa a porta fornecida pela plataforma, mantendo 8000 no Docker Compose local.
# O gerenciador de WebSocket mantém as conexões em memória; um worker evita
# que o webhook seja atendido por um processo diferente do cliente conectado.
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1"]

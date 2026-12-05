# Stage 1: Build React + Three.js frontend
FROM node:22-alpine AS frontend-builder

WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci --no-audit --no-fund || npm install --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# Stage 2: Python FastAPI runtime
FROM python:3.12-slim AS runtime

ARG UID=1000
ARG GID=1000

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOST=0.0.0.0 \
    PORT=8080 \
    CALIBRE_LIBRARY_PATH=/calibre-library \
    CWA_APP_DB_PATH=/cwa/app.db \
    CACHE_DIR=/data/cache \
    STATIC_DIR=/app/static

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl fonts-dejavu-core libwebp7 libjpeg62-turbo zlib1g \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd -g "${GID}" librarium \
    && useradd -u "${UID}" -g "${GID}" -m -s /usr/sbin/nologin librarium

WORKDIR /app

COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/app ./app
COPY --from=frontend-builder /build/frontend/dist ./static

RUN mkdir -p /data/cache /tmp/librarium-db \
    && chown -R "${UID}:${GID}" /app /data/cache /tmp/librarium-db

USER "${UID}:${GID}"

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers", "--forwarded-allow-ips", "*"]

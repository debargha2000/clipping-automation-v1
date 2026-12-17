FROM node:24-bookworm-slim AS base

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg python3 python3-venv python3-pip ca-certificates curl tini \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN npm run build || true
RUN python3 -m venv .venv && .venv/bin/pip install --no-cache-dir -r requirements.txt

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    CLIPSMITH_DATA_DIR=/app/data

EXPOSE 3001
VOLUME ["/app/data"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server/index.js"]


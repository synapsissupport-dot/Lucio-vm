# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS builder

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    ca-certificates \
    git \
    python3 \
    python3-pip \
    python3-venv \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY . /tmp/ctx/
RUN mkdir -p /app/lucio-vm && \
    if [ -f /tmp/ctx/lucio_vm_v2.zip ]; then \
      mkdir -p /tmp/extracted && \
      python3 -m zipfile -e /tmp/ctx/lucio_vm_v2.zip /tmp/extracted && \
      ITEMS="$(ls -A /tmp/extracted)" && \
      if [ "$(printf '%s\n' "$ITEMS" | wc -l)" -eq 1 ] && [ -d "/tmp/extracted/$ITEMS" ]; then \
        cp -r "/tmp/extracted/$ITEMS"/. /app/lucio-vm/; \
      else \
        cp -r /tmp/extracted/. /app/lucio-vm/; \
      fi; \
    elif [ -f /tmp/ctx/lucio_sdf_fast.cpp ] || [ -f /tmp/ctx/paint_pbr_hd.py ] || [ -f /tmp/ctx/server.mjs ]; then \
      cp -r /tmp/ctx/. /app/lucio-vm/; \
    elif [ -d /tmp/ctx/Lucio-vm ]; then \
      cp -r /tmp/ctx/Lucio-vm/. /app/lucio-vm/; \
    elif [ -d /tmp/ctx/lucio-vm ]; then \
      cp -r /tmp/ctx/lucio-vm/. /app/lucio-vm/; \
    elif [ -d /tmp/ctx/lucio_vm_v2 ]; then \
      cp -r /tmp/ctx/lucio_vm_v2/. /app/lucio-vm/; \
    else \
      git clone --depth 1 https://github.com/synapsissupport-dot/Lucio-vm.git /app/lucio-vm; \
    fi && \
    if [ -f /tmp/ctx/server.mjs ] && [ ! -f /app/lucio-vm/server.mjs ]; then \
      cp /tmp/ctx/server.mjs /app/lucio-vm/server.mjs; \
    fi && \
    echo "=== /app/lucio-vm layout ===" && find /app/lucio-vm -maxdepth 3

RUN CPP_FILE="$(find /app/lucio-vm -type f -name 'lucio_sdf_fast.cpp' | head -n 1)" && \
    test -n "$CPP_FILE" || (echo "ERROR: lucio_sdf_fast.cpp not found" && exit 1) && \
    g++ -O3 -std=c++17 -pthread "$CPP_FILE" -o /usr/local/bin/lucio_sdf_fast

RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir --upgrade pip numpy pillow \
    && REQ_FILE="$(find /app/lucio-vm -maxdepth 2 -type f -name 'requirements.txt' | head -n 1)" \
    && if [ -n "$REQ_FILE" ]; then \
         /opt/venv/bin/pip install --no-cache-dir -r "$REQ_FILE"; \
       fi

RUN PKG_FILE="$(find /app/lucio-vm -maxdepth 2 -type f -name 'package.json' | head -n 1)" \
    && if [ -n "$PKG_FILE" ]; then \
      cd "$(dirname "$PKG_FILE")" && \
      if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi; \
    fi

# --- Runtime stage ---
FROM node:22-bookworm-slim AS runner

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PATH="/opt/venv/bin:/usr/local/bin:${PATH}" \
    PORT=8080

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    libstdc++6 \
    python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /usr/local/bin/lucio_sdf_fast /usr/local/bin/lucio_sdf_fast
COPY --from=builder /opt/venv /opt/venv
COPY --from=builder /app/lucio-vm /app/lucio-vm
COPY --from=builder /usr/local/bin/lucio_sdf_fast /app/lucio-vm/lucio_sdf_fast

RUN chmod +x /app/lucio-vm/lucio_sdf_fast && \
    printf '#!/bin/sh\n\
set -e\n\
cd /app/lucio-vm\n\
for f in server.mjs server.js index.mjs index.js app.mjs app.js main.mjs main.js; do\n\
  if [ -f "$f" ]; then exec node "$f"; fi\n\
done\n\
FOUND="$(find /app/lucio-vm -maxdepth 3 -type f -name "server.mjs" | head -n 1)"\n\
if [ -n "$FOUND" ]; then cd "$(dirname "$FOUND")" && exec node "$FOUND"; fi\n\
if [ -f package.json ] && node -e "const p=require(\"./package.json\"); process.exit(p.scripts && p.scripts.start ? 0 : 1)"; then\n\
  exec npm start\n\
fi\n\
for f in server.py app.py main.py; do\n\
  if [ -f "$f" ]; then exec python3 "$f"; fi\n\
done\n\
echo "ERROR: No entrypoint found in /app/lucio-vm"\n\
find /app/lucio-vm -maxdepth 3\n\
exit 1\n' > /usr/local/bin/start.sh && \
    chmod +x /usr/local/bin/start.sh && \
    useradd -m -u 10001 mcpuser && chown -R mcpuser:mcpuser /app

USER mcpuser

EXPOSE 8080

CMD ["/usr/local/bin/start.sh"]

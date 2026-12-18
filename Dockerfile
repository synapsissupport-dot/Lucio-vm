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

# Copy repo files if the builder has a real context; otherwise fall back to GitHub.
# Replace <YOUR_GITHUB_ORG>/<YOUR_REPO> if your repo URL differs.
COPY . /tmp/ctx/
RUN mkdir -p /app/lucio-vm && \
    if [ -f /tmp/ctx/paint_pbr_hd.py ]; then \
      cp -r /tmp/ctx/. /app/lucio-vm/; \
    elif [ -d /tmp/ctx/lucio-vm ]; then \
      cp -r /tmp/ctx/lucio-vm/. /app/lucio-vm/; \
    elif [ -d /tmp/ctx/lucio_vm_v2 ]; then \
      cp -r /tmp/ctx/lucio_vm_v2/. /app/lucio-vm/; \
    else \
      git clone --depth 1 https://github.com/YOUR_ORG/lucio-vm.git /app/lucio-vm; \
    fi

RUN g++ -O3 -std=c++17 -pthread \
    /app/lucio-vm/lucio_sdf_fast.cpp \
    -o /usr/local/bin/lucio_sdf_fast

RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir --upgrade pip \
    && if [ -f /app/lucio-vm/requirements.txt ]; then \
         /opt/venv/bin/pip install --no-cache-dir -r /app/lucio-vm/requirements.txt; \
       fi

RUN if [ -f /app/lucio-vm/package.json ]; then \
      cd /app/lucio-vm && npm ci --omit=dev; \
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

RUN useradd -m -u 10001 mcpuser && chown -R mcpuser:mcpuser /app
USER mcpuser

EXPOSE 8080

CMD ["node", "/app/lucio-vm/server.mjs"]

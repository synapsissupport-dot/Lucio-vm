# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS builder

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    ca-certificates \
    python3 \
    python3-pip \
    python3-venv \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Repo root contains the source files directly (no nested lucio-vm/ subfolder)
COPY lucio_vm.mjs lucio_cli.mjs lucio_hardsurface.mjs build_rust_ak47_v2.mjs \
     lucio_sdf_fast.cpp lucio_render_hq.py lucio_ref_diff.py lucio_paint.py \
     lucio_uv_guide.py lucio_project_paint.py paint_pbr_hd.py README.md \
     ./lucio-vm/

RUN g++ -O3 -std=c++17 -pthread \
    ./lucio-vm/lucio_sdf_fast.cpp \
    -o /usr/local/bin/lucio_sdf_fast

COPY requirements.txt* ./
RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir --upgrade pip \
    && if [ -f requirements.txt ]; then /opt/venv/bin/pip install --no-cache-dir -r requirements.txt; fi

COPY package*.json ./
RUN if [ -f package.json ]; then npm ci --omit=dev; fi
COPY server.mjs* ./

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
COPY --from=builder /app/lucio-vm ./lucio-vm
COPY --from=builder /app/node_modules* ./node_modules/
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/server.mjs* ./

RUN useradd -m -u 10001 mcpuser && chown -R mcpuser:mcpuser /app
USER mcpuser

EXPOSE 8080

CMD ["node", "server.mjs"]

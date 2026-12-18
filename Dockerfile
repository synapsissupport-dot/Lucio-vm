# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS builder

ENV DEBIAN_FRONTEND=noninteractive

# Install Python 3, pip, and C++ toolchain for lucio_sdf_fast.cpp
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    ca-certificates \
    python3 \
    python3-pip \
    python3-venv \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy archive contents
COPY lucio_vm_v2/ ./lucio_vm_v2/

# Compile C++ SDF engine (adjust output/flags if using pybind11 or shared library)
RUN g++ -O3 -std=c++17 -pthread \
    ./lucio_vm_v2/lucio_sdf_fast.cpp \
    -o /usr/local/bin/lucio_sdf_fast

# Optional: install Python dependencies if you add a requirements.txt
COPY requirements.txt* ./
RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir --upgrade pip \
    && if [ -f requirements.txt ]; then /opt/venv/bin/pip install --no-cache-dir -r requirements.txt; fi

# Copy Node MCP wrapper manifest & source (if present)
COPY package*.json ./
RUN if [ -f package.json ]; then npm ci --omit=dev; fi
COPY server.mjs* ./

# --- Runtime stage ---
FROM node:22-bookworm-slim AS runner

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PATH="/opt/venv/bin:/usr/local/bin:${PATH}" \
    PORT=8080

# Runtime libs only (no compiler needed at runtime)
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    libstdc++6 \
    python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /usr/local/bin/lucio_sdf_fast /usr/local/bin/lucio_sdf_fast
COPY --from=builder /opt/venv /opt/venv
COPY --from=builder /app/lucio_vm_v2 ./lucio_vm_v2
COPY --from=builder /app/node_modules* ./node_modules/
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/server.mjs* ./

# Non-root user for Fly.io security
RUN useradd -m -u 10001 mcpuser && chown -R mcpuser:mcpuser /app
USER mcpuser

EXPOSE 8080

# Replace with your Streamable HTTP / SSE MCP entrypoint
CMD ["node", "server.mjs"]

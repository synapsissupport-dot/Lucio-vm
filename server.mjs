import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(__dirname, "lucio_cli.mjs");
const SDF_BIN = path.join(__dirname, "lucio_sdf_fast");
const PORT = Number(process.env.PORT || 8080);

const TOOLS = [
  {
    name: "lucio_status",
    description:
      "Check lucio-vm server health, available scripts, and whether the native C++ lucio_sdf_fast accelerator is active.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "lucio_build_scene",
    description:
      "Build a procedural 3D scene JSON spec with lucio_cli.mjs. Returns the geometry report, plus optional 4-view preview and custom-orbit compare PNG images. Set includeModelBase64 to true only if you need the raw GLB/STL/OBJ bytes.",
    inputSchema: {
      type: "object",
      required: ["scene"],
      properties: {
        scene: {
          type: "object",
          description: "Lucio scene JSON specification (parts, materials, SDF ops, etc.).",
        },
        format: {
          type: "string",
          enum: ["glb", "stl", "obj"],
          default: "glb",
        },
        tex: {
          type: "number",
          description: "Texture resolution (e.g. 256, 512, 1024).",
          default: 512,
        },
        preview: {
          type: "boolean",
          description: "Render a 4-view turnaround preview PNG.",
          default: true,
        },
        compare: {
          type: "boolean",
          description: "Render a custom-orbit compare view PNG.",
          default: false,
        },
        az: { type: "number", default: -32 },
        el: { type: "number", default: 15 },
        fov: { type: "number", default: 1.18 },
        grid: { type: "boolean", default: false },
        bg: {
          type: "array",
          items: { type: "number" },
          minItems: 3,
          maxItems: 3,
          default: [212, 198, 228],
        },
        includeModelBase64: {
          type: "boolean",
          description: "Include raw base64-encoded model file bytes in the response.",
          default: false,
        },
      },
    },
  },
  {
    name: "lucio_uv_guide",
    description:
      "Generate a UV guide PNG for a named part in a Lucio scene spec (use only when authoring custom textures or fixing UV alignment).",
    inputSchema: {
      type: "object",
      required: ["scene", "partName"],
      properties: {
        scene: { type: "object", description: "Lucio scene JSON specification." },
        partName: { type: "string", description: "Exact part.name to render a UV guide for." },
        tex: { type: "number", description: "UV sheet size (256-1024).", default: 512 },
      },
    },
  },
];

function setCORS(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version"
  );
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
}

function sendJSON(res, code, data, extraHeaders = {}) {
  setCORS(res);
  res.writeHead(code, { "Content-Type": "application/json", ...extraHeaders });
  res.end(JSON.stringify(data));
}

function readJSONBody(req, limitBytes = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : null);
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

async function runBuild(params) {
  if (!params || !params.scene || typeof params.scene !== "object") {
    throw new Error("Missing 'scene' object");
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lucio-"));
  try {
    const scenePath = path.join(tmpDir, "scene.json");
    fs.writeFileSync(scenePath, JSON.stringify(params.scene));

    const format = ["glb", "stl", "obj"].includes(params.format) ? params.format : "glb";
    const outPath = path.join(tmpDir, `model.${format}`);
    const args = [CLI, scenePath, "--out", outPath, "--tex", String(params.tex ?? 512)];

    const previewPath = params.preview ? path.join(tmpDir, "preview.png") : null;
    const comparePath = params.compare ? path.join(tmpDir, "compare.png") : null;

    if (previewPath) args.push("--preview", previewPath);
    if (comparePath) {
      args.push(
        "--compare", comparePath,
        "--az", String(params.az ?? -32),
        "--el", String(params.el ?? 15),
        "--fov", String(params.fov ?? 1.18)
      );
      if (params.grid) args.push("--grid");
      if (Array.isArray(params.bg)) args.push("--bg", params.bg.join(","));
    }

    const { stdout } = await execFileAsync("node", args, {
      maxBuffer: 32 * 1024 * 1024,
      timeout: 120_000,
    });

    const report = JSON.parse(stdout);
    const result = { report, format };

    if (fs.existsSync(outPath)) {
      const buf = fs.readFileSync(outPath);
      result.modelBytes = buf.byteLength;
      if (params.includeModelBase64) {
        result.modelBase64 = buf.toString("base64");
      }
    }
    if (previewPath && fs.existsSync(previewPath)) {
      result.previewBase64 = fs.readFileSync(previewPath).toString("base64");
    }
    if (comparePath && fs.existsSync(comparePath)) {
      result.compareBase64 = fs.readFileSync(comparePath).toString("base64");
    }
    return result;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runUVGuide(params) {
  if (!params?.scene || typeof params.scene !== "object") {
    throw new Error("Missing 'scene' object");
  }
  if (!params.partName || typeof params.partName !== "string") {
    throw new Error("Missing 'partName' string");
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lucio-uv-"));
  try {
    const scenePath = path.join(tmpDir, "scene.json");
    const uvOut = path.join(tmpDir, "uv_guide.png");
    fs.writeFileSync(scenePath, JSON.stringify(params.scene));

    const { stdout } = await execFileAsync(
      "node",
      [
        CLI,
        scenePath,
        "--uv-guide",
        params.partName,
        "--uv-out",
        uvOut,
        "--tex",
        String(params.tex ?? 512),
      ],
      { maxBuffer: 16 * 1024 * 1024, timeout: 60_000 }
    );

    if (!fs.existsSync(uvOut)) {
      throw new Error("UV guide PNG was not generated");
    }
    return {
      log: stdout.trim(),
      uvBase64: fs.readFileSync(uvOut).toString("base64"),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function handleToolCall(name, args = {}) {
  if (name === "lucio_status") {
    const files = fs.readdirSync(__dirname).filter((f) => /\.(mjs|py|cpp)$/.test(f));
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              ok: true,
              service: "lucio-vm",
              sdfBinary: fs.existsSync(SDF_BIN),
              files,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  if (name === "lucio_build_scene") {
    const res = await runBuild({ preview: true, ...args });
    const content = [
      {
        type: "text",
        text: JSON.stringify(
          {
            report: res.report,
            format: res.format,
            modelBytes: res.modelBytes,
            ...(res.modelBase64 ? { modelBase64: res.modelBase64 } : {}),
          },
          null,
          2
        ),
      },
    ];
    if (res.previewBase64) {
      content.push({ type: "image", data: res.previewBase64, mimeType: "image/png" });
    }
    if (res.compareBase64) {
      content.push({ type: "image", data: res.compareBase64, mimeType: "image/png" });
    }
    return { content };
  }

  if (name === "lucio_uv_guide") {
    const res = await runUVGuide(args);
    return {
      content: [
        { type: "text", text: res.log || `UV guide generated for ${args.partName}` },
        { type: "image", data: res.uvBase64, mimeType: "image/png" },
      ],
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

async function handleRPC(msg) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
    return {
      jsonrpc: "2.0",
      id: msg?.id ?? null,
      error: { code: -32600, message: "Invalid Request" },
    };
  }

  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }

  try {
    if (method === "initialize") {
      const protocolVersion = params?.protocolVersion || "2025-03-26";
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "lucio-vm", version: "2.0.0" },
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    }

    if (method === "tools/call") {
      try {
        const out = await handleToolCall(params?.name, params?.arguments || {});
        return { jsonrpc: "2.0", id, result: out };
      } catch (toolErr) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: toolErr.message || String(toolErr) }],
            isError: true,
          },
        };
      }
    }

    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: err.message || String(err) },
    };
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "OPTIONS") {
    setCORS(res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
    return sendJSON(res, 200, {
      ok: true,
      service: "lucio-vm",
      mcp: "/mcp",
      sdfBinary: fs.existsSync(SDF_BIN),
    });
  }

  if (url.pathname === "/mcp") {
    if (req.method === "DELETE") {
      setCORS(res);
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === "GET") {
      setCORS(res);
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method Not Allowed: use POST /mcp" }));
      return;
    }

    if (req.method === "POST") {
      let body;
      try {
        body = await readJSONBody(req);
      } catch (e) {
        return sendJSON(res, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
      }

      const sessionId = req.headers["mcp-session-id"] || crypto.randomUUID();

      if (Array.isArray(body)) {
        const responses = (await Promise.all(body.map(handleRPC))).filter(Boolean);
        if (responses.length === 0) {
          setCORS(res);
          res.writeHead(202, { "Mcp-Session-Id": sessionId });
          res.end();
          return;
        }
        return sendJSON(res, 200, responses, { "Mcp-Session-Id": sessionId });
      }

      const response = await handleRPC(body);
      if (!response) {
        setCORS(res);
        res.writeHead(202, { "Mcp-Session-Id": sessionId });
        res.end();
        return;
      }
      return sendJSON(res, 200, response, { "Mcp-Session-Id": sessionId });
    }
  }

  if (req.method === "POST" && url.pathname === "/build") {
    try {
      const body = await readJSONBody(req);
      const resData = await runBuild({ includeModelBase64: true, ...body });
      return sendJSON(res, 200, resData);
    } catch (err) {
      return sendJSON(res, 500, { error: err.message || String(err) });
    }
  }

  return sendJSON(res, 404, { error: "Not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`lucio-vm listening on http://0.0.0.0:${PORT} (MCP at /mcp)`);
});

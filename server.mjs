import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(__dirname, "lucio_cli.mjs");
const SDF_BIN = path.join(__dirname, "lucio_sdf_fast");
const PORT = Number(process.env.PORT || 8080);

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
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function sendJSON(res, code, data) {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
    return sendJSON(res, 200, {
      ok: true,
      service: "lucio-vm",
      sdfBinary: fs.existsSync(SDF_BIN),
    });
  }

  if (req.method === "POST" && url.pathname === "/build") {
    let tmpDir;
    try {
      const body = await readJSONBody(req);
      if (!body.scene || typeof body.scene !== "object") {
        return sendJSON(res, 400, { error: "Missing 'scene' object in JSON body" });
      }

      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lucio-"));
      const scenePath = path.join(tmpDir, "scene.json");
      fs.writeFileSync(scenePath, JSON.stringify(body.scene));

      const format = ["glb", "stl", "obj"].includes(body.format) ? body.format : "glb";
      const outPath = path.join(tmpDir, `model.${format}`);
      const args = [CLI, scenePath, "--out", outPath, "--tex", String(body.tex ?? 512)];

      const previewPath = body.preview ? path.join(tmpDir, "preview.png") : null;
      const comparePath = body.compare ? path.join(tmpDir, "compare.png") : null;
      if (previewPath) args.push("--preview", previewPath);
      if (comparePath) {
        args.push(
          "--compare", comparePath,
          "--az", String(body.az ?? -32),
          "--el", String(body.el ?? 15),
          "--fov", String(body.fov ?? 1.18),
        );
        if (body.grid) args.push("--grid");
        if (Array.isArray(body.bg)) args.push("--bg", body.bg.join(","));
      }

      const { stdout } = await execFileAsync("node", args, {
        maxBuffer: 32 * 1024 * 1024,
        timeout: 120_000,
      });

      const report = JSON.parse(stdout);
      const response = { report };
      if (fs.existsSync(outPath)) {
        response.model = {
          format,
          base64: fs.readFileSync(outPath).toString("base64"),
        };
      }
      if (previewPath && fs.existsSync(previewPath)) {
        response.previewBase64 = fs.readFileSync(previewPath).toString("base64");
      }
      if (comparePath && fs.existsSync(comparePath)) {
        response.compareBase64 = fs.readFileSync(comparePath).toString("base64");
      }
      return sendJSON(res, 200, response);
    } catch (err) {
      return sendJSON(res, 500, { error: err.message || String(err) });
    } finally {
      if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  return sendJSON(res, 404, { error: "Not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`lucio-vm listening on http://0.0.0.0:${PORT}`);
});

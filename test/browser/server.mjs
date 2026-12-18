import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.join(here, "app");
const APP_PORT = Number(process.env.FIXTURE_APP_PORT ?? 4173);
const CROSS_PORT = Number(process.env.FIXTURE_CROSS_PORT ?? 4174);

const stats = { requests: [] };

function record(origin, req, url, status) {
  stats.requests.push({
    origin,
    method: req.method ?? "GET",
    path: url.pathname,
    search: url.search,
    range: typeof req.headers.range === "string" ? req.headers.range : null,
    status,
  });
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function svg(width, height, fill) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${fill}"/></svg>`;
}

const VIEWBOX_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="teal"/></svg>';
const MISSING_BODY = "missing";
const CORRUPT_SMALL = Buffer.from("not a real png");
const CORRUPT_LARGE = Buffer.alloc(1024 * 1024, 0xff);

function send(res, status, headers, body) {
  res.writeHead(status, { "Cache-Control": "no-store", ...headers });
  res.end(body);
}

function handleImage(req, res, url, origin) {
  const name = decodeURIComponent(url.pathname.slice("/__api/img/".length));
  const range = typeof req.headers.range === "string" ? req.headers.range : null;

  const reply = (status, type, body, extra = {}) => {
    record(origin, req, url, status);
    send(res, status, { "Content-Type": type, ...extra }, body);
  };

  switch (name) {
    case "ok.svg":
      return reply(200, "image/svg+xml", svg(20, 20, "#2a9d8f"));
    case "small.svg":
      return reply(200, "image/svg+xml", svg(12, 12, "#e9c46a"));
    case "big.svg":
      return reply(200, "image/svg+xml", svg(40, 40, "#e76f51"));
    case "viewbox.svg":
      return reply(200, "image/svg+xml", VIEWBOX_SVG);
    case "slow.svg": {
      record(origin, req, url, 200);
      const delay = Number(url.searchParams.get("delay") ?? 300);
      const timer = setTimeout(() => {
        if (res.destroyed || res.writableEnded) return;
        send(res, 200, { "Content-Type": "image/svg+xml" }, svg(20, 20, "#457b9d"));
      }, Number.isFinite(delay) && delay > 0 ? delay : 300);
      res.on("close", () => clearTimeout(timer));
      return;
    }
    case "missing.svg":
    case "404":
      return reply(404, "text/plain", MISSING_BODY);
    case "error-500":
      return reply(500, "text/plain", "server error");
    case "no-content":
      record(origin, req, url, 204);
      res.writeHead(204, { "Cache-Control": "no-store" });
      return res.end();
    case "redirect-missing":
      record(origin, req, url, 302);
      return send(
        res,
        302,
        { Location: `/__api/img/missing.svg${url.search}` },
        "",
      );
    case "redirect-cross":
      record(origin, req, url, 302);
      return send(
        res,
        302,
        { Location: `http://localhost:${CROSS_PORT}/img/missing.svg` },
        "",
      );
    case "corrupt-range.png": {
      // A real image GET (no Range) gets corrupt bytes with HTTP 200.
      // A probe GET with Range is honored with 206 + one byte.
      if (range) {
        record(origin, req, url, 206);
        return send(
          res,
          206,
          {
            "Content-Type": "image/png",
            "Content-Range": "bytes 0-0/14",
            "Content-Length": "1",
          },
          CORRUPT_SMALL.subarray(0, 1),
        );
      }
      return reply(200, "image/png", CORRUPT_SMALL);
    }
    case "corrupt-large.png": {
      // Ignores Range (like servers that always stream the full body).
      record(origin, req, url, 200);
      try {
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": String(CORRUPT_LARGE.length),
          "Cache-Control": "no-store",
        });
        res.end(CORRUPT_LARGE);
      } catch {
        // The browser may cancel the body right after headers.
      }
      return;
    }
    default:
      return reply(404, "text/plain", "unknown fixture image");
  }
}

function handleApi(req, res, url, origin) {
  if (url.pathname === "/__api/health") {
    return send(res, 200, { "Content-Type": "text/plain" }, "ok");
  }
  if (url.pathname === "/__api/stats") {
    return json(res, 200, stats);
  }
  if (url.pathname === "/__api/reset-stats" && req.method === "POST") {
    stats.requests.length = 0;
    return json(res, 200, { ok: true });
  }
  if (url.pathname.startsWith("/__api/img/")) {
    return handleImage(req, res, url, origin);
  }
  return false;
}

// ---------------------------------------------------------------------------
// App origin (Vite middleware) + API fixture endpoints
// ---------------------------------------------------------------------------
const vite = await createViteServer({
  root: appRoot,
  appType: "mpa",
  logLevel: "error",
  server: { middlewareMode: true, hmr: false },
  esbuild: { jsx: "automatic" },
});

const appServer = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${APP_PORT}`);
  const handled = handleApi(req, res, url, "app");
  if (handled !== false) return;
  vite.middlewares(req, res, (err) => {
    if (err) {
      res.statusCode = 500;
      res.end(String(err));
    } else if (!res.writableEnded) {
      res.statusCode = 404;
      res.end("not found");
    }
  });
});

// ---------------------------------------------------------------------------
// Cross-origin server: images (CORS allowed, no Timing-Allow-Origin) + iframe
// ---------------------------------------------------------------------------
const crossServer = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${CROSS_PORT}`);
  const cors = { "Access-Control-Allow-Origin": "*" };

  if (url.pathname === "/img/ok.svg") {
    record("cross", req, url, 200);
    return send(
      res,
      200,
      { ...cors, "Content-Type": "image/svg+xml" },
      svg(20, 20, "#6d597a"),
    );
  }
  if (url.pathname === "/img/missing.svg" || url.pathname === "/img/404") {
    record("cross", req, url, 404);
    return send(res, 404, { ...cors, "Content-Type": "text/plain" }, "missing");
  }
  if (url.pathname === "/img/500") {
    record("cross", req, url, 500);
    return send(res, 500, { ...cors, "Content-Type": "text/plain" }, "error");
  }
  if (url.pathname === "/iframe.html") {
    return send(
      res,
      200,
      { ...cors, "Content-Type": "text/html; charset=utf-8" },
      '<!doctype html><html><head><meta charset="utf-8"><title>cross-origin iframe</title></head><body><img src="/img/ok.svg?embed=1" width="20" height="20" alt=""></body></html>',
    );
  }
  return send(res, 404, { ...cors, "Content-Type": "text/plain" }, "not found");
});

await Promise.all([
  new Promise((resolve, reject) => {
    appServer.once("error", reject);
    appServer.listen(APP_PORT, "127.0.0.1", resolve);
  }),
  new Promise((resolve, reject) => {
    crossServer.once("error", reject);
    crossServer.listen(CROSS_PORT, "127.0.0.1", resolve);
  }),
]);

console.log(
  `fixture servers ready: app=http://localhost:${APP_PORT} cross=http://localhost:${CROSS_PORT}`,
);

const shutdown = async () => {
  await Promise.all([
    new Promise((resolve) => appServer.close(resolve)),
    new Promise((resolve) => crossServer.close(resolve)),
    vite.close(),
  ]);
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

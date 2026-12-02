/* =========================================================================
   ЛОКАЛЬНЫЙ СЕРВЕР + ПРОКСИ FACEIT API
   =========================================================================
   Зачем: держать FACEIT_API_KEY на сервере, а не в браузере.
   Ноль зависимостей — только стандартный Node.js (>=18).

   Запуск:
     FACEIT_API_KEY=ваш_ключ node server.js
   или:
     создайте .env рядом с server.js (см. .env.example) и запустите node server.js

   Что делает:
     • отдаёт статику из папки проекта (index.html, assets/…)
     • проксирует /api/faceit/* → https://open.faceit.com/data/v4/*
       и подставляет Authorization: Bearer <ключ>
     • кэширует ответы на 60 секунд (бережёт лимиты FACEIT)
   ========================================================================= */

"use strict";

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8787);
const FACEIT_BASE = "https://open.faceit.com/data/v4";
const CACHE_TTL_MS = 60 * 1000;

/* ------------------------------ .env ----------------------------------- */

/** Читает .env без сторонних библиотек (KEY=VALUE, # — комментарий) */
function loadEnv(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

const envFile = loadEnv(path.join(ROOT, ".env"));
const API_KEY = process.env.FACEIT_API_KEY || envFile.FACEIT_API_KEY || "";

/* ------------------------------ статика -------------------------------- */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

function serveStatic(req, res) {
  // Декодируем и защищаемся от ../ в пути
  let rel = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  if (rel === "/" || rel === "") rel = "/index.html";

  const filePath = path.normalize(path.join(ROOT, rel));
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("403: путь вне проекта");
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("404: " + rel);
      return;
    }

    const type = MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    const total = stat.size;

    /* Range-запросы обязательны для <video>: без 206 браузер не может
       перематывать клип и часто вообще не начинает воспроизведение. */
    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
      if (!match) {
        res.writeHead(416, { "Content-Range": "bytes */" + total });
        res.end();
        return;
      }
      let start = match[1] === "" ? null : Number(match[1]);
      let end = match[2] === "" ? null : Number(match[2]);

      // "bytes=-500" — последние 500 байт
      if (start === null && end !== null) {
        start = Math.max(0, total - end);
        end = total - 1;
      } else {
        if (start === null) start = 0;
        if (end === null || end >= total) end = total - 1;
      }

      if (start > end || start >= total) {
        res.writeHead(416, { "Content-Range": "bytes */" + total });
        res.end();
        return;
      }

      res.writeHead(206, {
        "Content-Type": type,
        "Content-Range": "bytes " + start + "-" + end + "/" + total,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Cache-Control": "no-cache",
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": total,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

/* -------------------------------- прокси ------------------------------- */

const cache = new Map(); // url → { at, status, body, type }

function proxyFaceit(req, res) {
  if (!API_KEY) {
    res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({
      error: "FACEIT_API_KEY не задан",
      hint: "Добавьте ключ в .env (FACEIT_API_KEY=...) и перезапустите node server.js",
    }));
    return;
  }

  const incoming = new URL(req.url, "http://localhost");
  // /api/faceit/players?nickname=X → /players?nickname=X
  const upstreamPath = incoming.pathname.replace(/^\/api\/faceit/, "") + incoming.search;
  const target = FACEIT_BASE + upstreamPath;

  const cached = cache.get(target);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    res.writeHead(cached.status, {
      "Content-Type": cached.type,
      "X-Cache": "HIT",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(cached.body);
    return;
  }

  const options = {
    method: "GET",
    headers: {
      Authorization: "Bearer " + API_KEY,
      Accept: "application/json",
      "User-Agent": "road-to-10/1.0",
    },
  };

  const upstream = https.get(target, options, (up) => {
    const chunks = [];
    up.on("data", (c) => chunks.push(c));
    up.on("end", () => {
      const body = Buffer.concat(chunks);
      const status = up.statusCode || 502;
      const type = up.headers["content-type"] || "application/json; charset=utf-8";

      if (status === 200) cache.set(target, { at: Date.now(), status, body, type });

      // Понятные подсказки вместо сухих кодов
      if (status === 401 || status === 403) {
        console.warn("[proxy] FACEIT ответил", status, "— проверьте ключ и права приложения");
      }
      if (status === 429) console.warn("[proxy] 429: лимит FACEIT, кэш поможет переждать");

      res.writeHead(status, {
        "Content-Type": type,
        "X-Cache": "MISS",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Accept, Content-Type",
      });
      res.end(body);
    });
  });

  upstream.setTimeout(15000, () => {
    upstream.destroy(new Error("timeout"));
  });
  upstream.on("error", (err) => {
    console.error("[proxy] ошибка апстрима:", err.message);
    res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "FACEIT недоступен", detail: err.message }));
  });
}

/* -------------------------------- сервер ------------------------------- */

const server = http.createServer((req, res) => {
  // Preflight для локальной разработки с другого порта
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Accept, Content-Type",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Max-Age": "86400",
    });
    res.end();
    return;
  }

  if (req.url.startsWith("/api/faceit")) {
    console.log("[proxy]", req.url);
    proxyFaceit(req, res);
    return;
  }

  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true, keyConfigured: !!API_KEY, port: PORT }));
    return;
  }

  serveStatic(req, res);
});

server.listen(PORT, () => {
  console.log("");
  console.log("  ROAD TO 10 — локальный сервер");
  console.log("  http://localhost:" + PORT);
  console.log("  FACEIT_API_KEY: " + (API_KEY ? "задан ✓" : "НЕ задан — сайт будет на мок-данных"));
  console.log("  Прокси: http://localhost:" + PORT + "/api/faceit/players?nickname=Demorix777");
  console.log("");
});

// @ts-check
// What: the app's local "same-origin" server. It serves the bundled samvada-web files and forwards /api/* and /ws
//       (HTTP and WebSocket) to the chosen samvada core.
// Why:  the core refuses requests whose Origin differs from its Host (docs/api-v1.md, "Connecting"), so a web UI loaded
//       from disk could not talk to a remote core. Serving UI and API from one loopback origin keeps samvada-web
//       unchanged and needs nothing new in the core.
// How:  listens on 127.0.0.1 with a random port. Only the app's own window may use it: the Host header must be this
//       server, a foreign Origin is refused, and /api + /ws need a random per-launch secret that the app sets as an
//       httpOnly cookie. Forwarded requests behave like a non-browser client (no Origin, no Cookie, Host of the core);
//       if the app knows a token and the UI sent none, the proxy adds `Authorization: Bearer <token>`.
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";

/** Name of the cookie that carries the per-launch secret. */
export const SESSION_COOKIE = "samvada_app";

/** Headers that only describe one hop and must not be forwarded (RFC 9110, 7.6.1). */
const HOP_BY_HOP = ["connection", "keep-alive", "proxy-connection", "proxy-authorization", "proxy-authenticate",
  "te", "trailer", "transfer-encoding", "upgrade"];

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".txt": "text/plain; charset=utf-8",
};

/**
 * @typedef {object} ProxyOptions
 * @property {string} uiDir   folder with samvada-web's built files (index.html, assets/)
 * @property {string} coreUrl base URL of the core, e.g. "http://10.10.10.156:8000/" (may carry a path prefix)
 * @property {string} [token] access token of the core; added to requests that carry none
 * @property {string} secret  per-launch secret, expected in the SESSION_COOKIE cookie
 */

/**
 * @typedef {object} LocalProxy
 * @property {number} port
 * @property {string} origin  e.g. "http://127.0.0.1:53124"
 * @property {() => Promise<void>} close
 */

/**
 * Write a JSON error in the core's format, so samvada-web shows it like any other API error.
 * @param {http.ServerResponse} res @param {number} status @param {string} error @param {string} [detail]
 */
function sendError(res, status, error, detail) {
  if (res.headersSent) { res.destroy(); return; }
  const body = JSON.stringify(detail ? { error, detail } : { error });
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

/**
 * Read one cookie value from a Cookie header.
 * @param {string | undefined} header @param {string} name @returns {string | undefined}
 */
export function readCookie(header, name) {
  for (const part of (header || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/**
 * Compare two strings in constant time (the secret must not be guessable byte by byte).
 * @param {string | undefined} a @param {string} b
 */
function sameSecret(a, b) {
  if (typeof a !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Is this request path handled by the core rather than by the static UI?
 * @param {string} pathname
 */
export function isCorePath(pathname) {
  return pathname === "/ws" || pathname === "/api" || pathname.startsWith("/api/");
}

/**
 * Build the headers for the request to the core.
 * @param {http.IncomingHttpHeaders} incoming headers from the app window
 * @param {URL} target full URL at the core
 * @param {string | undefined} token
 * @param {boolean} upgrade true for a WebSocket handshake (keeps Connection/Upgrade)
 * @returns {http.OutgoingHttpHeaders}
 */
export function forwardHeaders(incoming, target, token, upgrade) {
  /** @type {http.OutgoingHttpHeaders} */
  const out = {};
  for (const [k, v] of Object.entries(incoming)) {
    if (v === undefined || HOP_BY_HOP.includes(k)) continue;
    // Origin/Referer name the local origin, which the core would reject; Cookie holds the local secret.
    if (k === "host" || k === "origin" || k === "referer" || k === "cookie") continue;
    out[k] = v;
  }
  out.host = target.host;
  if (upgrade) { out.connection = "Upgrade"; out.upgrade = incoming.upgrade || "websocket"; }
  // The UI's own credentials win (it may have asked the user for a token); otherwise use the app's token.
  if (token && !out.authorization && !target.searchParams.has("token")) out.authorization = "Bearer " + token;
  return out;
}

/**
 * Map a request path of the local origin to the URL at the core (keeps a path prefix of the core URL).
 * @param {string} coreUrl @param {string} requestUrl path + query as received
 */
export function targetUrl(coreUrl, requestUrl) {
  const base = new URL(coreUrl);
  const prefix = base.pathname.replace(/\/+$/, "");
  return new URL(prefix + requestUrl, base.origin);
}

/**
 * Resolve a request path to a file inside uiDir; unknown paths fall back to index.html (the UI routes by #hash).
 * @param {string} uiDir @param {string} pathname @returns {string | null} null if the path escapes uiDir
 */
export function staticFile(uiDir, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return null; }
  if (rel.includes("\0")) return null;
  const root = path.resolve(uiDir);
  const file = path.resolve(root, "." + rel);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  try { if (fs.statSync(file).isFile()) return file; } catch { /* not there: fall back */ }
  return path.join(root, "index.html");
}

/**
 * Start the local server.
 * @param {ProxyOptions} opts @returns {Promise<LocalProxy>}
 */
export async function startProxy(opts) {
  const core = new URL(opts.coreUrl);
  if (core.protocol !== "http:" && core.protocol !== "https:") throw new Error("core URL must be http or https");
  const client = core.protocol === "https:" ? https : http;
  const agent = new client.Agent({ keepAlive: true });
  let origin = "";   // set once the port is known
  /** WebSocket sockets (both sides); server.closeAllConnections() does not cover upgraded connections. */
  const tunnels = new Set();

  /**
   * Common checks for HTTP and WebSocket requests. Returns an error code or null.
   * @param {http.IncomingMessage} req @param {boolean} needsSecret
   */
  function refuse(req, needsSecret) {
    if (req.headers.host !== origin.slice("http://".length)) return "bad_host";       // DNS rebinding
    const o = req.headers.origin;
    if (o && o !== origin) return "cross_origin";                                   // other web pages
    if (needsSecret && !sameSecret(readCookie(req.headers.cookie, SESSION_COOKIE), opts.secret)) return "app_session";
    return null;
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://local");
    const toCore = isCorePath(url.pathname);
    const denied = refuse(req, toCore);
    if (denied) return sendError(res, 403, denied);
    if (toCore) return forward(req, res);
    serveStatic(url.pathname, req, res);
  });
  // No time limits here: a page or file over LoRa can take minutes, and only the app window can reach this server.
  // Bodies are streamed in both directions (pipe), never buffered or size-limited; the core sets its own limits.
  server.requestTimeout = 0;
  server.timeout = 0;

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  function forward(req, res) {
    const target = targetUrl(opts.coreUrl, req.url || "/");
    const upstream = client.request(target, {
      method: req.method, headers: forwardHeaders(req.headers, target, opts.token, false), agent,
    }, (up) => {
      /** @type {http.OutgoingHttpHeaders} */
      const headers = {};
      for (const [k, v] of Object.entries(up.headers)) if (v !== undefined && !HOP_BY_HOP.includes(k)) headers[k] = v;
      res.writeHead(up.statusCode || 502, headers);
      up.pipe(res);
    });
    upstream.on("error", (e) => sendError(res, 502, "core_unreachable", `${core.host}: ${e.message}`));
    // The window went away before the answer was complete (reload, closed): stop the request at the core too.
    res.on("close", () => { if (!res.writableFinished) upstream.destroy(); });
    req.pipe(upstream);
  }

  /** @param {string} pathname @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  function serveStatic(pathname, req, res) {
    if (req.method !== "GET" && req.method !== "HEAD") return sendError(res, 405, "method_not_allowed");
    const file = staticFile(opts.uiDir, pathname);
    if (!file) return sendError(res, 404, "not_found");
    fs.readFile(file, (err, data) => {
      if (err) return sendError(res, 404, "not_found", "samvada-web files missing in the app");
      res.writeHead(200, {
        "Content-Type": MIME[/** @type {keyof MIME} */ (path.extname(file).toLowerCase())] || "application/octet-stream",
        "Content-Length": data.length, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : data);
    });
  }

  // WebSocket: forward the handshake, then copy bytes in both directions.
  server.on("upgrade", (req, socket, head) => {
    const fail = (/** @type {number} */ status, /** @type {string} */ code) => {
      const body = JSON.stringify({ error: code });
      socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nContent-Type: application/json\r\n` +
        `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    };
    const url = new URL(req.url || "/", "http://local");
    if (url.pathname !== "/ws") return fail(404, "unknown_route");
    const denied = refuse(req, true);
    if (denied) return fail(403, denied);
    const target = targetUrl(opts.coreUrl, req.url || "/");
    const upstream = client.request(target, { method: "GET", headers: forwardHeaders(req.headers, target, opts.token, true) });
    upstream.on("upgrade", (up, upSocket, upHead) => {
      let reply = `HTTP/1.1 101 Switching Protocols\r\n`;
      for (let i = 0; i < up.rawHeaders.length; i += 2) reply += `${up.rawHeaders[i]}: ${up.rawHeaders[i + 1]}\r\n`;
      socket.write(reply + "\r\n");
      if (upHead.length) socket.write(upHead);
      if (head.length) upSocket.write(head);
      upSocket.pipe(socket).pipe(upSocket);
      tunnels.add(socket); tunnels.add(upSocket);
      const end = () => { socket.destroy(); upSocket.destroy(); tunnels.delete(socket); tunnels.delete(upSocket); };
      upSocket.on("error", end); socket.on("error", end); upSocket.on("close", end); socket.on("close", end);
    });
    // The core answered without upgrading (e.g. 401): pass its status and body on.
    upstream.on("response", (up) => {
      let reply = `HTTP/1.1 ${up.statusCode} ${up.statusMessage}\r\n`;
      for (let i = 0; i < up.rawHeaders.length; i += 2) {
        if (!HOP_BY_HOP.includes(up.rawHeaders[i].toLowerCase())) reply += `${up.rawHeaders[i]}: ${up.rawHeaders[i + 1]}\r\n`;
      }
      socket.write(reply + "Connection: close\r\n\r\n");
      up.pipe(socket);
    });
    upstream.on("error", () => fail(502, "core_unreachable"));
    socket.on("error", () => upstream.destroy());
    upstream.end();
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  origin = `http://127.0.0.1:${port}`;
  return {
    port, origin,
    close: () => new Promise((resolve) => {
      agent.destroy();
      for (const s of tunnels) s.destroy();
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

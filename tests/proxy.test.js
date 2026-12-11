// What: unit tests of the local same-origin proxy against a small fake core (plain node:http).
// Why:  the proxy is the security boundary of the app (who may use the token) and the only path to the core.
// How:  node:test; the fake core records what it receives and answers HTTP and one WebSocket handshake.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { forwardHeaders, readCookie, SESSION_COOKIE, staticFile, startProxy, targetUrl } from "../src/proxy.js";

const SECRET = "s".repeat(64);

/** A fake core: answers every HTTP request with what it saw, and accepts a WebSocket on /ws. */
async function fakeCore() {
  /** @type {http.IncomingMessage[]} */
  const seen = [];
  /** Called by a test once it saw the first part of the slow download; only then the core sends the rest. */
  let release = () => {};
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith("/api/v1/files/")) {
      // Like the core's download: binary, named by Content-Disposition, here sent in two parts with a pause.
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": 'attachment; filename="big.bin"' });
      res.write(Buffer.alloc(64 * 1024, 1));
      release = () => res.end(Buffer.alloc(64 * 1024, 2));
      return;
    }
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push(req);
      const out = JSON.stringify({ path: req.url, method: req.method, headers: req.headers, body });
      res.writeHead(req.url?.includes("fail") ? 401 : 200, { "Content-Type": "application/json" });
      res.end(out);
    });
  });
  const sockets = new Set();
  server.on("upgrade", (req, socket) => {
    seen.push(req);
    sockets.add(socket);
    if (!req.headers.authorization && !req.url?.includes("token=")) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: 24\r\n\r\n{\"error\":\"unauthorized\"}");
      return;
    }
    const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const text = Buffer.from(JSON.stringify({ event: "hello", data: { auth: req.headers.authorization || null, host: req.headers.host } }));
    socket.write(Buffer.concat([Buffer.from([0x81, text.length]), text]));    // one unmasked text frame (< 126 bytes)
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
  const close = () => { for (const s of sockets) s.destroy(); server.closeAllConnections(); server.close(); };
  return { server, seen, close, release: () => release(), url: `http://127.0.0.1:${addr.port}/`, host: `127.0.0.1:${addr.port}` };
}

/**
 * Plain HTTP request to the proxy with full control over the headers (fetch would add its own Origin rules).
 * @param {number} port @param {string} p @param {{ method?: string, headers?: Record<string, string>, body?: string }} [o]
 */
function request(port, p, o = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method: o.method || "GET", headers: o.headers }, (res) => {
      let data = "";
      res.on("data", (c) => { data += c; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("error", reject);
    req.end(o.body);
  });
}

/** WebSocket handshake via the proxy; resolves with the first text frame or the refusal status. */
function wsHello(port, headers, p = "/ws") {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, headers: {
      Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": crypto.randomBytes(16).toString("base64"), ...headers,
    } });
    req.on("upgrade", (_res, socket, head) => {
      // The first frame may already be in `head` (same TCP packet as the handshake) or arrive later.
      const done = (buf) => { socket.destroy(); resolve({ status: 101, data: JSON.parse(buf.subarray(2).toString()) }); };
      if (head.length) done(head); else socket.once("data", done);
    });
    req.on("response", (res) => {
      let data = "";
      res.on("data", (c) => { data += c; });
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("proxy", () => {
  let core, proxy, uiDir, ok;
  before(async () => {
    core = await fakeCore();
    uiDir = fs.mkdtempSync(path.join(os.tmpdir(), "ui-"));
    fs.writeFileSync(path.join(uiDir, "index.html"), "<h1>ui</h1>");
    fs.mkdirSync(path.join(uiDir, "assets"));
    fs.writeFileSync(path.join(uiDir, "assets", "app.js"), "console.log(1)");
    fs.writeFileSync(path.join(os.tmpdir(), "outside.txt"), "secret");
    proxy = await startProxy({ uiDir, coreUrl: core.url, token: "T0K", secret: SECRET });
    ok = { Host: `127.0.0.1:${proxy.port}`, Cookie: `${SESSION_COOKIE}=${SECRET}` };
  });
  after(async () => { await proxy.close(); core.close(); });

  test("serves the UI files, falls back to index.html, never leaves uiDir", async () => {
    const js = await request(proxy.port, "/assets/app.js", { headers: { Host: ok.Host } });
    assert.equal(js.status, 200);
    assert.match(js.headers["content-type"], /javascript/);
    assert.equal((await request(proxy.port, "/", { headers: { Host: ok.Host } })).body, "<h1>ui</h1>");
    assert.equal((await request(proxy.port, "/nothing/here", { headers: { Host: ok.Host } })).body, "<h1>ui</h1>");
    const escape = await request(proxy.port, "/%2e%2e/outside.txt", { headers: { Host: ok.Host } });
    assert.notEqual(escape.body, "secret");
  });

  test("forwards /api like a non-browser client and adds the token", async () => {
    const r = await request(proxy.port, "/api/v1/status?x=1", {
      headers: { ...ok, Origin: `http://127.0.0.1:${proxy.port}`, Referer: `http://127.0.0.1:${proxy.port}/` },
    });
    assert.equal(r.status, 200);
    const seen = JSON.parse(r.body);
    assert.equal(seen.path, "/api/v1/status?x=1");
    assert.equal(seen.headers.host, core.host);
    assert.equal(seen.headers.authorization, "Bearer T0K");
    assert.equal(seen.headers.origin, undefined);
    assert.equal(seen.headers.cookie, undefined);
    assert.equal(seen.headers.referer, undefined);
  });

  test("passes JSON bodies and the UI's own credentials unchanged", async () => {
    const r = await request(proxy.port, "/api/v1/conversations/x/messages", {
      method: "POST", headers: { ...ok, "Content-Type": "application/json", Authorization: "Bearer OTHER" }, body: '{"content":"hi"}',
    });
    const seen = JSON.parse(r.body);
    assert.equal(seen.method, "POST");
    assert.equal(seen.body, '{"content":"hi"}');
    assert.equal(seen.headers["content-type"], "application/json");
    assert.equal(seen.headers.authorization, "Bearer OTHER");
    const q = JSON.parse((await request(proxy.port, "/api/v1/status?token=Q", { headers: ok })).body);
    assert.equal(q.headers.authorization, undefined);
  });

  test("streams a download without buffering and keeps Content-Disposition", async () => {
    const result = await new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: proxy.port, path: "/api/v1/files/abc?path=/file/big.bin&identify=1", headers: ok }, (res) => {
        let size = 0;
        // If the proxy waited for the whole answer, this first chunk would never come (the core waits for it).
        res.once("data", () => core.release());
        res.on("data", (c) => { size += c.length; });
        res.on("end", () => resolve({ status: res.statusCode, cd: res.headers["content-disposition"], size }));
      }).on("error", reject);
    });
    assert.deepEqual(result, { status: 200, cd: 'attachment; filename="big.bin"', size: 128 * 1024 });
  });

  test("passes an upload above 500 kB and DELETE unchanged", async () => {
    const content_base64 = Buffer.alloc(700 * 1024, 7).toString("base64");
    const body = JSON.stringify({ content_base64 });
    const put = JSON.parse((await request(proxy.port, "/api/v1/node/files/a.bin", {
      method: "PUT", headers: { ...ok, "Content-Type": "application/json" }, body,
    })).body);
    assert.equal(put.method, "PUT");
    assert.equal(put.body, body);
    const del = JSON.parse((await request(proxy.port, "/api/v1/node/files/a.bin", { method: "DELETE", headers: ok })).body);
    assert.equal(del.method, "DELETE");
    assert.equal(del.path, "/api/v1/node/files/a.bin");
  });

  test("passes transfer ids and the abort call (API 1.1.0) unchanged", async () => {
    const page = JSON.parse((await request(proxy.port, "/api/v1/browse/abc?path=/page/index.mu&transfer=t-1&refresh=1", { headers: ok })).body);
    assert.equal(page.path, "/api/v1/browse/abc?path=/page/index.mu&transfer=t-1&refresh=1");
    const abort = JSON.parse((await request(proxy.port, "/api/v1/transfers/t-1", { method: "DELETE", headers: ok })).body);
    assert.equal(abort.method, "DELETE");
    assert.equal(abort.path, "/api/v1/transfers/t-1");
    assert.equal(abort.headers.authorization, "Bearer T0K");
  });

  test("passes the core's error status through", async () => {
    assert.equal((await request(proxy.port, "/api/v1/fail", { headers: ok })).status, 401);
  });

  test("refuses other hosts, other origins and requests without the app secret", async () => {
    const wrongHost = await request(proxy.port, "/api/v1/status", { headers: { ...ok, Host: "evil.example:80" } });
    assert.equal(wrongHost.status, 403);
    assert.equal(JSON.parse(wrongHost.body).error, "bad_host");
    const foreign = await request(proxy.port, "/api/v1/status", { headers: { ...ok, Origin: "https://evil.example" } });
    assert.equal(JSON.parse(foreign.body).error, "cross_origin");
    const noCookie = await request(proxy.port, "/api/v1/status", { headers: { Host: ok.Host } });
    assert.equal(noCookie.status, 403);
    assert.equal(JSON.parse(noCookie.body).error, "app_session");
    const badCookie = await request(proxy.port, "/api/v1/status", { headers: { Host: ok.Host, Cookie: `${SESSION_COOKIE}=nope` } });
    assert.equal(JSON.parse(badCookie.body).error, "app_session");
  });

  test("forwards the WebSocket with the token and the core's host", async () => {
    const r = await wsHello(proxy.port, ok);
    assert.equal(r.status, 101);
    assert.deepEqual(r.data, { event: "hello", data: { auth: "Bearer T0K", host: core.host } });
  });

  test("refuses a WebSocket without the app secret or from another origin", async () => {
    assert.equal((await wsHello(proxy.port, { Host: ok.Host })).status, 403);
    assert.equal((await wsHello(proxy.port, { ...ok, Origin: "https://evil.example" })).status, 403);
    assert.equal((await wsHello(proxy.port, ok, "/other")).status, 404);
  });

  test("reports an unreachable core as 502 core_unreachable", async () => {
    const dead = await startProxy({ uiDir, coreUrl: "http://127.0.0.1:1/", secret: SECRET });
    try {
      const r = await request(dead.port, "/api/v1/status", { headers: { Host: `127.0.0.1:${dead.port}`, Cookie: ok.Cookie } });
      assert.equal(r.status, 502);
      assert.equal(JSON.parse(r.body).error, "core_unreachable");
    } finally { await dead.close(); }
  });
});

describe("proxy helpers", () => {
  test("targetUrl keeps a path prefix of the core URL", () => {
    assert.equal(targetUrl("https://h.example/samvada/", "/api/v1/status?a=1").toString(), "https://h.example/samvada/api/v1/status?a=1");
    assert.equal(targetUrl("http://10.0.0.1:8000/", "/ws?token=x").toString(), "http://10.0.0.1:8000/ws?token=x");
  });

  test("forwardHeaders drops hop-by-hop headers and keeps WebSocket upgrade headers", () => {
    const t = new URL("http://core:8000/ws");
    const h = forwardHeaders({ connection: "Upgrade", upgrade: "websocket", "keep-alive": "5", host: "x", accept: "*/*" }, t, undefined, true);
    assert.deepEqual(h, { accept: "*/*", host: "core:8000", connection: "Upgrade", upgrade: "websocket" });
    const plain = forwardHeaders({ connection: "keep-alive", "transfer-encoding": "chunked" }, t, "k", false);
    assert.deepEqual(plain, { host: "core:8000", authorization: "Bearer k" });
  });

  test("readCookie finds one cookie among several", () => {
    assert.equal(readCookie("a=1; samvada_app=xyz; b=2", "samvada_app"), "xyz");
    assert.equal(readCookie(undefined, "samvada_app"), undefined);
  });

  test("staticFile rejects NUL bytes and broken escapes", () => {
    assert.equal(staticFile(os.tmpdir(), "/a%00b"), null);
    assert.equal(staticFile(os.tmpdir(), "/%E0%A4%A"), null);
  });
});

// What: end-to-end test of the proxy against a REAL samvada core (its API, token check and Origin rule),
//       with the core's FakeEngine instead of Reticulum.
// Why:  proves that samvada-web, served by the app, can use a token-protected core through the documented API v1.
// How:  starts tests/fake_core.py with the Python named in SAMVADA_PYTHON (default "python3"). Skipped if the
//       samvada package is not importable there (install: pip install git+https://github.com/ffuhrnew/samvada).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { SESSION_COOKIE, startProxy } from "../src/proxy.js";

const PY = process.env.SAMVADA_PYTHON || "python3";
const HAVE_CORE = spawnSync(PY, ["-c", "import samvada.testing"]).status === 0;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = "integration-token";
const SECRET = crypto.randomBytes(32).toString("hex");
const KNOWN_PEER = "c".repeat(32);     // samvada.testing.KNOWN_PEER: the FakeEngine can send to it

/** @param {number} port @param {string} p @param {{ method?: string, headers?: Record<string, string>, body?: string }} [o] */
function request(port, p, o = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method: o.method || "GET", headers: o.headers }, (res) => {
      let data = "";
      res.on("data", (c) => { data += c; });
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("error", reject);
    req.end(o.body);
  });
}

describe("against a real core", { skip: HAVE_CORE ? false : `samvada not importable with ${PY}` }, () => {
  let core, proxy, headers;
  before(async () => {
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), "core-"));
    core = spawn(PY, [path.join(HERE, "fake_core.py"), storage, TOKEN], { stdio: ["ignore", "pipe", "inherit"] });
    const port = await new Promise((resolve, reject) => {
      let out = "";
      core.stdout.on("data", (c) => { out += c; const m = out.match(/PORT (\d+)/); if (m) resolve(Number(m[1])); });
      core.on("exit", (code) => reject(new Error(`core exited with ${code}`)));
    });
    const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), "ui-"));
    fs.writeFileSync(path.join(uiDir, "index.html"), "<h1>ui</h1>");
    proxy = await startProxy({ uiDir, coreUrl: `http://127.0.0.1:${port}/`, token: TOKEN, secret: SECRET });
    // Exactly what the app window sends: its own origin as Origin and the session cookie, no token.
    headers = { Host: `127.0.0.1:${proxy.port}`, Origin: proxy.origin, Cookie: `${SESSION_COOKIE}=${SECRET}` };
  });
  after(async () => { await proxy?.close(); core?.kill(); });

  test("status works with the app's token although the window sends its own Origin", async () => {
    const r = await request(proxy.port, "/api/v1/status", { headers });
    assert.equal(r.status, 200);
    const s = JSON.parse(r.body);
    assert.equal(s.address, "a".repeat(32));
    assert.ok(s.version);
  });

  test("a wrong token from the UI is refused by the core (401), so samvada-web asks for one", async () => {
    const r = await request(proxy.port, "/api/v1/status", { headers: { ...headers, Authorization: "Bearer wrong" } });
    assert.equal(r.status, 401);
    assert.equal(JSON.parse(r.body).error, "unauthorized");
  });

  test("sending a message goes through (POST with JSON)", async () => {
    const r = await request(proxy.port, `/api/v1/conversations/${KNOWN_PEER}/messages`, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ content: "hello from the app" }),
    });
    assert.ok(r.status === 200 || r.status === 201, r.body);
    const list = JSON.parse((await request(proxy.port, `/api/v1/conversations/${KNOWN_PEER}/messages`, { headers })).body);
    assert.ok(list.some((m) => m.content === "hello from the app"));
  });

  test("the WebSocket says hello through the proxy", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/ws`, { headers: { Cookie: headers.Cookie } });
    const first = await new Promise((resolve, reject) => {
      ws.onmessage = (m) => resolve(JSON.parse(String(m.data)));
      ws.onerror = () => reject(new Error("websocket failed"));
    });
    ws.close();
    assert.equal(first.event, "hello");
    assert.equal(first.data.address, "a".repeat(32));
  });
});

// What: tests of the sidecar launcher (command discovery, start, ready line, stop, failure paths).
// Why:  a core left running after the app quits, or a hang when the core never starts, would be nasty bugs.
// How:  a tiny fake "core" written in Node prints the ready line and exits when stdin closes, like the real one.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { findCoreCommand, knownCorePaths, missingCoreMessage, SIDECAR_ARGS, splitCommand, startLocalCore } from "../src/core.js";

const FAKE = `
const args = process.argv.slice(2);
if (!args.includes("--ready-line") || !args.includes("--exit-on-stdin-eof")) process.exit(3);
if (process.env.FAIL) process.exit(5);
if (process.env.HANG) { setInterval(() => {}, 1000); }
else {
  console.log(JSON.stringify({ event: "ready", host: "127.0.0.1", port: 4321, token_seen: process.env.SAMVADA_TOKEN.length }));
  process.stdin.resume(); process.stdin.on("end", () => process.exit(0));
}
`;
function fakeCore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-"));
  const file = path.join(dir, "fake.cjs");
  fs.writeFileSync(file, FAKE);
  return { command: [process.execPath, file], dir };
}

test("splitCommand and findCoreCommand honour SAMVADA_CORE, then PATH, then python", () => {
  assert.deepEqual(splitCommand("python3  -m samvada"), ["python3", "-m", "samvada"]);
  assert.deepEqual(findCoreCommand({ SAMVADA_CORE: "my core --x" }, () => false), ["my", "core", "--x"]);
  assert.deepEqual(findCoreCommand({}, (c) => c[0] === "samvada"), ["samvada"]);
  assert.deepEqual(findCoreCommand({}, (c) => c[0] === "python3"), ["python3", "-m", "samvada"]);
  assert.deepEqual(findCoreCommand({ SAMVADA_PYTHON: "/v/py" }, (c) => c[0] === "/v/py"), ["/v/py", "-m", "samvada"]);
  assert.equal(findCoreCommand({}, () => false), null);
});

test("findCoreCommand also tries the places where the core's packages install it (no shell PATH in a GUI app)", () => {
  const known = ["/usr/local/bin/samvada", "/opt/homebrew/bin/samvada"];
  assert.deepEqual(findCoreCommand({}, (c) => c[0] === "/opt/homebrew/bin/samvada", known), ["/opt/homebrew/bin/samvada"]);
  // PATH wins over the install places, the install places win over a Python that has the module.
  assert.deepEqual(findCoreCommand({}, (c) => c[0] === "samvada" || c[0] === known[0], known), ["samvada"]);
  assert.deepEqual(findCoreCommand({}, (c) => c[0] === known[0] || c[0] === "python3", known), [known[0]]);
  assert.equal(findCoreCommand({}, () => false, known), null);
});

test("knownCorePaths per system: .deb, .pkg and setup .exe locations", () => {
  assert.deepEqual(knownCorePaths({}, "linux", "/home/u"), ["/usr/bin/samvada", "/usr/local/bin/samvada", "/home/u/.local/bin/samvada"]);
  assert.deepEqual(knownCorePaths({}, "darwin", "/Users/u"), ["/usr/local/bin/samvada", "/opt/homebrew/bin/samvada", "/Users/u/.local/bin/samvada"]);
  const win = knownCorePaths({ LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local", ProgramFiles: "C:\\Program Files" }, "win32", "C:\\Users\\u");
  assert.equal(win[0], "C:\\Users\\u\\AppData\\Local\\Programs\\samvada-core\\samvada.exe");
  assert.equal(win[1], "C:\\Program Files\\samvada-core\\samvada.exe");
  assert.deepEqual(knownCorePaths({}, "win32", "C:\\Users\\u"), ["C:\\Users\\u\\.local\\bin\\samvada.exe"]);
});

test("missingCoreMessage says: install the core first, then optionally the service, then the app", () => {
  for (const [platform, word] of [["linux", ".deb"], ["darwin", ".dmg"], ["win32", "setup .exe"]]) {
    const m = missingCoreMessage(/** @type {NodeJS.Platform} */ (platform));
    assert.ok(m.includes(word), platform);
    assert.ok(m.includes("github.com/ffuhrnew/samvada/releases/latest"));
    assert.ok(m.indexOf("1. Install the core") < m.indexOf("2. Optional") && m.indexOf("2. Optional") < m.indexOf("3. Start this app"));
  }
});

test("sidecar args are the ones documented by the core", () => {
  for (const a of ["--port", "0", "--ready-line", "--exit-on-stdin-eof"]) assert.ok(SIDECAR_ARGS.includes(a));
});

test("start learns the port from the ready line, passes a random token, and stop ends the child", async () => {
  const { command, dir } = fakeCore();
  const core = await startLocalCore({ command, dataDir: path.join(dir, "d"), timeoutMs: 10000 });
  assert.equal(core.url, "http://127.0.0.1:4321/");
  assert.match(core.token, /^[0-9a-f]{48}$/);
  assert.ok(fs.existsSync(path.join(dir, "d", "data")) && fs.existsSync(path.join(dir, "d", "reticulum")));
  await core.stop();
  await core.stop();                         // stopping twice is harmless
});

test("a core that exits during start gives a clear error", async () => {
  const { command, dir } = fakeCore();
  await assert.rejects(startLocalCore({ command, dataDir: dir, env: { ...process.env, FAIL: "1" }, timeoutMs: 10000 }),
    /stopped during start \(exit code 5\)/);
});

test("a core that never reports ready times out and is stopped", async () => {
  const { command, dir } = fakeCore();
  await assert.rejects(startLocalCore({ command, dataDir: dir, env: { ...process.env, HANG: "1" }, timeoutMs: 600 }), /in time/);
});

test("a missing program is reported, not thrown asynchronously", async () => {
  await assert.rejects(startLocalCore({ command: ["definitely-not-a-program-xyz"], dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "fc-")) }),
    /Cannot run the core/);
});

// The real thing: start the real samvada core as a sidecar and talk to it (skipped if samvada is not installed;
// point SAMVADA_PYTHON at a Python that has it).
import { spawnSync } from "node:child_process";
const PY = process.env.SAMVADA_PYTHON || "python3";
const HAVE_CORE = spawnSync(PY, ["-c", "import samvada"]).status === 0;

test("real core as sidecar: ready line, token-protected API, stops on stop()",
  { skip: HAVE_CORE ? false : `samvada not importable with ${PY}` }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "real-"));
    // A private Reticulum config without interfaces keeps the test off every network.
    fs.mkdirSync(path.join(dir, "reticulum"), { recursive: true });
    fs.writeFileSync(path.join(dir, "reticulum", "config"), "[reticulum]\n  enable_transport = False\n  share_instance = No\n\n[interfaces]\n");
    const core = await startLocalCore({ command: [PY, "-m", "samvada"], dataDir: dir });
    try {
      const ok = await fetch(core.url + "api/v1/status", { headers: { Authorization: "Bearer " + core.token } });
      assert.equal(ok.status, 200);
      const denied = await fetch(core.url + "api/v1/status");
      assert.equal(denied.status, 401);
    } finally {
      await core.stop();
    }
    await assert.rejects(fetch(core.url + "api/v1/status"));
  });

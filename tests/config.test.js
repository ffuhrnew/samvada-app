// What: tests of connection handling (addresses, command line, precedence, saved file, messages).
// Why:  a wrong precedence or a token written in clear text would be silent bugs.
// How:  node:test with a fake OS encryption.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { describeCheck, loadSaved, normalizeUrl, parseCli, resolveConnection, saveConnection } from "../src/config.js";

const fakeCrypt = (available = true) => ({
  available: async () => available,
  encrypt: async (t) => Buffer.from("enc:" + t),
  decrypt: async (b) => { const s = b.toString(); if (!s.startsWith("enc:")) throw new Error("bad"); return s.slice(4); },
});

test("normalizeUrl adds the scheme and a trailing slash, keeps a path prefix", () => {
  assert.equal(normalizeUrl("10.10.10.156:8000"), "http://10.10.10.156:8000/");
  assert.equal(normalizeUrl(" https://h.example/samvada?x=1#y "), "https://h.example/samvada/");
  assert.equal(normalizeUrl("http://[::1]:8000"), "http://[::1]:8000/");
  assert.throws(() => normalizeUrl(""), /address/);
  assert.throws(() => normalizeUrl("ftp://h"), /http/);
  assert.throws(() => normalizeUrl("http://user:pw@h"), /token/);
});

test("parseCli reads --url/--token/--token-file and ignores other switches", () => {
  assert.deepEqual(parseCli(["--url", "h:1", "--token=abc", "--no-sandbox", "-psn_0_123", "x"]),
    { url: "h:1", token: "abc", tokenFile: undefined, localCore: undefined });
  assert.deepEqual(parseCli(["--token-file", "/t"]), { url: undefined, token: undefined, tokenFile: "/t", localCore: undefined });
  assert.equal(parseCli(["--local-core"]).localCore, true);
});

test("resolveConnection: command line > environment > saved > none", () => {
  const env = { SAMVADA_URL: "e:1", SAMVADA_TOKEN: "et" };
  const saved = { url: "http://s:1/", token: "st" };
  assert.deepEqual(resolveConnection({ cli: { url: "c:1" }, env, saved }), { url: "http://c:1/", token: "et", source: "cli" });
  assert.deepEqual(resolveConnection({ cli: {}, env, saved }), { url: "http://e:1/", token: "et", source: "env" });
  assert.deepEqual(resolveConnection({ cli: {}, env: {}, saved }), { url: "http://s:1/", token: "st", source: "saved" });
  assert.deepEqual(resolveConnection({ cli: { token: "ct" }, env: {}, saved }).token, "ct");
  assert.equal(resolveConnection({ cli: {}, env: {}, saved: null }), null);
  const fromFile = resolveConnection({ cli: { url: "c:1", tokenFile: "/t" }, env: {}, saved: null, readFile: () => "ft\n" });
  assert.equal(fromFile?.token, "ft");
});

test("saveConnection stores the token only encrypted, loadSaved reads it back", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-"));
  assert.deepEqual(await saveConnection(dir, fakeCrypt(), { url: "h:8000", token: "secret", rememberToken: true }), { tokenStored: true });
  const raw = fs.readFileSync(path.join(dir, "connection.json"), "utf8");
  assert.ok(!raw.includes("secret"));
  assert.deepEqual(await loadSaved(dir, fakeCrypt()), { url: "http://h:8000/", token: "secret" });
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, "connection.json")).mode & 0o777, 0o600);
});

test("no OS encryption or no 'remember': the token is not written", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-"));
  assert.deepEqual(await saveConnection(dir, fakeCrypt(false), { url: "h", token: "secret", rememberToken: true }), { tokenStored: false });
  assert.ok(!fs.readFileSync(path.join(dir, "connection.json"), "utf8").includes("token"));
  await saveConnection(dir, fakeCrypt(), { url: "h", token: "secret", rememberToken: false });
  assert.deepEqual(await loadSaved(dir, fakeCrypt()), { url: "http://h/", token: undefined });
});

test("loadSaved survives a missing file, broken JSON and an undecryptable token", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-"));
  assert.equal(await loadSaved(dir, fakeCrypt()), null);
  fs.writeFileSync(path.join(dir, "connection.json"), "{nope");
  assert.equal(await loadSaved(dir, fakeCrypt()), null);
  fs.writeFileSync(path.join(dir, "connection.json"), JSON.stringify({ url: "http://h/", token_enc: "Z2FyYmFnZQ==" }));
  assert.deepEqual(await loadSaved(dir, fakeCrypt()), { url: "http://h/", token: undefined });
});

test("describeCheck explains the core's answer", () => {
  assert.equal(describeCheck(200), null);
  assert.match(describeCheck(null), /not reachable/);
  assert.match(describeCheck(401, "unauthorized"), /token/);
  assert.match(describeCheck(403, "bad_host"), /--token/);
  assert.match(describeCheck(404), /API v1/);
});

// @ts-check
// What: where the app finds the core it talks to: command line, environment, or the saved connection.
// Why:  option A of the design (thin client): the app never starts a core itself, it connects to one that runs
//       somewhere (`--url`, `--token`). The access method stays replaceable: today a bearer token, later an RNS identity.
// How:  pure functions plus a small JSON file in the app's data folder. The token is stored only encrypted by the
//       operating system (Electron safeStorage, passed in as `Crypt`); without that it is not stored at all.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

export const DEFAULT_URL = "http://127.0.0.1:8000/";
const FILE = "connection.json";

/**
 * @typedef {object} Connection
 * @property {string} url    normalised base URL of the core, ends with "/"
 * @property {string} [token]
 * @property {"cli" | "env" | "saved" | "local"} source
 */

/**
 * @typedef {object} Crypt  encryption by the operating system (Keychain, DPAPI, libsecret)
 * @property {() => Promise<boolean>} available
 * @property {(text: string) => Promise<Buffer>} encrypt
 * @property {(data: Buffer) => Promise<string>} decrypt
 */

/**
 * @typedef {object} Saved
 * @property {string} url
 * @property {string} [token_enc]  base64 of the OS-encrypted token
 */

/**
 * Turn user input into a base URL: adds "http://" if missing, keeps a path prefix, drops query and fragment.
 * @param {string} input @returns {string} @throws {Error} if it is not a usable http(s) URL
 */
export function normalizeUrl(input) {
  let text = (input || "").trim();
  if (!text) throw new Error("Please enter the address of the core.");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = "http://" + text;
  let u;
  try { u = new URL(text); } catch { throw new Error(`Not a valid address: ${input}`); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("The address must start with http:// or https://");
  if (u.username || u.password) throw new Error("Put the token in the token field, not into the address.");
  u.search = ""; u.hash = "";
  if (!u.pathname.endsWith("/")) u.pathname += "/";
  return u.toString();
}

/**
 * Read `--url`, `--token` and `--token-file` from the command line; everything else (Chromium switches,
 * macOS `-psn_…`) is ignored.
 * @param {string[]} argv arguments after the executable (and after the app path in development)
 * @returns {{ url?: string, token?: string, tokenFile?: string, localCore?: boolean }}
 */
export function parseCli(argv) {
  const { values } = parseArgs({
    args: argv, strict: false, allowPositionals: true,
    options: { url: { type: "string" }, token: { type: "string" }, "token-file": { type: "string" }, "local-core": { type: "boolean" } },
  });
  const str = (/** @type {unknown} */ v) => (typeof v === "string" && v ? v : undefined);
  return { url: str(values.url), token: str(values.token), tokenFile: str(values["token-file"]),
           localCore: values["local-core"] === true || undefined };
}

/**
 * Pick the connection: command line beats environment beats the saved one. Returns null if nothing is set,
 * then the app shows its connect window.
 * @param {{ cli: ReturnType<typeof parseCli>, env: Record<string, string | undefined>, saved: { url: string, token?: string } | null,
 *           readFile?: (p: string) => string }} input
 * @returns {Connection | null}
 */
export function resolveConnection({ cli, env, saved, readFile = (p) => fs.readFileSync(p, "utf8") }) {
  const fileToken = cli.tokenFile ? readFile(cli.tokenFile).trim() : undefined;
  if (cli.url) return { url: normalizeUrl(cli.url), token: cli.token || fileToken || env.SAMVADA_TOKEN || undefined, source: "cli" };
  if (env.SAMVADA_URL) return { url: normalizeUrl(env.SAMVADA_URL), token: cli.token || fileToken || env.SAMVADA_TOKEN || undefined, source: "env" };
  if (saved) return { url: saved.url, token: cli.token || fileToken || saved.token, source: "saved" };
  return null;
}

/**
 * Load the saved connection from `dir`. A token that can no longer be decrypted is dropped, not fatal.
 * @param {string} dir @param {Crypt} crypt @returns {Promise<{ url: string, token?: string } | null>}
 */
export async function loadSaved(dir, crypt) {
  /** @type {Saved} */
  let data;
  try { data = JSON.parse(fs.readFileSync(path.join(dir, FILE), "utf8")); } catch { return null; }
  if (!data || typeof data.url !== "string") return null;
  let url;
  try { url = normalizeUrl(data.url); } catch { return null; }
  let token;
  if (data.token_enc && await crypt.available()) {
    try { token = await crypt.decrypt(Buffer.from(data.token_enc, "base64")); } catch { token = undefined; }
  }
  return { url, token };
}

/**
 * Save the connection. The token is written only if `rememberToken` and OS encryption is available.
 * @param {string} dir @param {Crypt} crypt @param {{ url: string, token?: string, rememberToken: boolean }} conn
 * @returns {Promise<{ tokenStored: boolean }>}
 */
export async function saveConnection(dir, crypt, conn) {
  /** @type {Saved} */
  const data = { url: normalizeUrl(conn.url) };
  const tokenStored = Boolean(conn.token && conn.rememberToken && await crypt.available());
  if (tokenStored && conn.token) data.token_enc = (await crypt.encrypt(conn.token)).toString("base64");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, FILE);
  fs.writeFileSync(file + ".tmp", JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(file + ".tmp", file);
  return { tokenStored };
}

/**
 * Explain the outcome of `GET /api/v1/status` in words for the connect window.
 * @param {number | null} status HTTP status, null if the core could not be reached
 * @param {string} [code] the core's error code
 * @returns {string | null} null if the connection works
 */
export function describeCheck(status, code) {
  if (status === 200) return null;
  if (status === null) return "The core is not reachable at this address. Is it running, and is the port open?";
  if (status === 401) return "The core needs a token, or the token is wrong.";
  if (code === "bad_host") return "This core accepts only local connections. Start it with --token to reach it over the network.";
  if (code === "cross_origin") return "The core refused the request (cross_origin).";
  if (status === 404) return "No samvada API v1 at this address.";
  return `The core answered ${status}${code ? ` (${code})` : ""}.`;
}

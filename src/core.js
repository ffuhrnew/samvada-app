// @ts-check
// What: starts a samvada core as a child process of the app (the "sidecar", option B of the design).
// Why:  so a user without any server can use the app: it runs its own core on loopback, with its own identity and
//       data in the app's data folder. The core's side of this is documented in samvada's docs/sidecar.md.
// How:  find a way to run the core (SAMVADA_CORE, `samvada` on PATH, or a Python that can import it), start it with
//       `--port 0 --ready-line --exit-on-stdin-eof`, read the one JSON "ready" line from stdout to learn the port,
//       and keep stdin open: when the app ends, the pipe closes and the core stops by itself.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Arguments that put the core into sidecar mode. */
export const SIDECAR_ARGS = ["--host", "127.0.0.1", "--port", "0", "--ready-line", "--exit-on-stdin-eof"];

/**
 * Split a command line like `python3 -m samvada` into words (no quoting rules, enough for SAMVADA_CORE).
 * @param {string} text @returns {string[]}
 */
export function splitCommand(text) {
  return text.trim().split(/\s+/).filter(Boolean);
}

/**
 * Where the installed packages of the core put the program. A desktop app started from the Dock or the Start menu does
 * not get the PATH of a shell, so `samvada` is not always found by name: these places are tried as well.
 * @param {Record<string, string | undefined>} env
 * @param {NodeJS.Platform} [platform]
 * @param {string} [home]
 * @returns {string[]}
 */
export function knownCorePaths(env, platform = process.platform, home = os.homedir()) {
  if (platform === "win32") {
    return [env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, "Programs", "samvada-core", "samvada.exe"),   // setup .exe (per user)
      env.ProgramFiles && path.win32.join(env.ProgramFiles, "samvada-core", "samvada.exe"),
      path.win32.join(home, ".local", "bin", "samvada.exe")].filter((p) => typeof p === "string");          // pipx
  }
  return platform === "darwin"
    ? ["/usr/local/bin/samvada", "/opt/homebrew/bin/samvada", path.join(home, ".local", "bin", "samvada")]   // .pkg, Homebrew, pipx
    : ["/usr/bin/samvada", "/usr/local/bin/samvada", path.join(home, ".local", "bin", "samvada")];           // .deb, local, pipx
}

/**
 * Find a command that runs the core, or null. Order: SAMVADA_CORE (explicit), `samvada` on PATH, the places where the
 * core's packages install it, then a Python interpreter that can `import samvada`.
 * @param {Record<string, string | undefined>} env
 * @param {(cmd: string[]) => boolean} [works] test hook: does this command exist? (default: really runs it)
 * @param {string[]} [known] test hook: the install places to try (default: knownCorePaths for this system)
 * @returns {string[] | null}
 */
export function findCoreCommand(env, works = defaultWorks, known = knownCorePaths(env)) {
  if (env.SAMVADA_CORE) return splitCommand(env.SAMVADA_CORE);
  /** @type {string[][]} */
  const candidates = [
    ["samvada"],
    ...known.map((p) => [p]),
    ...(env.SAMVADA_PYTHON ? [[env.SAMVADA_PYTHON, "-m", "samvada"]] : []),
    ["python3", "-m", "samvada"], ["python", "-m", "samvada"], ["py", "-3", "-m", "samvada"],
  ];
  return candidates.find(works) || null;
}

/**
 * The text shown when no usable core was found: what to install first, and where to get it.
 * @param {NodeJS.Platform} [platform]
 * @returns {string}
 */
export function missingCoreMessage(platform = process.platform) {
  const file = platform === "win32" ? "the setup .exe (samvada-core-…-windows-x64-setup.exe)"
    : platform === "darwin" ? "the .dmg (samvada-core-…-macos-arm64 or -x86_64), open it and run the .pkg"
    : "the .deb (sudo apt install ./samvada_…_<arch>.deb)";
  return "The app needs the samvada core on this computer for its own core, and none was found "
    + "(or the one found is too old for the sidecar mode).\n\n"
    + "1. Install the core first: download " + file + " from https://github.com/ffuhrnew/samvada/releases/latest.\n"
    + "2. Optional, for a core that runs all the time: run the service script that comes with the package.\n"
    + "3. Start this app again and choose the local core, or enter the address of a core that already runs.";
}

/** @param {string[]} cmd */
function defaultWorks(cmd) {
  // `--help` exits quickly and proves the package is importable without starting Reticulum. The help of a core with
  // sidecar mode lists --ready-line; an older core is not usable here, so it counts as not found.
  const r = spawnSync(cmd[0], [...cmd.slice(1), "--help"], { encoding: "utf8", timeout: 20000, windowsHide: true });
  return r.status === 0 && String(r.stdout).includes("--ready-line");
}

/**
 * @typedef {object} LocalCore
 * @property {string} url    base URL with trailing slash
 * @property {string} token  random token the app uses for this core
 * @property {() => Promise<void>} stop
 */

/**
 * Start the core and wait until it listens.
 * @param {{ command: string[], dataDir: string, env?: Record<string, string | undefined>, timeoutMs?: number,
 *           onLog?: (line: string) => void }} opts
 *   dataDir: the core's private folder (identity, database, Reticulum config, plugins) is created inside it
 * @returns {Promise<LocalCore>}
 */
export function startLocalCore({ command, dataDir, env = process.env, timeoutMs = 90000, onLog = () => {} }) {
  const token = crypto.randomBytes(24).toString("hex");
  for (const sub of ["data", "reticulum", "plugins"]) fs.mkdirSync(path.join(dataDir, sub), { recursive: true });
  const args = [...command.slice(1), ...SIDECAR_ARGS,
    "--storage-dir", path.join(dataDir, "data"),
    "--reticulum-config-dir", path.join(dataDir, "reticulum"),
    "--plugin-dir", path.join(dataDir, "plugins")];
  // The token travels in the environment, not on the command line (other users could read the latter).
  const child = spawn(command[0], args, {
    env: { ...env, SAMVADA_TOKEN: token }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  child.stderr.on("data", (c) => String(c).split("\n").filter(Boolean).forEach(onLog));
  const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));

  /** @type {Promise<LocalCore>} */
  const ready = new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error("The local core did not start in time.")), timeoutMs);
    child.once("error", (e) => { clearTimeout(timer); reject(new Error(`Cannot run the core: ${e.message}`)); });
    void exited.then((code) => { clearTimeout(timer); reject(new Error(`The local core stopped during start (exit code ${code}).`)); });
    child.stdout.on("data", (chunk) => {
      out += chunk;
      const line = out.split("\n").find((l) => l.startsWith("{"));
      if (!line) return;
      try {
        const info = JSON.parse(line);
        if (info.event !== "ready" || !info.port) return;
        clearTimeout(timer);
        resolve({ url: `http://127.0.0.1:${info.port}/`, token, stop });
      } catch { /* incomplete line: wait for more */ }
    });
  });

  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.stdin.end();                       // the core sees EOF and shuts down cleanly
    const killer = setTimeout(() => child.kill("SIGKILL"), 8000);
    await exited;
    clearTimeout(killer);
  }
  // If startup fails, make sure no half-started child is left behind.
  return ready.catch(async (e) => { await stop(); throw e; });
}

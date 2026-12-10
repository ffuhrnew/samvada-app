// @ts-check
// What: Electron main process of samvada-app, the desktop front end of a samvada core.
// Why:  the app connects to a core that runs elsewhere (option A, thin client) or starts one of its own as a
//       child process (option B, sidecar, core.js). It contains no core code; everything goes through API v1.
// How:  1. find the connection (--url/--token, SAMVADA_URL/SAMVADA_TOKEN, saved, or ask in the connect window),
//       2. check it with GET /api/v1/status, 3. start the local same-origin proxy (proxy.js) and open the UI from it.
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session, shell } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describeCheck, DEFAULT_URL, loadSaved, normalizeUrl, parseCli, resolveConnection, saveConnection } from "./config.js";
import { findCoreCommand, startLocalCore } from "./core.js";
import { SESSION_COOKIE, startProxy } from "./proxy.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(app.getAppPath(), "ui");
const PARTITION = "samvada";      // in-memory session: nothing the UI stores outlives the app

/** @type {import("./config.js").Crypt} OS encryption; on Linux only a real keyring counts, not the "basic_text" fallback */
const crypt = {
  available: async () => (await safeStorage.isAsyncEncryptionAvailable())
    && (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text"),
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
};

/** @type {BrowserWindow | null} */ let mainWindow = null;
/** @type {BrowserWindow | null} */ let connectWindow = null;
/** @type {import("./proxy.js").LocalProxy | null} */ let proxy = null;
/** @type {import("./config.js").Connection | null} */ let current = null;
/** @type {import("./core.js").LocalCore | null} the core this app started itself, if any */ let localCore = null;
/** @type {{ url: string, error: string | null }} */ let connectInitial = { url: DEFAULT_URL, error: null };

/**
 * Start the app's own core (sidecar) and return a connection to it. Re-uses it if already running.
 * @returns {Promise<{ conn: import("./config.js").Connection } | { error: string }>}
 */
async function useLocalCore() {
  if (!localCore) {
    const command = findCoreCommand(process.env);
    if (!command) {
      return { error: "No samvada core found on this computer. Install it with `pip install git+https://github.com/ffuhrnew/samvada` "
        + "(needs Python 3.11+), or set SAMVADA_CORE to the command that starts it." };
    }
    try {
      // The core's own folder lives in the app's data folder: its identity is the user's address in the network.
      localCore = await startLocalCore({ command, dataDir: path.join(app.getPath("userData"), "core"),
        onLog: (line) => console.error("[core] " + line) });
    } catch (e) {
      return { error: /** @type {Error} */ (e).message };
    }
  }
  const problem = await checkCore(localCore.url, localCore.token);
  if (problem) { await stopLocalCore(); return { error: problem }; }
  return { conn: { url: localCore.url, token: localCore.token, source: "local" } };
}

async function stopLocalCore() {
  const c = localCore;
  localCore = null;
  if (c) await c.stop();
}

/**
 * Ask the core who it is. Returns null if the connection works, otherwise a sentence for the user.
 * @param {string} url @param {string | undefined} token @returns {Promise<string | null>}
 */
async function checkCore(url, token) {
  try {
    const r = await fetch(new URL("api/v1/status", url), {
      headers: token ? { Authorization: "Bearer " + token } : {}, signal: AbortSignal.timeout(10000),
    });
    let code;
    try { code = (await r.json()).error; } catch { /* no JSON body */ }
    return describeCheck(r.status, code);
  } catch {
    return describeCheck(null);
  }
}

/** Open the main window for a working connection. @param {import("./config.js").Connection} conn */
async function openMain(conn) {
  await closeMain();
  if (!fs.existsSync(path.join(UI_DIR, "index.html"))) {
    dialog.showErrorBox("samvada", "The web UI is missing in this build (ui/index.html). Run `npm run fetch-ui`.");
    app.quit();
    return;
  }
  const secret = crypto.randomBytes(32).toString("hex");
  proxy = await startProxy({ uiDir: UI_DIR, coreUrl: conn.url, token: conn.token, secret });
  current = conn;
  const ses = session.fromPartition(PARTITION);
  // The proxy only forwards to the core if this cookie is present; page scripts cannot read it (httpOnly).
  await ses.cookies.set({ url: proxy.origin, name: SESSION_COOKIE, value: secret, httpOnly: true, sameSite: "strict" });

  const win = new BrowserWindow({
    width: 1200, height: 800, minWidth: 420, minHeight: 400, title: windowTitle(conn), show: false,
    webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  mainWindow = win;
  win.on("page-title-updated", (e) => { e.preventDefault(); });   // keep "samvada – <core>" in the title bar
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => { if (mainWindow === win) { mainWindow = null; void closeProxy(); } });
  guardNavigation(win, proxy.origin);
  await win.loadURL(proxy.origin + "/");
}

/** @param {import("./config.js").Connection} conn */
function windowTitle(conn) {
  return `samvada – ${new URL(conn.url).host}`;
}

async function closeProxy() {
  const p = proxy;
  proxy = null;
  if (p) await p.close();
}

async function closeMain() {
  const w = mainWindow;
  mainWindow = null;
  if (w && !w.isDestroyed()) w.destroy();
  await closeProxy();
}

/**
 * Keep the window on the local origin; links to other sites open in the system browser.
 * @param {BrowserWindow} win @param {string} origin
 */
function guardNavigation(win, origin) {
  const external = (/** @type {string} */ url) => {
    if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) void shell.openExternal(url);
  };
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(origin + "/")) { e.preventDefault(); external(url); }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: "deny" }; });
}

/** Show the connect window, prefilled with the last address and an optional error. */
function showConnect() {
  if (connectWindow && !connectWindow.isDestroyed()) { connectWindow.focus(); return; }
  const win = new BrowserWindow({
    width: 520, height: 620, resizable: false, title: "Connect to a samvada core", show: false,
    webPreferences: {
      preload: path.join(HERE, "connect-preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false,
    },
  });
  connectWindow = win;
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    connectWindow = null;
    if (!mainWindow) app.quit();    // closing the connect window without a connection ends the app
  });
  guardNavigation(win, "file://");
  void win.loadFile(path.join(HERE, "connect.html"));
}

ipcMain.handle("connect:initial", async () => ({ ...connectInitial, canStoreToken: await crypt.available() }));

ipcMain.handle("connect:submit", async (_e, /** @type {{ url: string, token: string, remember: boolean }} */ form) => {
  let url;
  try { url = normalizeUrl(String(form.url || "")); } catch (e) { return { error: /** @type {Error} */ (e).message }; }
  const token = String(form.token || "").trim() || undefined;
  const problem = await checkCore(url, token);
  if (problem) return { error: problem };
  await saveConnection(app.getPath("userData"), crypt, { url, token, rememberToken: Boolean(form.remember) });
  const w = connectWindow;
  await openMain({ url, token, source: "saved" });
  connectWindow = null;
  if (w && !w.isDestroyed()) w.destroy();
  return { error: null };
});

ipcMain.handle("connect:local", async () => {
  const r = await useLocalCore();
  if ("error" in r) return { error: r.error };
  const w = connectWindow;
  await openMain(r.conn);
  connectWindow = null;
  if (w && !w.isDestroyed()) w.destroy();
  return { error: null };
});

/** Switch to another core: close the UI and ask again. */
async function changeConnection() {
  connectInitial = { url: current ? current.url : DEFAULT_URL, error: null };
  showConnect();          // open first, so closing the main window does not quit the app
  await closeMain();
  await stopLocalCore();  // a core we started is ours to stop; remote cores are left alone
}

function buildMenu() {
  const mac = process.platform === "darwin";
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    ...(mac ? [{ role: /** @type {const} */ ("appMenu") }] : []),
    {
      label: "File",
      submenu: [
        { label: "Connection…", accelerator: "CmdOrCtrl+K", click: () => { void changeConnection(); } },
        { type: "separator" },
        mac ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, { type: "separator" },
        { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        { label: "samvada-app on GitHub", click: () => { void shell.openExternal("https://github.com/ffuhrnew/samvada-app"); } },
        { label: "Reticulum", click: () => { void shell.openExternal("https://reticulum.network"); } },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Arguments meant for the app: in development Electron's argv also holds the app path. */
function appArgs() {
  return process.argv.slice(app.isPackaged ? 1 : 2);
}

async function start() {
  buildMenu();
  // No web page of the UI needs camera, notifications or the like.
  session.fromPartition(PARTITION).setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  // Downloads (samvada-web saves /file/ links via fetch → Blob → <a download>): always ask where to save,
  // starting in the Downloads folder with the name the core gave in Content-Disposition.
  session.fromPartition(PARTITION).on("will-download", (_e, item) => {
    item.setSaveDialogOptions({ defaultPath: path.join(app.getPath("downloads"), item.getFilename()) });
  });
  /** @type {import("./config.js").Connection | null} */
  let conn = null;
  const cli = parseCli(appArgs());
  if (cli.localCore) {
    const r = await useLocalCore();
    if ("conn" in r) { await openMain(r.conn); return; }
    connectInitial = { url: DEFAULT_URL, error: r.error };
    showConnect();
    return;
  }
  try {
    conn = resolveConnection({ cli, env: process.env, saved: await loadSaved(app.getPath("userData"), crypt) });
  } catch (e) {
    connectInitial = { url: DEFAULT_URL, error: /** @type {Error} */ (e).message };
  }
  if (conn) {
    const problem = await checkCore(conn.url, conn.token);
    if (!problem) { await openMain(conn); return; }
    connectInitial = { url: conn.url, error: problem };
  }
  showConnect();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const w = mainWindow || connectWindow;
    if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
  });
  app.on("web-contents-created", (_e, contents) => {
    contents.on("will-attach-webview", (e) => e.preventDefault());
  });
  app.on("activate", () => {
    if (!mainWindow && !connectWindow) {
      if (current) void openMain(current); else showConnect();
    }
  });
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
  app.on("before-quit", () => { void closeProxy(); void stopLocalCore(); });
  app.whenReady().then(start).catch((e) => {
    dialog.showErrorBox("samvada", String(e && e.stack ? e.stack : e));
    app.quit();
  });
}

/* اپ ویندوز «مدار»: همان سایت، آفلاین و فقط نمایشی، از روی یک فولدر دیتا روی همین کامپیوتر.
   - اجرای اول: انتخاب فولدر دیتا. اگر فولدر از قبل دیتا دارد (کپی با هارد) همان استفاده می‌شود؛
     وگرنه با نام کاربری و رمز سایت وصل می‌شود و همه‌چیز دانلود می‌شود.
   - سرور خود سایت (همان کد) با حالت آفلاین روی 127.0.0.1 اجرا می‌شود و پنجره آن را نشان می‌دهد.
   - «به‌روزرسانی از سرور»: فقط تغییرات را می‌گیرد؛ هر بار که اپ باز شود هم بی‌صدا بررسی می‌کند. */
const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const net = require("net");
const http = require("http");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { Sync, pair, readJSON, writeJSON } = require("./sync");
const { sign } = require("./token");

const DEFAULT_SERVER = "https://present.vivide.ir";
if (process.env.MADAR_USERDATA) app.setPath("userData", process.env.MADAR_USERDATA);   // tests: a throwaway profile
const packaged = app.isPackaged;
const RES = packaged ? process.resourcesPath : path.join(__dirname, "bundle");
const SERVER_DIR = packaged ? path.join(RES, "server") : path.join(__dirname, "..", "server");
const WEB_DIST = packaged ? path.join(RES, "web-dist") : path.join(__dirname, "..", "web", "dist");
const NODE_EXE = packaged ? path.join(RES, "node", "node.exe") : "node";
const settingsFile = () => path.join(app.getPath("userData"), "settings.json");

let mainWin = null, uiWin = null, server = null, port = 0, quitting = false;
let syncCtl = null, lastPlan = null;

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => { const w = mainWin || uiWin; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } });

const dataDir = () => (readJSON(settingsFile()) || {}).dataDir || null;
const hasData = (dir) => !!dir && fs.existsSync(path.join(dir, "app.json")) && fs.existsSync(path.join(dir, "madar.db"));

/* ---------------- embedded server ---------------- */
function freePort() {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}
function waitReady(p, ms = 20000) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const req = http.get({ host: "127.0.0.1", port: p, path: "/api/me", timeout: 2000 }, (res) => { res.resume(); resolve(); });
      req.on("error", () => (Date.now() - t0 > ms ? reject(new Error("سرور داخلی بالا نیامد")) : setTimeout(tryOnce, 250)));
    };
    tryOnce();
  });
}
async function startServer() {
  const dir = dataDir();
  const cfg = readJSON(path.join(dir, "app.json")) || {};
  if (!cfg.jwtSecret) { cfg.jwtSecret = crypto.randomBytes(32).toString("hex"); writeJSON(path.join(dir, "app.json"), cfg); }
  port = await freePort();
  const logFile = fs.openSync(path.join(app.getPath("userData"), "server.log"), "a");
  server = spawn(NODE_EXE, [path.join(SERVER_DIR, "server.js")], {
    cwd: SERVER_DIR, windowsHide: true, stdio: ["ignore", logFile, logFile],
    env: {
      ...process.env, PORT: String(port), MADAR_OFFLINE: "1", HLS_ENABLED: "0", HLS_AUTO_BACKFILL: "0",
      DB_PATH: path.join(dir, "madar.db"), UPLOADS_DIR: path.join(dir, "uploads"), WEB_DIST, JWT_SECRET: cfg.jwtSecret,
      ...(packaged ? { NODE_PATH: path.join(SERVER_DIR, "_modules") } : {}),   // see prepare.js
    },
  });
  const died = new Promise((_, reject) => server.once("exit", (code) => reject(new Error(
    `سرور داخلی اجرا نشد (کد ${code}). جزئیات در ${path.join(app.getPath("userData"), "server.log")}`))));
  server.on("exit", (code) => { server = null; if (!quitting && code) console.error("server exited", code); });
  await Promise.race([waitReady(port), died]);
  died.catch(() => {});
}
function stopServer() {
  return new Promise((resolve) => {
    if (!server) return resolve();
    const s = server; server = null;
    s.once("exit", () => resolve());
    s.kill();
    setTimeout(resolve, 4000);
  });
}

/* ---------------- windows ---------------- */
function sessionFor(dir) {
  const cfg = readJSON(path.join(dir, "app.json")) || {};
  const u = cfg.user || {};
  const user = { id: u.id, username: u.username, role: "viewer", owner: false };
  return { token: sign(user, cfg.jwtSecret), user };
}
async function openMain() {
  const dir = dataDir();
  await startServer();
  const s = sessionFor(dir);
  mainWin = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600, show: false, backgroundColor: "#0d0f14", title: "مدار",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: false,
      additionalArguments: [`--madar-session=${Buffer.from(JSON.stringify(s)).toString("base64")}`],
    },
  });
  mainWin.once("ready-to-show", () => { mainWin.maximize(); mainWin.show(); });
  mainWin.on("closed", () => { mainWin = null; });
  // links to other sites open in the normal browser, never inside the app
  mainWin.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
  mainWin.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(`http://127.0.0.1:${port}`)) { e.preventDefault(); shell.openExternal(url); } });
  await mainWin.loadURL(`http://127.0.0.1:${port}/`);
  buildMenu();
  // quiet check: if the site has something new, offer the update
  setTimeout(() => quietCheck(), 4000);
}
const UI_SIZE = { "setup.html": [600, 760], "sync.html": [600, 580] };
function openUi(page, opts = {}) {
  const [w, h] = UI_SIZE[page] || [560, 520];
  if (uiWin) { uiWin.setContentSize(w, h); uiWin.loadFile(path.join(__dirname, "ui", page)); uiWin.focus(); return uiWin; }
  uiWin = new BrowserWindow({
    width: opts.width || w, height: opts.height || h, useContentSize: true, resizable: false, minimizable: true, maximizable: false,
    parent: mainWin || undefined, modal: false, backgroundColor: "#12151c", title: "مدار", autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "ui-preload.js"), contextIsolation: true },
  });
  uiWin.on("closed", () => { uiWin = null; if (!mainWin && !quitting && !hasData(dataDir())) app.quit(); });
  uiWin.loadFile(path.join(__dirname, "ui", page));
  return uiWin;
}
const sendUi = (ch, data) => { if (uiWin && !uiWin.isDestroyed()) uiWin.webContents.send(ch, data); };

function buildMenu() {
  const tpl = [
    {
      label: "مدار",
      submenu: [
        { label: "به‌روزرسانی از سرور…", accelerator: "CmdOrCtrl+U", click: () => openUi("sync.html") },
        { label: "باز کردن فولدر دیتا", click: () => shell.openPath(dataDir()) },
        { label: "تغییر فولدر دیتا…", click: () => openUi("setup.html") },
        { type: "separator" },
        { label: "خروج", role: "quit" },
      ],
    },
    {
      label: "نمایش",
      submenu: [
        { label: "تمام‌صفحه", accelerator: "F11", click: () => mainWin && mainWin.setFullScreen(!mainWin.isFullScreen()) },
        { label: "بارگذاری دوباره", accelerator: "F5", click: () => mainWin && mainWin.reload() },
        { type: "separator" },
        { label: "بزرگ‌نمایی", role: "zoomIn" }, { label: "کوچک‌نمایی", role: "zoomOut" }, { label: "اندازهٔ عادی", role: "resetZoom" },
        ...(packaged ? [] : [{ type: "separator" }, { role: "toggleDevTools" }]),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

async function quietCheck() {
  try {
    const plan = await new Sync(dataDir()).check();
    lastPlan = plan;
    if (!plan.upToDate) { openUi("sync.html"); }
  } catch { /* offline or server unreachable: just keep working with what's on disk */ }
}

/* ---------------- IPC from the setup / update windows ---------------- */
ipcMain.handle("state", () => {
  const dir = dataDir();
  const cfg = dir ? readJSON(path.join(dir, "app.json")) : null;
  return {
    dataDir: dir, hasData: hasData(dir), defaultServer: DEFAULT_SERVER, running: !!mainWin,
    cfg: cfg && { server: cfg.server, user: cfg.user, quality: cfg.quality || "hi", syncedAt: cfg.syncedAt, files: cfg.files, totalBytes: cfg.totalBytes },
  };
});
ipcMain.handle("pick-folder", async () => {
  const r = await dialog.showOpenDialog(uiWin, { title: "فولدر دیتای مدار", properties: ["openDirectory", "createDirectory"] });
  if (r.canceled || !r.filePaths[0]) return null;
  const dir = r.filePaths[0];
  const cfg = readJSON(path.join(dir, "app.json"));
  return { dir, hasData: hasData(dir), user: cfg && cfg.user, syncedAt: cfg && cfg.syncedAt };
});
// a folder that already holds data (e.g. copied from a hard disk): just use it
ipcMain.handle("use-folder", async (e, dir) => {
  if (!hasData(dir)) throw new Error("این فولدر دیتای مدار ندارد");
  const s = readJSON(settingsFile()) || {};
  writeJSON(settingsFile(), { ...s, dataDir: dir });
  if (mainWin) { await stopServer(); mainWin.destroy(); mainWin = null; }
  await openMain();                 // open the archive first, then close this window (else the app would quit)
  if (uiWin) uiWin.close();
  return true;
});
// an empty folder: connect with the site account, then a full download
ipcMain.handle("connect", async (e, { dir, server, username, password, quality }) => {
  fs.mkdirSync(dir, { recursive: true });
  const srv = String(server || DEFAULT_SERVER).trim().replace(/\/+$/, "");
  const r = await pair(srv, username, password, require("os").hostname());
  writeJSON(path.join(dir, "app.json"), { server: srv, deviceToken: r.token, user: r.user, quality: quality === "all" ? "all" : "hi" });
  const s = readJSON(settingsFile()) || {};
  writeJSON(settingsFile(), { ...s, dataDir: dir });
  return { user: r.user };
});
ipcMain.handle("set-quality", (e, q) => { new Sync(dataDir()).saveCfg({ quality: q === "all" ? "all" : "hi" }); return true; });
ipcMain.handle("check", async () => {
  lastPlan = await new Sync(dataDir()).check();
  const { manifest, todo, stale, ...rest } = lastPlan;
  return { ...rest, todoFiles: todo.length, staleFiles: stale.length, version: manifest.version };
});
ipcMain.handle("run-sync", async () => {
  const sync = new Sync(dataDir());
  const plan = lastPlan || await sync.check();
  syncCtl = new AbortController();
  try {
    const r = await sync.run(plan, (p) => sendUi("progress", p), syncCtl.signal, {
      beforeSwap: async () => { if (mainWin) await stopServer(); },
    });
    lastPlan = null;
    if (r.ok) {
      if (mainWin) { await startServer(); await mainWin.loadURL(`http://127.0.0.1:${port}/`); }
    }
    return r;
  } finally { syncCtl = null; }
});
ipcMain.handle("cancel-sync", () => { if (syncCtl) syncCtl.abort(); return true; });
ipcMain.handle("open-app", async () => { if (!mainWin) await openMain(); if (uiWin) uiWin.close(); return true; });
ipcMain.handle("close-ui", () => { if (uiWin) uiWin.close(); return true; });

/* ---------------- lifecycle ---------------- */
app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  if (hasData(dataDir())) {
    try { await openMain(); }
    catch (e) { dialog.showErrorBox("مدار", "اجرای اپ انجام نشد: " + (e && e.message)); openUi("setup.html"); }
  } else {
    openUi("setup.html");
  }
});
app.on("before-quit", () => { quitting = true; if (syncCtl) syncCtl.abort(); if (server) server.kill(); });
app.on("window-all-closed", () => app.quit());

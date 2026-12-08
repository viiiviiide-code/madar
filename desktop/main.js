/* اپ ویندوز «ره‌آورد»: همان سایت، آفلاین و فقط نمایشی، از روی یک فولدر دیتا روی همین کامپیوتر.
   - اجرای اول: انتخاب فولدر دیتا. اگر فولدر از قبل دیتا دارد (کپی با هارد) همان استفاده می‌شود؛
     وگرنه با نام کاربری و رمز سایت وصل می‌شود و همه‌چیز دانلود می‌شود.
   - سرور خود سایت (همان کد) با حالت آفلاین روی 127.0.0.1 اجرا می‌شود و پنجره آن را نشان می‌دهد.
   - «به‌روزرسانی از سرور»: فقط تغییرات را می‌گیرد؛ هر بار که اپ باز شود هم بی‌صدا بررسی می‌کند. */
const { app, BrowserWindow, WebContentsView, Menu, dialog, ipcMain, nativeTheme, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const net = require("net");
const http = require("http");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { Sync, pair, readJSON, writeJSON } = require("./sync");
const { sign } = require("./token");

const DEFAULT_SERVER = "https://present.vivide.ir";
// the app was called «مدار»: keep using the same profile folder so an installed copy keeps its settings
app.setPath("userData", process.env.MADAR_USERDATA || path.join(app.getPath("appData"), "Madar"));   // env: tests

// شتاب‌دهی گرافیکی اجباری (اختیاری، از منوی «برنامه»): روی بعضی سیستم‌ها ویندوز/کروم GPU را «لیست سیاه» می‌کند
// و ویدئو با پردازنده دیکد می‌شود و گیر می‌کند. با این گزینه GPU دوباره استفاده می‌شود.
// لپ‌تاپ‌هایی با دو کارت گرافیک (Intel داخلی + NVIDIA/AMD): کروم به‌طور پیش‌فرض کارت ضعیف داخلی را برمی‌دارد
// و ویدئوی ۱۰۸۰p/۶۰ را روی آن می‌کشد؛ این سوییچ همیشه کارت قوی‌تر را انتخاب می‌کند (روی سیستم تک‌کارته اثری ندارد)
app.commandLine.appendSwitch("force_high_performance_gpu");
try {
  const st = JSON.parse(fs.readFileSync(path.join(app.getPath("userData"), "settings.json"), "utf8"));
  if (st && st.gpuForce) {
    app.commandLine.appendSwitch("ignore-gpu-blocklist");
    app.commandLine.appendSwitch("enable-gpu-rasterization");
    app.commandLine.appendSwitch("enable-zero-copy");
  }
} catch {}
const packaged = app.isPackaged;
const RES = packaged ? process.resourcesPath : path.join(__dirname, "bundle");
const SERVER_DIR = packaged ? path.join(RES, "server") : path.join(__dirname, "..", "server");
const WEB_DIST = packaged ? path.join(RES, "web-dist") : path.join(__dirname, "..", "web", "dist");
const NODE_EXE = packaged ? path.join(RES, "node", "node.exe") : "node";
const settingsFile = () => path.join(app.getPath("userData"), "settings.json");

let mainWin = null, uiWin = null, server = null, port = 0, quitting = false;
let syncCtl = null, lastPlan = null;
// the main window: its own page is the title bar; the site and the dropdown menu are views on top of it
let site = null, pop = null, splash = null, theme = "dark", siteTitle = "", htmlFull = false, openMenu = null;
const APP_NAME = "ره‌آورد";
const SPLASH_MIN = 3200, SPLASH_OUT = 1350;       // ms: the loading screen's entrance, and its opening into the app
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const BAR = 40, UI_BAR = 38;
const THEMES = { dark: { bg: "#080A0F", ink: "#EDEEF3" }, light: { bg: "#EDEFF4", ink: "#171C2B" } };
const overlay = () => ({ color: THEMES[theme].bg, symbolColor: THEMES[theme].ink, height: BAR - 1 });
const uiFile = (name) => path.join(__dirname, "ui", name);

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => { const w = mainWin || uiWin; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } });

const dataDir = () => (readJSON(settingsFile()) || {}).dataDir || null;
const hasData = (dir) => !!dir && fs.existsSync(path.join(dir, "app.json")) && fs.existsSync(path.join(dir, "madar.db"));

/* ---------------- embedded server ---------------- */
// the same port every time when it's free: the site keeps the visitor's choices (view mode, …) per address
const PORT_PREFERRED = Number(process.env.MADAR_PORT) || 47615;
function freePort(want = PORT_PREFERRED) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(freePort(0)));                    // taken: any free one
    s.listen(want, () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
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
      ...process.env, PORT: String(port), HOST: "127.0.0.1", MADAR_OFFLINE: "1", HLS_ENABLED: "0", HLS_AUTO_BACKFILL: "0",
      DB_PATH: path.join(dir, "madar.db"), UPLOADS_DIR: path.join(dir, "uploads"), WEB_DIST, JWT_SECRET: cfg.jwtSecret,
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
async function openMain({ onShown } = {}) {
  htmlFull = false; openMenu = null; siteTitle = "";
  const chromePrefs = { preload: path.join(__dirname, "ui-preload.js"), contextIsolation: true };
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600, show: false, backgroundColor: THEMES[theme].bg, title: APP_NAME,
    titleBarStyle: "hidden", titleBarOverlay: overlay(), webPreferences: chromePrefs,
  });
  const menu = new WebContentsView({ webPreferences: { ...chromePrefs, transparent: true } });
  const intro = new WebContentsView({ webPreferences: { ...chromePrefs, transparent: true } });
  menu.setBackgroundColor("#00000000");
  intro.setBackgroundColor("#00000000");
  menu.setVisible(false);
  win.contentView.addChildView(menu);
  win.contentView.addChildView(intro);                 // on top of everything until the archive is ready
  mainWin = win; site = null; pop = menu; splash = intro;
  let view = null;

  for (const ev of ["resize", "maximize", "unmaximize", "restore", "enter-full-screen", "leave-full-screen"]) win.on(ev, layout);
  win.on("move", closeMenu);
  win.on("blur", closeMenu);
  win.on("focus", () => { if (!openMenu && site) site.webContents.focus(); });
  win.on("page-title-updated", (e) => e.preventDefault());
  win.on("closed", () => {
    for (const v of [view, menu, intro]) if (v && v.webContents && !v.webContents.isDestroyed()) v.webContents.close();
    if (mainWin === win) { mainWin = null; site = null; pop = null; splash = null; openMenu = null; }
  });
  for (const wc of [win.webContents, menu.webContents, intro.webContents]) shortcuts(wc);

  try {
    // 1. the window opens at once, with the loading screen; the archive gets ready behind it
    await Promise.all([win.loadFile(uiFile("titlebar.html")), menu.webContents.loadFile(uiFile("menu.html")),
      intro.webContents.loadFile(uiFile("splash.html"))]);
    layout();
    win.maximize();
    win.show();
    layout();
    const shownAt = Date.now();
    if (onShown) onShown();

    // 2. the embedded server and the site
    const dir = dataDir();
    await startServer();
    const s = sessionFor(dir);
    view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: false,
        additionalArguments: [`--madar-session=${Buffer.from(JSON.stringify(s)).toString("base64")}`],
      },
    });
    view.setBackgroundColor(THEMES[theme].bg);
    if (win.isDestroyed()) { view.webContents.close(); return; }     // closed while loading
    win.contentView.addChildView(view, 0);             // under the menu and the loading screen
    site = view;
    shortcuts(view.webContents);

    // a video going full screen covers the title bar too
    let wentFull = false;
    view.webContents.on("enter-html-full-screen", () => {
      htmlFull = true; closeMenu();
      if (!win.isFullScreen()) { wentFull = true; win.setFullScreen(true); }
      layout();
    });
    view.webContents.on("leave-html-full-screen", () => {
      htmlFull = false;
      if (wentFull) { wentFull = false; win.setFullScreen(false); }
      layout();
    });
    view.webContents.on("page-title-updated", (e, t) => { siteTitle = t; win.setTitle(t || APP_NAME); sendChrome(); });
    // links to other sites open in the normal browser, never inside the app
    view.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
    view.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(`http://127.0.0.1:${port}`)) { e.preventDefault(); shell.openExternal(url); } });

    layout();
    await view.webContents.loadURL(`http://127.0.0.1:${port}/`);
    await painted(view.webContents);

    // 3. open from the golden dot into the archive
    await sleep(Math.max(0, SPLASH_MIN - (Date.now() - shownAt)));
    await leaveSplash();
    if (!win.isDestroyed()) view.webContents.focus();
    // quiet check: if the site has something new, offer the update
    setTimeout(() => quietCheck(), 3000);
  } catch (e) {
    if (quitting || win.isDestroyed()) return;
    // the setup window opens before this one goes, so the app doesn't quit under the error message
    mainWin = null; site = null; pop = null; splash = null;
    openUi("setup.html");
    win.destroy();
    dialog.showErrorBox(APP_NAME, "اجرای اپ انجام نشد: " + (e && e.message));
  }
}
// resolves once the site has drawn its first screen (or after a while, whatever it shows)
async function painted(wc) {
  for (let i = 0; i < 60 && wc && !wc.isDestroyed(); i++) {
    if (await wc.executeJavaScript("!!document.querySelector('.topbar,.login-screen')").catch(() => false)) break;
    await sleep(150);
  }
  await sleep(250);
}
async function leaveSplash() {
  const intro = splash, win = mainWin;
  if (!intro || !win || win.isDestroyed()) return;
  intro.webContents.send("splash", "out");
  await sleep(SPLASH_OUT);
  if (win.isDestroyed()) return;
  win.contentView.removeChildView(intro);
  intro.webContents.close();
  if (splash === intro) splash = null;
}
function layout() {
  if (!mainWin || mainWin.isDestroyed()) return;
  const [width, height] = mainWin.getContentSize();
  const top = htmlFull || mainWin.isFullScreen() ? 0 : BAR;
  const bounds = { x: 0, y: top, width, height: Math.max(0, height - top) };
  for (const v of [site, pop, splash]) if (v) v.setBounds(bounds);
}

const UI_SIZE = { "setup.html": [600, 760], "sync.html": [600, 580] };
function openUi(page, opts = {}) {
  const [w, h] = UI_SIZE[page] || [560, 520];
  if (uiWin) { uiWin.setContentSize(w, h + UI_BAR); uiWin.loadFile(uiFile(page)); uiWin.focus(); return uiWin; }
  uiWin = new BrowserWindow({
    width: opts.width || w, height: opts.height || h + UI_BAR, useContentSize: true, resizable: false, minimizable: true, maximizable: false,
    parent: mainWin || undefined, modal: false, backgroundColor: "#12151c", title: APP_NAME,
    titleBarStyle: "hidden", titleBarOverlay: { color: "#12151c", symbolColor: "#eceef3", height: UI_BAR - 1 },
    webPreferences: { preload: path.join(__dirname, "ui-preload.js"), contextIsolation: true },
  });
  uiWin.on("closed", () => { uiWin = null; if (!mainWin && !quitting && !hasData(dataDir())) app.quit(); });
  uiWin.loadFile(uiFile(page));
  return uiWin;
}
const sendUi = (ch, data) => { if (uiWin && !uiWin.isDestroyed()) uiWin.webContents.send(ch, data); };

/* ---------------- حالت سبک و گزارش سیستم (برای سیستم‌های ضعیف) ---------------- */
const gpuStatus = () => { try { return app.getGPUFeatureStatus(); } catch { return {}; } };
async function systemReport() {
  const os = require("os");
  const g = gpuStatus();
  let gpus = "";
  try { const i = await app.getGPUInfo("basic"); gpus = (i.gpuDevice || []).map((d) => `${({ 4318: "NVIDIA", 32902: "Intel", 4098: "AMD" })[d.vendorId] || d.vendorId}:${d.deviceId}${d.driverVersion ? " (درایور " + d.driverVersion + ")" : ""}${d.active ? " ← در حال استفاده" : ""}`).join("، "); } catch {}
  const cpu = os.cpus();
  const text = [
    `ره‌آورد ${app.getVersion()} — Electron ${process.versions.electron} / Chromium ${process.versions.chrome}`,
    `ویندوز: ${os.release()} — معماری: ${process.arch}${process.arch === "arm64" ? " (ARM)" : ""}`,
    `پردازنده: ${cpu[0] ? cpu[0].model.trim() : "?"} — ${cpu.length} هسته`,
    `حافظه: ${(os.totalmem() / 1073741824).toFixed(1)} گیگابایت`,
    `کارت گرافیک: ${gpus || "؟"}`,
    `دیکد ویدئو با GPU: ${g.video_decode || "؟"}`,
    `ترکیب‌بندی GPU: ${g.gpu_compositing || "؟"} — Rasterization: ${g.rasterization || "؟"} — WebGL: ${g.webgl || "؟"}`,
    `شتاب اجباری گرافیک: ${(readJSON(settingsFile()) || {}).gpuForce ? "روشن" : "خاموش"}`,
    `فولدر دیتا: ${dataDir() || "-"}`,
  ].join("\n");
  const r = await dialog.showMessageBox(mainWin || undefined, { type: "info", title: "گزارش سیستم", message: "گزارش سیستم و پخش ویدئو", detail: text, buttons: ["کپی", "بستن"], defaultId: 1, cancelId: 1, noLink: true });
  if (r.response === 0) require("electron").clipboard.writeText(text);
}

/* ---------------- title bar menus (drawn by the app, so they match the site) ---------------- */
const MENUS = {
  get app() { return [
    { id: "sync", label: "به‌روزرسانی از سرور", icon: "refresh", key: "Ctrl+U" },
    { id: "folder", label: "باز کردن فولدر دیتا", icon: "folder" },
    { id: "change", label: "تغییر فولدر دیتا", icon: "swap" },
    "-",
    { id: "gpu", label: `شتاب گرافیکی اجباری: ${(readJSON(settingsFile()) || {}).gpuForce ? "روشن" : "خاموش"}`, icon: "reload" },
    { id: "report", label: "گزارش سیستم و پخش ویدئو", icon: "code" },
    "-",
    { id: "quit", label: "خروج", icon: "power" },
  ]; },
  view: [
    { id: "full", label: "تمام‌صفحه", icon: "full", key: "F11" },
    { id: "reload", label: "بارگذاری دوباره", icon: "reload", key: "F5" },
    "-",
    { id: "zoomIn", label: "بزرگ‌نمایی", icon: "plus", key: "Ctrl +" },
    { id: "zoomOut", label: "کوچک‌نمایی", icon: "minus", key: "Ctrl −" },
    { id: "zoomReset", label: "اندازهٔ عادی", icon: "one", key: "Ctrl 0" },
    ...(packaged ? [] : ["-", { id: "devtools", label: "DevTools", icon: "code", key: "F12" }]),
  ],
};
const zoom = (step) => { if (site) site.webContents.setZoomLevel(step ? Math.max(-3, Math.min(4, site.webContents.getZoomLevel() + step)) : 0); };
const ACTIONS = {
  sync: () => openUi("sync.html"),
  folder: () => shell.openPath(dataDir()),
  change: () => openUi("setup.html"),
  quit: () => app.quit(),
  full: () => mainWin && mainWin.setFullScreen(!mainWin.isFullScreen()),
  reload: () => site && site.webContents.reload(),
  zoomIn: () => zoom(0.5), zoomOut: () => zoom(-0.5), zoomReset: () => zoom(0),
  devtools: () => site && site.webContents.toggleDevTools(),
  gpu: async () => {
    const st = readJSON(settingsFile()) || {};
    writeJSON(settingsFile(), { ...st, gpuForce: !st.gpuForce });
    const r = await dialog.showMessageBox(mainWin || undefined, { type: "question", title: "شتاب گرافیکی", message: "تغییر وقتی اعمال می‌شود که برنامه دوباره باز شود.", buttons: ["راه‌اندازی مجدد حالا", "بعداً"], defaultId: 0, cancelId: 1, noLink: true });
    if (r.response === 0) { app.relaunch(); app.quit(); }
  },
  report: () => systemReport(),
};
// keyboard shortcuts, by physical key so they also work with the Persian layout
function shortcuts(wc) {
  wc.on("before-input-event", (e, i) => {
    if (i.type !== "keyDown") return;
    const ctrl = i.control || i.meta, is = (...codes) => codes.includes(i.code);
    if (i.key === "Escape" && openMenu) { e.preventDefault(); closeMenu(); return; }
    const id = ctrl && is("KeyU") ? "sync"
      : is("F11") ? "full"
      : is("F5") || (ctrl && is("KeyR")) ? "reload"
      : ctrl && is("Equal", "NumpadAdd") ? "zoomIn"
      : ctrl && is("Minus", "NumpadSubtract") ? "zoomOut"
      : ctrl && is("Digit0", "Numpad0") ? "zoomReset"
      : !packaged && is("F12") ? "devtools" : null;
    if (id) { e.preventDefault(); closeMenu(); ACTIONS[id](); }
  });
}
const chromeState = () => ({ theme, title: siteTitle, open: openMenu });
const sendChrome = () => { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("chrome", chromeState()); };
function closeMenu() {
  if (!openMenu) return;
  openMenu = null;
  if (!mainWin || mainWin.isDestroyed() || !pop) return;
  pop.webContents.send("menu", null);
  pop.setVisible(false);
  sendChrome();
  if (site) site.webContents.focus();
}
ipcMain.handle("chrome-state", () => chromeState());
ipcMain.handle("menu-toggle", (e, { which, x, hover }) => {
  if (!pop || splash || !MENUS[which] || (hover && !openMenu)) return;
  if (openMenu === which) { if (!hover) closeMenu(); return; }
  openMenu = which;
  pop.webContents.send("menu", { items: MENUS[which], x, theme });
  pop.setVisible(true);
  pop.webContents.focus();
  sendChrome();
});
ipcMain.handle("menu-close", () => closeMenu());
ipcMain.handle("menu-run", (e, id) => { closeMenu(); if (ACTIONS[id]) ACTIONS[id](); });
ipcMain.on("site-theme", (e, t) => {
  if (!mainWin || !site || e.sender !== site.webContents) return;
  theme = t === "light" ? "light" : "dark";
  nativeTheme.themeSource = theme;
  mainWin.setTitleBarOverlay(overlay());
  mainWin.setBackgroundColor(THEMES[theme].bg);
  sendChrome();
});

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
  const r = await dialog.showOpenDialog(uiWin, { title: "فولدر دیتای ره‌آورد", properties: ["openDirectory", "createDirectory"] });
  if (r.canceled || !r.filePaths[0]) return null;
  const dir = r.filePaths[0];
  const cfg = readJSON(path.join(dir, "app.json"));
  return { dir, hasData: hasData(dir), user: cfg && cfg.user, syncedAt: cfg && cfg.syncedAt };
});
// a folder that already holds data (e.g. copied from a hard disk): just use it
ipcMain.handle("use-folder", async (e, dir) => {
  if (!hasData(dir)) throw new Error("این فولدر دیتای ره‌آورد ندارد");
  const s = readJSON(settingsFile()) || {};
  writeJSON(settingsFile(), { ...s, dataDir: dir });
  if (mainWin) { await stopServer(); mainWin.destroy(); mainWin = null; }
  // the archive window opens first (else the app would quit), then this one gets out of the loading screen's way
  await openMain({ onShown: () => { if (uiWin) uiWin.close(); } });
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
      if (mainWin && site) { await startServer(); await site.webContents.loadURL(`http://127.0.0.1:${port}/`); }
    }
    return r;
  } finally { syncCtl = null; }
});
ipcMain.handle("cancel-sync", () => { if (syncCtl) syncCtl.abort(); return true; });
ipcMain.handle("open-app", async () => {
  if (mainWin) { if (uiWin) uiWin.close(); }
  else await openMain({ onShown: () => { if (uiWin) uiWin.close(); } });
  return true;
});
ipcMain.handle("close-ui", () => { if (uiWin) uiWin.close(); return true; });

/* ---------------- lifecycle ---------------- */
app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  nativeTheme.themeSource = "dark";
  if (hasData(dataDir())) {
    await openMain();
  } else {
    openUi("setup.html");
  }
});
app.on("before-quit", () => { quitting = true; if (syncCtl) syncCtl.abort(); if (server) server.kill(); });
app.on("window-all-closed", () => app.quit());

/* ---------- همگام‌سازی اپ ویندوز (آفلاین) ----------
   اپ ویندوز با یک حساب سایت «جفت» می‌شود و از آن به بعد با یک کلید دستگاه (نه رمز) همگام می‌کند.
   هر بار:
     ۱. GET /api/app/manifest  → نسخهٔ دیتابیس + فهرست همهٔ فایل‌هایی که آن حساب لازم دارد (مسیر، حجم، تاریخ)
     ۲. فایل‌های جدید/عوض‌شده را از همان آدرس‌های عمومی /uploads/... دانلود می‌کند
     ۳. GET /api/app/db        → نسخهٔ سبک دیتابیس
   نسخهٔ دیتابیس فقط شامل چیزهایی است که آن حساب در سایت می‌بیند (تمپلیت‌های پنهان و دسترسی‌های
   محدود رعایت می‌شود)؛ حساب‌های دیگر، دسترسی‌ها، لینک‌های اشتراک و جدول‌های داخلی حذف می‌شوند.

   همین فایل حالت آفلاین سرور را هم دارد (MADAR_OFFLINE=1، داخل اپ ویندوز): سرو کردن صفحه‌های سایت
   از WEB_DIST، و فهرست HLS فقط با کیفیت‌هایی که روی همان ویندوز دانلود شده‌اند. */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const VIDEO_RE = /\.(mp4|webm|mov|mkv|avi|m4v|ogv)$/i;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

function register(app, h) {
  const OFFLINE = process.env.MADAR_OFFLINE === "1";

  if (OFFLINE) registerOffline(app, h);
  else registerOnline(app, h);
}

/* ======================= online server: pairing + manifest ======================= */
function registerOnline(app, { db, getUP, getHlsDir, getStore, isRestricted, visibleTemplateIdSet, visibleProjectIdSet }) {
  db.exec(`CREATE TABLE IF NOT EXISTS app_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT,
    token_hash TEXT NOT NULL,
    created_at TEXT,
    last_sync TEXT,
    revoked INTEGER DEFAULT 0
  )`);
  const SNAP_DIR = path.join(path.dirname(db.name), "app-snapshots");
  fs.mkdirSync(SNAP_DIR, { recursive: true });

  const userOf = (u) => ({ id: u.id, username: u.username, role: u.role, owner: !!u.owner });
  function deviceAuth(req, res, next) {
    const tok = String(req.headers["x-app-token"] || "");
    const d = tok && db.prepare("SELECT * FROM app_devices WHERE token_hash=? AND revoked=0").get(sha(tok));
    const u = d && db.prepare("SELECT * FROM users WHERE id=?").get(d.user_id);
    if (!u) return res.status(401).json({ error: "این دستگاه به سایت وصل نیست یا دسترسی‌اش لغو شده" });
    req.device = d; req.appUser = userOf(u);
    next();
  }

  // pair: the site username + password, once → a device key the app keeps
  app.post("/api/app/pair", (req, res) => {
    const { username, password, device } = req.body || {};
    const u = db.prepare("SELECT * FROM users WHERE username=?").get(String(username || "").trim());
    if (!u || !db.verifyPassword(password, u.password_hash)) return res.status(401).json({ error: "نام کاربری یا رمز عبور اشتباه است" });
    const token = crypto.randomBytes(32).toString("hex");
    db.prepare("INSERT INTO app_devices (user_id,name,token_hash,created_at) VALUES (?,?,?,?)")
      .run(u.id, String(device || "ویندوز").slice(0, 80), sha(token), new Date().toISOString());
    res.json({ token, user: { id: u.id, username: u.username } });
  });

  /* the account's slice of the database, as its own small SQLite file */
  async function buildSnapshot(user, deviceId) {
    const tmp = path.join(SNAP_DIR, `.build-${deviceId}-${process.pid}.db`);
    fs.rmSync(tmp, { force: true });
    await db.backup(tmp);
    const s = new Database(tmp);
    try {
      s.pragma("foreign_keys = ON");
      const restricted = isRestricted(user);
      const tplOk = restricted ? visibleTemplateIdSet(user) : null;
      const projOk = restricted ? visibleProjectIdSet(user) : null;
      s.transaction(() => {
        if (restricted) {
          const drop = s.prepare("DELETE FROM projects WHERE id=?");
          s.prepare("SELECT id FROM projects").all().forEach((p) => { if (!projOk.has(p.id)) drop.run(p.id); });
          const dropT = s.prepare("DELETE FROM templates WHERE id=?");
          s.prepare("SELECT id FROM templates").all().forEach((t) => { if (!tplOk.has(t.id)) dropT.run(t.id); });
          s.prepare("UPDATE projects SET template_id=NULL WHERE template_id IS NOT NULL AND template_id NOT IN (SELECT id FROM templates)").run();
        }
        // on the Windows copy everything there is visible to its one (viewer) account
        s.prepare("UPDATE templates SET hidden=0").run();
        s.prepare("UPDATE works SET share_token=NULL").run();
        s.prepare("DELETE FROM user_permissions").run();
        s.prepare("DELETE FROM settings WHERE key LIKE 'landing_%'").run();   // انتخاب‌های صفحهٔ عمومی به کار اپ نمی‌آید
        s.prepare("DELETE FROM users WHERE id<>?").run(user.id);
        // the same password keeps working on the copy; the copy is view-only
        s.prepare("UPDATE users SET role='viewer', owner=0 WHERE id=?").run(user.id);
        // «فقط تمپلیت‌های خودش» فقط برای سایت است؛ روی نسخهٔ ویندوز همان دیتابیسِ فیلترشده همه‌چیزِ آن حساب است
        try { s.prepare("UPDATE users SET own_only=0").run(); } catch {}
        for (const t of ["hls_jobs", "template_sync_links", "app_devices", "s3_objects", "s3_queue"]) {
          if (s.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t)) s.prepare(`DELETE FROM ${t}`).run();
        }
      })();
      s.exec("VACUUM");
    } finally { s.close(); }
    const version = sha(fs.readFileSync(tmp)).slice(0, 20);
    const final = path.join(SNAP_DIR, `device-${deviceId}.db`);
    fs.renameSync(tmp, final);
    return { file: final, version, size: fs.statSync(final).size };
  }

  /* every file the copy needs: originals, or for converted videos the HLS rungs (q=hi → only the best) */
  function fileList(snapFile, quality) {
    const HLS = getHlsDir(), store = getStore();
    const s = new Database(snapFile, { readonly: true });
    const urls = new Set();
    try {
      for (const [t, c] of [["works", "url"], ["work_media", "url"], ["projects", "teaser_url"], ["projects", "logo_url"], ["platforms", "logo_url"]]) {
        s.prepare(`SELECT ${c} AS u FROM ${t} WHERE ${c} LIKE '/uploads/%'`).all().forEach((r) => urls.add(r.u));
      }
    } finally { s.close(); }
    const out = [];
    // فایلِ منتقل‌شده به S3 هم در فهرست می‌ماند (وگرنه اپ آن را «اضافه» می‌بیند و پاک می‌کند)
    const add = (rel) => {
      const st = store.statOf(rel.slice("uploads/".length));
      if (st) out.push({ p: rel, s: st.size, m: Math.floor(st.mtimeMs) });
    };
    for (const u of urls) {
      const name = u.slice("/uploads/".length);
      if (!FILE_RE.test(name)) continue;
      const hlsDir = path.join(HLS, name);
      const converted = VIDEO_RE.test(name) && !!store.statOf(`_hls/${name}/master.m3u8`);
      if (converted) {
        add(`uploads/_hls/${name}/master.m3u8`);
        // تکه‌ها: آنچه روی دیسک مانده به‌علاوهٔ آنچه روی S3 است — «rung/file»
        const parts = new Set(store.list(`_hls/${name}/`).map((r) => r.slice(`_hls/${name}/`.length)).filter((r) => r.includes("/")));
        try {
          for (const r of fs.readdirSync(hlsDir).filter((d) => /^\d+$/.test(d))) for (const f of fs.readdirSync(path.join(hlsDir, r))) parts.add(`${r}/${f}`);
        } catch { /* همه روی S3 */ }
        const rungs = [...new Set([...parts].map((p) => p.split("/")[0]))].filter((d) => /^\d+$/.test(d)).sort((a, b) => a - b);
        const wanted = new Set(quality === "all" ? rungs : rungs.slice(0, 1));   // rung 0 = the best quality
        for (const p of [...parts].sort()) if (wanted.has(p.split("/")[0])) add(`uploads/_hls/${name}/${p}`);
        if (quality === "orig") add(`uploads/${name}`);
      } else {
        add(`uploads/${name}`);
      }
      for (const w of [480, 1280]) add(`uploads/_thumbs/${name}.w${w}.jpg`);
    }
    return out;
  }

  app.get("/api/app/manifest", deviceAuth, async (req, res) => {
    try {
      const quality = ["all", "orig"].includes(req.query.q) ? req.query.q : "hi";
      const snap = await buildSnapshot(req.appUser, req.device.id);
      const files = fileList(snap.file, quality);
      db.prepare("UPDATE app_devices SET last_sync=? WHERE id=?").run(new Date().toISOString(), req.device.id);
      res.json({
        version: snap.version, generatedAt: new Date().toISOString(), quality,
        user: { id: req.appUser.id, username: req.appUser.username },
        db: { size: snap.size }, files, totalBytes: files.reduce((a, f) => a + f.s, 0),
      });
    } catch (e) {
      console.error("[app] manifest", e);
      res.status(500).json({ error: "ساخت فهرست همگام‌سازی انجام نشد" });
    }
  });

  app.get("/api/app/db", deviceAuth, (req, res) => {
    const f = path.join(SNAP_DIR, `device-${req.device.id}.db`);
    if (!fs.existsSync(f)) return res.status(404).json({ error: "اول فهرست را بگیرید" });
    res.sendFile(f, { headers: { "Cache-Control": "no-store" } });
  });
}

/* ======================= offline (inside the Windows app) ======================= */
function registerOffline(app, { getUP }) {
  // HLS master playlist: only the qualities that were actually downloaded to this computer
  app.get("/uploads/_hls/:file/master.m3u8", (req, res, next) => {
    const file = req.params.file;
    if (!FILE_RE.test(file)) return next();
    const dir = path.join(getUP(), "_hls", file);
    let text;
    try { text = fs.readFileSync(path.join(dir, "master.m3u8"), "utf8"); } catch { return next(); }
    const lines = text.split(/\r?\n/), out = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith("#EXT-X-STREAM-INF")) {
        const uri = (lines[i + 1] || "").trim();
        if (uri && fs.existsSync(path.join(dir, uri))) out.push(lines[i], uri);
        i++;
      } else out.push(lines[i]);
    }
    res.type("application/vnd.apple.mpegurl").set("Cache-Control", "no-store").send(out.join("\n"));
  });

  // the site itself (the app's window loads it from this local server)
  const dist = process.env.WEB_DIST;
  if (dist && fs.existsSync(path.join(dist, "index.html"))) {
    app.use(require("express").static(dist, { index: false }));
    app.get(/^\/(?!api\/|uploads\/).*/, (req, res) => res.sendFile(path.join(dist, "index.html")));
  }
}

module.exports = { register };

const express = require("express");
const cors = require("cors");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { makeMatcher } = require("./textsearch");
const crypto = require("crypto");

require("./env");   // server/.env

const db = require("./db");
const { sign, requireAuth, requireAdmin, requireOwner, requireEditor } = require("./auth");

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

/* ---------- auth ---------- */
app.post("/api/login", (req, res) => {
  const { username, password } = req.body || {};
  const u = db.prepare("SELECT * FROM users WHERE username=?").get(String(username || "").trim());
  if (!u || !db.verifyPassword(password, u.password_hash)) {
    return res.status(401).json({ error: "نام کاربری یا رمز عبور اشتباه است" });
  }
  const token = sign({ id: u.id, username: u.username, role: u.role, owner: !!u.owner });
  res.json({ token, username: u.username, role: u.role, owner: !!u.owner });
});

/* ---------- public, no-login work page (share link) ---------- */
// looked up by an unguessable random token, never by the work's real id, so this
// stays open even though everything else under /api requires login below.
//
// No downloads from the share page: the response never contains the real
// /uploads/... file addresses. Uploaded files are streamed through
// /api/public/media/:token/:mediaId instead, which only answers the page's own
// <video>/<img>/<audio> elements (see publicMediaAllowed) and stops working as
// soon as the share link is revoked.
const PUBLIC_EXT_KIND = {
  video: ["mp4", "webm", "mov", "mkv", "avi", "m4v", "ogv"],
  audio: ["mp3", "wav", "ogg", "oga", "m4a", "aac", "flac", "opus"],
  image: ["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif"],
};
function publicKindOf(url, fallback) {
  if (fallback === "link") return "link";
  const ext = String(url || "").toLowerCase().split(/[?#]/)[0].split(".").pop();
  for (const k of Object.keys(PUBLIC_EXT_KIND)) if (PUBLIC_EXT_KIND[k].includes(ext)) return k;
  return fallback || "image";
}
const isUploadUrl = (u) => /^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(u || ""));

app.get("/api/public/works/:token", (req, res) => {
  const w = db.prepare("SELECT * FROM works WHERE share_token=?").get(req.params.token);
  if (!w) return res.status(404).json({ error: "لینک نامعتبر است یا حذف شده" });
  const full = hydrateWork(w);
  const base = "/api/public/media/" + encodeURIComponent(req.params.token) + "/";
  const hlsBase = "/api/public/hls/" + encodeURIComponent(req.params.token) + "/";
  const toPublic = (url, kind, id) => {
    const k = publicKindOf(url, kind);
    if (isUploadUrl(url)) {
      const o = { kind: k, url: base + id };
      if (k === "video" && hls.urlFor(url)) o.hls = hlsBase + id + "/master.m3u8";   // نسخهٔ تکه‌تکه (چند کیفیت)
      return o;
    }
    if (k === "link" || /^https?:\/\//i.test(String(url || ""))) return { kind: k === "link" ? "link" : k, url };
    return null;   // anything else (unknown local path) is simply not shown
  };
  let media = full.media.map((m) => toPublic(m.url, m.kind, m.id)).filter(Boolean);
  if (!media.length && full.url) {
    const one = toPublic(full.url, full.type, "main");
    if (one) media = [one];
  }
  // only what the share page shows — no internal ids, tokens or file paths
  res.set("Cache-Control", "no-store");
  res.json({
    id: full.id, title: full.title, type: full.type, descr: full.descr,
    axis: full.axis, campaign: full.campaign, event_date: full.event_date,
    keywords: full.keywords,
    platformViews: full.statsHiddenBy ? [] : full.platformViews.map((pv) => ({
      platform_id: pv.platform_id, label: pv.label, logo_url: pv.logo_url,
      views: pv.views, likes: pv.likes, comments: pv.comments,
    })),
    media,
  });
});

// Browsers mark how a request will be used (Sec-Fetch-Dest). The page's own media
// elements send video/audio/image; typing the address, "open in new tab" and
// "save as" send document/empty, so they are refused. A few players (older iOS
// Safari's media stack) send no Sec-Fetch headers at all; those are accepted only
// when they come from this share page itself (Referer carries the token).
function publicMediaAllowed(req) {
  const dest = req.get("sec-fetch-dest");
  if (dest) {
    const site = String(req.get("sec-fetch-site") || "");
    return ["video", "audio", "image"].includes(dest) && site === "same-origin";
  }
  const ref = String(req.get("referer") || "");
  const host = String(req.get("host") || "");
  let u;
  try { u = new URL(ref); } catch { return false; }
  return !!host && u.host === host && u.searchParams.get("token") === req.params.token;
}

app.get("/api/public/media/:token/:mediaId", (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!publicMediaAllowed(req)) return res.status(403).json({ error: "دسترسی مجاز نیست" });
  const w = db.prepare("SELECT id, url FROM works WHERE share_token=?").get(req.params.token);
  if (!w) return res.status(404).json({ error: "not found" });
  let url = null;
  if (req.params.mediaId === "main") {
    const has = db.prepare("SELECT COUNT(*) c FROM work_media WHERE work_id=?").get(w.id).c;
    if (!has) url = w.url;
  } else {
    const m = db.prepare("SELECT url FROM work_media WHERE id=? AND work_id=?").get(req.params.mediaId, w.id);
    url = m && m.url;
  }
  if (!isUploadUrl(url)) return res.status(404).json({ error: "not found" });
  const file = path.join(UP, url.slice("/uploads/".length));
  if (!file.startsWith(UP + path.sep)) return res.status(404).json({ error: "not found" });
  if (!fs.existsSync(file)) {   // منتقل‌شده به S3
    if (store.serve(url.slice("/uploads/".length), req, res, { cacheControl: "private, no-store", validators: false })) return;
    return res.status(404).json({ error: "not found" });
  }
  res.set("Content-Disposition", "inline");
  res.set("X-Content-Type-Options", "nosniff");
  res.sendFile(file, { headers: { "Cache-Control": "private, no-store" }, lastModified: false, etag: false });
});

// HLS (پخش تکه‌تکه) برای صفحهٔ اشتراک: hls.js فهرست‌ها و تکه‌ها را با fetch می‌خواند (Sec-Fetch-Dest: empty)،
// پس اینجا فقط درخواست‌های هم‌مبدأ که Referer آن‌ها خودِ صفحهٔ همین لینک اشتراک است پذیرفته می‌شوند.
// باز کردن آدرس در تب جدید (document) یا از جای دیگر رد می‌شود. آدرس واقعی /uploads هم هیچ‌جا داده نمی‌شود.
function publicHlsAllowed(req) {
  const dest = req.get("sec-fetch-dest");
  const site = req.get("sec-fetch-site");
  if (dest && !["empty", "video"].includes(dest)) return false;
  if (site && site !== "same-origin") return false;
  let u;
  try { u = new URL(String(req.get("referer") || "")); } catch { return false; }
  if (u.searchParams.get("token") !== req.params.token) return false;
  if (site) return true;   // the browser itself vouches the request comes from this site's share page
  // browsers without Sec-Fetch headers (older Safari): the referring page must be on this host
  const host = String(req.get("x-forwarded-host") || req.get("host") || "");
  return !!host && u.host === host;
}
const HLS_PART_RE = /^(master\.m3u8|\d{1,2}\/(index\.m3u8|s\d{4,6}\.ts))$/;
app.get("/api/public/hls/:token/:mediaId/*", (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const part = String(req.params[0] || "");
  if (!HLS_PART_RE.test(part)) return res.status(404).json({ error: "not found" });
  if (!publicHlsAllowed(req)) return res.status(403).json({ error: "دسترسی مجاز نیست" });
  const w = db.prepare("SELECT id, url FROM works WHERE share_token=?").get(req.params.token);
  if (!w) return res.status(404).json({ error: "not found" });
  let url = null;
  if (req.params.mediaId === "main") {
    const has = db.prepare("SELECT COUNT(*) c FROM work_media WHERE work_id=?").get(w.id).c;
    if (!has) url = w.url;
  } else {
    const m = db.prepare("SELECT url FROM work_media WHERE id=? AND work_id=?").get(req.params.mediaId, w.id);
    url = m && m.url;
  }
  const file = hls.urlFor(url) ? hls.fileOf(url) : null;
  if (!file) return res.status(404).json({ error: "not found" });
  const abs = path.join(hls.DIR, file, part);
  if (!abs.startsWith(path.join(hls.DIR, file) + path.sep)) return res.status(404).json({ error: "not found" });
  if (!fs.existsSync(abs)) {
    if (store.serve(`_hls/${file}/${part}`, req, res, { cacheControl: "private, no-store", validators: false })) return;
    return res.status(404).json({ error: "not found" });
  }
  res.set("X-Content-Type-Options", "nosniff");
  res.type(part.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp2t");
  res.sendFile(abs, { headers: { "Cache-Control": "private, no-store" }, lastModified: false, etag: false });
});

// اپ ویندوز: جفت شدن با حساب سایت، فهرست و دیتابیس همگام‌سازی (با کلید دستگاه، نه ورود) — و در خود اپ،
// حالت آفلاین (MADAR_OFFLINE=1). جزئیات در appsync.js
require("./appsync").register(app, {
  db, getUP: () => UP, getHlsDir: () => hls.DIR, getStore: () => store, isRestricted, visibleTemplateIdSet, visibleProjectIdSet,
});

// صفحهٔ نخست پیش از ورود (فقط ویدئوهای انتخاب‌شده) — جزئیات در landing.js
const landing = require("./landing").create(db);
landing.publicRoute(app);

// همه چیز زیر /api از این به بعد نیاز به ورود دارد؛ لاگین از قبل تعریف شده و مستثناست.
app.use("/api", requireAuth);

app.get("/api/me", (req, res) => res.json(req.user));

app.put("/api/account/password", (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  const u = db.prepare("SELECT * FROM users WHERE id=?").get(req.user.id);
  if (!u || !db.verifyPassword(currentPassword, u.password_hash)) {
    return res.status(401).json({ error: "رمز فعلی اشتباه است" });
  }
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: "رمز جدید باید حداقل ۶ کاراکتر باشد" });
  }
  db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(db.hashPassword(newPassword), u.id);
  res.json({ ok: true });
});

/* ---------- user management (admin only) ---------- */
app.get("/api/users", requireOwner, (req, res) => {
  const users = db.prepare("SELECT id,username,role,owner,own_only,created_at FROM users ORDER BY id").all();
  const perms = db.prepare(
    `SELECT up.id, up.user_id, up.template_id, up.project_id,
            t.label AS template_label, pr.title AS project_title
     FROM user_permissions up
     LEFT JOIN templates t ON t.id=up.template_id
     LEFT JOIN projects pr ON pr.id=up.project_id`
  ).all();
  res.json(users.map((u) => ({ ...u, permissions: perms.filter((x) => x.user_id === u.id) })));
});
app.post("/api/users", requireOwner, (req, res) => {
  const { username, password, role, owner } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: "نام کاربری و رمز لازم است" });
  if (String(password).length < 6) return res.status(400).json({ error: "رمز باید حداقل ۶ کاراکتر باشد" });
  if (db.prepare("SELECT id FROM users WHERE username=?").get(username)) {
    return res.status(400).json({ error: "این نام کاربری قبلاً استفاده شده" });
  }
  const finalRole = role === "admin" ? "admin" : role === "editor" ? "editor" : "viewer";
  // only an existing owner can mint another one, and only for an admin-role account
  const grantOwner = finalRole === "admin" && !!owner && isOwnerReq(req);
  const r = db.prepare("INSERT INTO users (username,password_hash,role,created_at,owner) VALUES (?,?,?,?,?)")
    .run(username, db.hashPassword(password), finalRole, new Date().toISOString(), grantOwner ? 1 : 0);
  res.json({ id: r.lastInsertRowid, username, role: finalRole, owner: grantOwner });
});
app.put("/api/users/:id", requireOwner, (req, res) => {
  const u = db.prepare("SELECT * FROM users WHERE id=?").get(req.params.id);
  if (!u) return res.status(404).json({ error: "not found" });
  const { password, role, owner, own_only } = req.body || {};
  if (typeof own_only === "boolean") {
    if (u.owner) return res.status(400).json({ error: "مالک آرشیو همه‌چیز را می‌بیند" });
    db.prepare("UPDATE users SET own_only=? WHERE id=?").run(own_only ? 1 : 0, u.id);
  }
  if (password) {
    if (String(password).length < 6) return res.status(400).json({ error: "رمز باید حداقل ۶ کاراکتر باشد" });
    db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(db.hashPassword(password), u.id);
  }
  if (role === "admin" || role === "viewer" || role === "editor") {
    db.prepare("UPDATE users SET role=? WHERE id=?").run(role, u.id);
  }
  // owner status can only be granted or revoked by an existing owner, and at least
  // one owner must always remain so locked archives never end up unmanageable.
  if (typeof owner === "boolean" && isOwnerReq(req)) {
    if (!owner && u.owner) {
      const ownerCount = db.prepare("SELECT COUNT(*) c FROM users WHERE owner=1").get().c;
      if (ownerCount <= 1) return res.status(400).json({ error: "باید حداقل یک مالک آرشیو باقی بماند" });
    }
    db.prepare("UPDATE users SET owner=? WHERE id=?").run(owner ? 1 : 0, u.id);
  }
  res.json({ ok: true });
});
app.delete("/api/users/:id", requireOwner, (req, res) => {
  if (Number(req.params.id) === req.user.id) {
    return res.status(400).json({ error: "نمی‌توانی حساب خودت را حذف کنی" });
  }
  const target = db.prepare("SELECT role FROM users WHERE id=?").get(req.params.id);
  const adminCount = db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin'").get().c;
  if (target?.role === "admin" && adminCount <= 1) {
    return res.status(400).json({ error: "باید حداقل یک حساب مدیریت باقی بماند" });
  }
  db.prepare("DELETE FROM users WHERE id=?").run(req.params.id);
  res.json({ ok: true });
});

/* per-user access grants: a whole template, or a single activity */
app.get("/api/users/:id/permissions", requireOwner, (req, res) => {
  const rows = db.prepare(
    `SELECT up.id, up.template_id, up.project_id,
            t.label AS template_label,
            pr.title AS project_title, pr.template_id AS project_template_id
     FROM user_permissions up
     LEFT JOIN templates t ON t.id=up.template_id
     LEFT JOIN projects pr ON pr.id=up.project_id
     WHERE up.user_id=? ORDER BY up.id`
  ).all(req.params.id);
  res.json(rows);
});
app.post("/api/users/:id/permissions", requireOwner, (req, res) => {
  const { template_id, project_id } = req.body || {};
  if (!template_id && !project_id) return res.status(400).json({ error: "تمپلیت یا فعالیت را انتخاب کن" });
  const r = db.prepare("INSERT INTO user_permissions (user_id,template_id,project_id,created_at) VALUES (?,?,?,?)")
    .run(req.params.id, project_id ? null : (template_id || null), project_id || null, new Date().toISOString());
  res.json({ id: r.lastInsertRowid });
});
app.delete("/api/users/:id/permissions/:permId", requireOwner, (req, res) => {
  db.prepare("DELETE FROM user_permissions WHERE id=? AND user_id=?").run(req.params.permId, req.params.id);
  res.json({ ok: true });
});

const UP = process.env.UPLOADS_DIR || path.join(__dirname, "..", "uploads");   // اپ ویندوز: فولدر دیتای خودش
if (!fs.existsSync(UP)) fs.mkdirSync(UP, { recursive: true });
// ذخیرهٔ فایل‌ها روی S3 (اگر در .env تنظیم شده باشد) — جزئیات در offload.js
const store = require("./offload").create(UP, db);
const thumbs = require("./thumbs").create(UP, store);   // بندانگشتی سبک (ffmpeg)؛ اگر ffmpeg نبود بی‌صدا غیرفعال است
// پخش تکه‌تکه با چند کیفیت (HLS): صف تبدیل در پس‌زمینه با اولویت پایین — جزئیات در hls.js
const hls = require("./hls").create(UP, db, store);
// ویدئوهای فعلی که هنوز تبدیل نشده‌اند یک دقیقه بعد از بالا آمدن سرور وارد صف می‌شوند (تیزرها اول)
if (process.env.HLS_AUTO_BACKFILL !== "0") {
  setTimeout(() => { try { const n = hls.backfill(); if (n) console.log(`[hls] ${n} ویدئو در صف تبدیل`); } catch (e) { console.error("[hls]", e); } }, 60e3);
}
// نسخهٔ سبک تیزرها برای پیش‌نمایش صفحهٔ تمپلیت (صفحهٔ خودِ فعالیت فایل اصلی را پخش می‌کند) — جزئیات در teaserpreview.js
const teaserPreview = require("./teaserpreview").create(UP, db, store);
if (process.env.TEASER_PREVIEW !== "0" && process.env.MADAR_OFFLINE !== "1") {
  setTimeout(() => { try { const n = teaserPreview.backfill(); if (n) console.log(`[teaser-preview] ${n} تیزر در صف`); } catch (e) { console.error("[teaser-preview]", e); } }, 15e3);
}
// S3_READ_FIRST=video|all: این فایل‌ها حتی اگر روی دیسک هم باشند از S3 خوانده می‌شوند (آزمایش سرعت؛ بدون پاک کردن چیزی)
app.use("/uploads", (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  let rel;
  try { rel = decodeURIComponent(req.path.slice(1)); } catch { return next(); }
  if (store.readsFirst(rel) && store.serve(rel, req, res)) return;
  next();
});
app.use("/uploads", express.static(UP, {
  setHeaders: (res) => {
    res.setHeader("X-Storage", "disk");
    // hint browsers/download-managers to play inline rather than download
    res.setHeader("Content-Disposition", "inline");
    // اپ ویندوز (آفلاین): نام فایل‌ها یکتاست؛ بدون پرسیدن دوبارهٔ هر فایل (ETag) از کش مرورگر خوانده شود
    if (process.env.MADAR_OFFLINE === "1") res.setHeader("Cache-Control", "public, max-age=86400");
  },
}));

// فایلی که روی دیسک نیست ولی به S3 منتقل شده، با همان آدرس از S3 خوانده می‌شود
app.use("/uploads", (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  let rel;
  try { rel = decodeURIComponent(req.path.slice(1)); } catch { return next(); }
  if (!store.serve(rel, req, res)) next();
});

/* ---------- file upload ---------- */
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UP),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, Date.now() + "-" + Math.round(Math.random() * 1e6) + ext);
  },
});
const upload = multer({ storage, limits: { fileSize: 350 * 1024 * 1024 } });
app.post("/api/upload", requireAdmin, upload.single("file"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "no file" });
  const url = "/uploads/" + req.file.filename;
  res.json({ url });
  thumbs.warm(url);   // بعد از پاسخ و در پس‌زمینه؛ آپلود را کند نمی‌کند
  hls.enqueue(url, { front: true });   // ویدئوی تازه: اول صف تبدیل HLS
  store.enqueue(req.file.filename);   // فایل تازه → S3 (نسخه‌های ساخته‌شده خودشان در thumbs/hls/teaserpreview)
});

/* وضعیت S3 (برای مدیر): چند فایل منتقل شده، صف و خطاها */
app.get("/api/s3/status", requireOwner, (req, res) => res.json(store.status()));

/* وضعیت تبدیل HLS (برای مدیر): چند ویدئو آماده است، صف، کار جاری، خطاها و فضای دیسک */
app.get("/api/hls/status", requireAdmin, (req, res) => res.json(hls.status()));
/* همهٔ ویدئوهای تبدیل‌نشده را به صف اضافه کن (بعد از بالا آمدن سرور خودکار هم انجام می‌شود) */
app.post("/api/hls/backfill", requireAdmin, (req, res) => res.json({ queued: hls.backfill(), status: hls.status() }));
/* بازهٔ ساعت مجاز برای تبدیل ویدئوهای قدیمی (به وقت پاریس) */
app.put("/api/hls/window", requireAdmin, (req, res) => {
  try { hls.setWindow(String(req.body?.start || ""), String(req.body?.end || "")); res.json(hls.status()); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

landing.ownerRoutes(app, { requireOwner, thumbs });

/* بندانگشتی سبک یک آپلود (۴۸۰ یا ۱۲۸۰ پیکسل). فقط با ورود؛ ساخت در صف و با اولویت پایین.
   کلاینت اول آدرس ثابت /uploads/_thumbs/... را امتحان می‌کند و فقط اگر نبود، اینجا می‌خواهد. */
app.get("/api/thumb", async (req, res) => {
  const r = await thumbs.ensure(String(req.query.u || ""), Number(req.query.w) || 480);
  if (r.error) return res.status(r.status || 404).json({ error: r.error });
  res.json({ url: r.url, w: r.w });
});

/* ---------- per-user access scoping (template/activity level) ---------- */
// A viewer with zero permission rows is unrestricted (keeps existing shared
// "user" account working exactly as before). A viewer with any rows can only
// see what those rows grant — either a whole template, or a single activity.
// An admin who ISN'T the archive owner is now scoped the same way, except they
// additionally auto-see anything locked plus anything they made themselves —
// see autoVisible*() below — without needing any explicit grant.
// «پنهان» (فقط مالک آرشیو روشن/خاموش می‌کند): تمپلیتی که جز مالک‌ها هیچ‌کس نمی‌بیند — نه ادمین‌های دیگر،
// نه کاربرانی که «همه‌چیز» را می‌بینند. فقط دسترسیِ صریحی که مالک در «مدیریت کاربران» داده باشد مستثناست.
const hiddenTemplateIds = () => new Set(db.prepare("SELECT id FROM templates WHERE hidden=1").all().map((r) => r.id));
const isOwnerUser = (user) => !!(user && user.role === "admin" && user.owner);
// «دسترسی کامل» به معنای قبلی: مالک، یا کاربر نمایش/ویرایشگری که هیچ ردیف دسترسی ندارد
// حساب «فقط تمپلیت‌های خودش»: تمپلیت‌های قفل‌شدهٔ مشترک را خودکار نمی‌بیند و هیچ‌وقت «دسترسی کامل» حساب نمی‌شود
function isOwnOnly(user) {
  if (process.env.MADAR_OFFLINE === "1") return false;   // نسخهٔ ویندوز: دیتابیس از قبل فیلتر شده است
  if (!user || !user.id || user.owner) return false;
  const r = db.prepare("SELECT own_only, owner FROM users WHERE id=?").get(user.id);
  return !!(r && r.own_only && !r.owner);
}
function hasFullAccess(user) {
  if (!user) return false;
  if (isOwnOnly(user)) return false;
  if (user.role === "admin") return !!user.owner;
  return db.prepare("SELECT COUNT(*) c FROM user_permissions WHERE user_id=?").get(user.id).c === 0;
}
function isRestricted(user) {
  if (!user) return true;
  if (isOwnerUser(user)) return false;
  // someone who sees everything is restricted only while there is something hidden from them
  if (hasFullAccess(user)) return hiddenTemplateIds().size > 0;
  return true;
}
function permittedProjectIds(userId) {
  const rows = db.prepare("SELECT template_id, project_id FROM user_permissions WHERE user_id=?").all(userId);
  const ids = new Set(rows.filter((r) => r.project_id).map((r) => r.project_id));
  const tplIds = rows.filter((r) => r.template_id && !r.project_id).map((r) => r.template_id);
  if (tplIds.length) {
    const ph = tplIds.map(() => "?").join(",");
    db.prepare(`SELECT id FROM projects WHERE template_id IN (${ph})`).all(...tplIds)
      .forEach((p) => ids.add(p.id));
  }
  return ids;
}
function permittedTemplateIds(userId) {
  const rows = db.prepare("SELECT template_id, project_id FROM user_permissions WHERE user_id=?").all(userId);
  const ids = new Set(rows.filter((r) => r.template_id && !r.project_id).map((r) => r.template_id));
  const projIds = rows.filter((r) => r.project_id).map((r) => r.project_id);
  if (projIds.length) {
    const ph = projIds.map(() => "?").join(",");
    db.prepare(`SELECT DISTINCT template_id FROM projects WHERE id IN (${ph}) AND template_id IS NOT NULL`)
      .all(...projIds).forEach((r) => ids.add(r.template_id));
  }
  return ids;
}
// visible "for free", with no explicit grant needed: anything locked (read-only for
// everyone — the whole point of a shared archive), plus — for admin-role accounts
// only — whatever template/activity they made themselves. This is what keeps one
// admin's own templates from leaking into another admin's view: each one auto-sees
// just the shared locked archive(s) plus their own, nothing else.
function autoVisibleTemplateIds(user) {
  const ids = new Set(isOwnOnly(user) ? [] : db.prepare("SELECT id FROM templates WHERE locked=1 AND COALESCE(hidden,0)=0").all().map((r) => r.id));
  if (user && user.role === "admin") {
    db.prepare("SELECT id FROM templates WHERE created_by=?").all(user.id).forEach((r) => ids.add(r.id));
  }
  return ids;
}
function autoVisibleProjectIds(user) {
  const ids = new Set(
    isOwnOnly(user) ? [] : db.prepare(`SELECT p.id AS id FROM projects p JOIN templates t ON t.id=p.template_id WHERE t.locked=1 AND COALESCE(t.hidden,0)=0`)
      .all().map((r) => r.id)
  );
  if (user && user.role === "admin") {
    db.prepare(`SELECT p.id AS id FROM projects p JOIN templates t ON t.id=p.template_id WHERE t.created_by=?`)
      .all(user.id).forEach((r) => ids.add(r.id));
    db.prepare(`SELECT id FROM projects WHERE created_by=?`).all(user.id).forEach((r) => ids.add(r.id));
  }
  return ids;
}
function visibleTemplateIdSet(user) {
  const hidden = hiddenTemplateIds();
  const permitted = permittedTemplateIds(user.id);
  // everything that isn't hidden (for someone with full access) or the usual auto set — hidden ones
  // drop out of both; an explicit grant brings a hidden template back
  const base = hasFullAccess(user)
    ? db.prepare("SELECT id FROM templates").all().map((r) => r.id)
    : [...autoVisibleTemplateIds(user)];
  return new Set([...base.filter((id) => !hidden.has(id)), ...permitted]);
}
function visibleProjectIdSet(user) {
  const hidden = hiddenTemplateIds();
  const inHidden = (pid) => {
    const r = db.prepare("SELECT template_id FROM projects WHERE id=?").get(pid);
    return !!(r && r.template_id && hidden.has(r.template_id));
  };
  const base = hasFullAccess(user)
    ? db.prepare("SELECT id, template_id FROM projects").all().filter((p) => !(p.template_id && hidden.has(p.template_id))).map((p) => p.id)
    : [...autoVisibleProjectIds(user)].filter((pid) => !hidden.size || !inHidden(pid));
  return new Set([...base, ...permittedProjectIds(user.id)]);
}
function canSeeTemplate(req, templateId) {
  if (!isRestricted(req.user)) return true;
  return visibleTemplateIdSet(req.user).has(Number(templateId));
}
function canSeeProject(req, projectId) {
  if (!isRestricted(req.user)) return true;
  return visibleProjectIdSet(req.user).has(Number(projectId));
}


/* ---------- archive lock ---------- */
// a locked template can only be modified/deleted by the archive owner. everyone
// else (including other "admin" accounts) can still see it and copy works OUT of
// it, but can't touch anything inside it. lock is intentionally a template-wide
// switch, not per-activity — it's meant to protect a whole archive at once.
function isTemplateLockedForProject(projectId) {
  const row = db.prepare(
    `SELECT t.locked AS locked FROM projects p JOIN templates t ON t.id = p.template_id WHERE p.id = ?`
  ).get(projectId);
  return !!(row && row.locked);
}
function isOwnerReq(req) {
  return !!(req.user && req.user.role === "admin" && req.user.owner);
}
// returns true and lets the caller continue; on failure, sends the 403 itself and
// returns false so the route can just `if (!requireProjectUnlocked(...)) return;`
function requireProjectUnlocked(req, res, projectId) {
  if (isOwnerReq(req)) return true;
  if (isTemplateLockedForProject(projectId)) {
    res.status(403).json({ error: "این تمپلیت توسط مالک آرشیو قفل شده — فقط می‌توانی اثر را کپی کنی، نه ویرایش یا حذف." });
    return false;
  }
  return true;
}

/* ---------- helpers ---------- */
const totalViews = (workId) =>
  db.prepare("SELECT COALESCE(SUM(views),0) t FROM work_platform_views WHERE work_id=?")
    .get(workId).t;
const totalLikes = (workId) =>
  db.prepare("SELECT COALESCE(SUM(likes),0) t FROM work_platform_views WHERE work_id=?")
    .get(workId).t;
const totalComments = (workId) =>
  db.prepare("SELECT COALESCE(SUM(comments),0) t FROM work_platform_views WHERE work_id=?")
    .get(workId).t;

const keywordsOf = (workId) =>
  db.prepare("SELECT text FROM work_keywords WHERE work_id=?").all(workId).map((r) => r.text);

const platformViewsOf = (workId) =>
  db.prepare(
    `SELECT pv.platform_id, p.label, p.logo_url, pv.views, pv.likes, pv.comments
     FROM work_platform_views pv JOIN platforms p ON p.id=pv.platform_id
     WHERE pv.work_id=?`
  ).all(workId);

const tvBroadcastsOf = (workId) =>
  db.prepare(
    `SELECT tb.id, tb.platform_id, p.label, p.logo_url, tb.date, tb.time
     FROM tv_broadcasts tb JOIN platforms p ON p.id=tb.platform_id
     WHERE tb.work_id=? ORDER BY tb.date, tb.time`
  ).all(workId);

const mediaOf = (workId) =>
  db.prepare("SELECT id, url, kind, sort_order FROM work_media WHERE work_id=? ORDER BY sort_order, id")
    .all(workId);

/* where a work's stats are hidden from (in priority order): its template, its activity,
   or the work itself. null = visible. Admins in management mode still see them (client side). */
const statsFlagsStmt = db.prepare(
  `SELECT p.hide_stats AS p_hide, t.hide_stats AS t_hide
   FROM projects p LEFT JOIN templates t ON t.id = p.template_id WHERE p.id = ?`);
function statsHiddenBy(projectId, workHide) {
  const f = projectId != null ? statsFlagsStmt.get(projectId) : null;
  if (f && f.t_hide) return "template";
  if (f && f.p_hide) return "project";
  if (workHide) return "work";
  return null;
}

function hydrateWork(w) {
  if (!w) return w;
  const copiedFrom = w.copied_from_work_id
    ? db.prepare("SELECT id, title FROM works WHERE id=?").get(w.copied_from_work_id)
    : null;
  // file_name (نام فایل اکسل) هیچ‌جا نمایش داده نمی‌شود؛ فقط یک نشانهٔ «هنوز فایل ندارد» برای مدیر
  const { file_name: expectedFiles, ...pub } = w;
  let needsFile = false;
  if (expectedFiles && String(expectedFiles).trim()) {
    const want = String(expectedFiles).split(/[|\n\r]+/).filter((x) => x.trim()).length;
    const have = db.prepare("SELECT COUNT(*) c FROM work_media WHERE work_id=? AND expect IS NOT NULL").get(w.id).c;
    needsFile = have < want;
  }
  return {
    ...pub,
    needsFile,
    templateLocked: isTemplateLockedForProject(w.project_id),
    statsHiddenBy: statsHiddenBy(w.project_id, w.hide_stats),
    copiedFrom: copiedFrom ? { id: copiedFrom.id, title: copiedFrom.title } : null,
    keywords: keywordsOf(w.id),
    platformViews: platformViewsOf(w.id),
    totalViews: totalViews(w.id),
    totalLikes: totalLikes(w.id),
    totalComments: totalComments(w.id),
    media: mediaOf(w.id),
    tv: tvBroadcastsOf(w.id),
  };
}

/* a cover image and the most-viewed work for one activity. lets the home page and the activity hero
   show something right away without fetching (and hydrating) every work. */
const coverStmt = db.prepare(
  `SELECT w.url FROM works w
   WHERE w.project_id=? AND w.url LIKE '/uploads/%'
     AND (lower(w.url) LIKE '%.jpg' OR lower(w.url) LIKE '%.jpeg' OR lower(w.url) LIKE '%.png'
          OR lower(w.url) LIKE '%.webp' OR lower(w.url) LIKE '%.avif' OR lower(w.url) LIKE '%.gif'
          OR lower(w.url) LIKE '%.svg' OR lower(w.url) LIKE '%.bmp')
   ORDER BY w.featured DESC, (SELECT COALESCE(SUM(v.views),0) FROM work_platform_views v WHERE v.work_id=w.id) DESC, w.id DESC
   LIMIT 1`);
// فقط اثری که واقعاً بازدید دارد «پربازدیدترین» حساب می‌شود؛ بدون عدد بازدید، null (دکمه نمایش داده نمی‌شود)
const topWorkStmt = db.prepare(
  `SELECT w.id FROM works w WHERE w.project_id=?
     AND (SELECT COALESCE(SUM(v.views),0) FROM work_platform_views v WHERE v.work_id=w.id) > 0
   ORDER BY (SELECT COALESCE(SUM(v.views),0) FROM work_platform_views v WHERE v.work_id=w.id) DESC, w.id DESC LIMIT 1`);
const projectExtras = (id) => ({
  cover_url: (coverStmt.get(id) || {}).url || null,
  top_work_id: (topWorkStmt.get(id) || {}).id || null,
});

function hydrateProject(p, { withWorks = true } = {}) {
  if (!p) return p;
  const stats = db.prepare("SELECT * FROM stats WHERE project_id=? ORDER BY sort_order").all(p.id);
  const tpl = p.template_id ? db.prepare("SELECT locked FROM templates WHERE id=?").get(p.template_id) : null;
  // hydrating every work is the expensive part (about 8 queries per work). Callers that don't need them skip it.
  const works = withWorks
    ? db.prepare("SELECT * FROM works WHERE project_id=? ORDER BY datetime(created_at) DESC").all(p.id).map(hydrateWork)
    : [];
  return { ...p, templateLocked: !!(tpl && tpl.locked), statsHiddenBy: statsHiddenBy(p.id, 0), stats, works };
}

/* ---------- settings ---------- */
app.get("/api/settings", (req, res) => {
  const rows = db.prepare("SELECT key,value FROM settings").all();
  const o = {};
  rows.filter((r) => !r.key.startsWith("landing_")).forEach((r) => (o[r.key] = r.value));
  res.json(o);
});
app.put("/api/settings", requireAdmin, (req, res) => {
  const up = db.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)");
  const tx = db.transaction((obj) => {
    // تنظیمات لندینگ فقط از مسیر خودش (مالک آرشیو) عوض می‌شود
    Object.entries(obj).filter(([k]) => !k.startsWith("landing_")).forEach(([k, v]) => up.run(k, String(v)));
  });
  tx(req.body || {});
  res.json({ ok: true });
});

/* ---------- types & platforms ---------- */
app.get("/api/types", (req, res) =>
  res.json(db.prepare("SELECT * FROM work_types ORDER BY id").all()));
app.post("/api/types", requireAdmin, (req, res) => {
  const { key, label } = req.body;
  try {
    const r = db.prepare("INSERT INTO work_types (key,label) VALUES (?,?)").run(key, label);
    res.json(db.prepare("SELECT * FROM work_types WHERE id=?").get(r.lastInsertRowid));
  } catch (e) {
    res.status(400).json({ error: "نوع تکراری است" });
  }
});
app.delete("/api/types/:id", requireAdmin, (req, res) => {
  db.prepare("DELETE FROM work_types WHERE id=?").run(req.params.id);
  res.json({ ok: true });
});

app.get("/api/platforms", (req, res) =>
  res.json(db.prepare("SELECT * FROM platforms ORDER BY id").all()));
app.post("/api/platforms", requireAdmin, (req, res) => {
  const r = db.prepare("INSERT INTO platforms (label,logo_url,type) VALUES (?,?,?)")
    .run(req.body.label, req.body.logo_url || null, req.body.type === "tv" ? "tv" : "social");
  res.json(db.prepare("SELECT * FROM platforms WHERE id=?").get(r.lastInsertRowid));
});
app.put("/api/platforms/:id", requireAdmin, (req, res) => {
  const cur = db.prepare("SELECT * FROM platforms WHERE id=?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "not found" });
  const b = { ...cur, ...req.body };
  db.prepare("UPDATE platforms SET label=?, logo_url=?, type=? WHERE id=?")
    .run(b.label, b.logo_url ?? null, b.type === "tv" ? "tv" : "social", req.params.id);
  res.json(db.prepare("SELECT * FROM platforms WHERE id=?").get(req.params.id));
});
app.delete("/api/platforms/:id", requireAdmin, (req, res) => {
  db.prepare("DELETE FROM work_platform_views WHERE platform_id=?").run(req.params.id);
  db.prepare("DELETE FROM tv_broadcasts WHERE platform_id=?").run(req.params.id);
  db.prepare("DELETE FROM platforms WHERE id=?").run(req.params.id);
  res.json({ ok: true });
});

/* ---------- keyword autocomplete ---------- */
app.get("/api/keywords", (req, res) => {
  const prefix = (req.query.prefix || "").trim();
  if (!prefix) return res.json([]);
  const rows = db.prepare(
    "SELECT text, COUNT(*) c FROM work_keywords WHERE text LIKE ? GROUP BY text ORDER BY c DESC LIMIT 8"
  ).all(prefix + "%");
  res.json(rows.map((r) => r.text));
});

/* distinct previously-used values for a given work field (axis | campaign) */
app.get("/api/field-values", (req, res) => {
  const field = String(req.query.field || "");
  const allowed = { axis: "axis", campaign: "campaign" };
  const col = allowed[field];
  if (!col) return res.json([]);
  const rows = db.prepare(
    `SELECT ${col} AS v, COUNT(*) c FROM works
     WHERE ${col} IS NOT NULL AND TRIM(${col})<>''
     GROUP BY ${col} ORDER BY c DESC, ${col} LIMIT 50`
  ).all();
  res.json(rows.map((r) => r.v));
});

/* ---------- templates (cores) ---------- */
app.get("/api/templates", (req, res) => {
  const rows = db.prepare("SELECT * FROM templates ORDER BY sort_order, id").all();
  const restricted = isRestricted(req.user);
  const allowedTpl = restricted ? visibleTemplateIdSet(req.user) : null;
  const allowedProj = restricted ? visibleProjectIdSet(req.user) : null;
  const out = rows
    .filter((t) => !restricted || allowedTpl.has(t.id))
    .map((t) => {
      // full count (not just the filtered set) whenever the whole template is
      // "for free" visible — it's locked, it's their own, or it was explicitly granted
      const autoFull = !restricted || !!t.locked || t.created_by === req.user.id;
      const grantedFull = !autoFull && db.prepare(
        "SELECT COUNT(*) c FROM user_permissions WHERE user_id=? AND template_id=? AND project_id IS NULL"
      ).get(req.user.id, t.id).c > 0;
      const fullAccess = autoFull || grantedFull;
      const count = fullAccess
        ? db.prepare("SELECT COUNT(*) c FROM projects WHERE template_id=?").get(t.id).c
        : db.prepare("SELECT id FROM projects WHERE template_id=?").all(t.id)
            .filter((p) => allowedProj.has(p.id)).length;
      return { ...t, count };
    });
  res.json(out);
});
app.post("/api/templates", requireAdmin, (req, res) => {
  const b = req.body;
  const r = db.prepare(
    "INSERT INTO templates (label, from_date, to_date, sort_order, theme, font, created_at, created_by) VALUES (?,?,?,?,?,?,?,?)"
  ).run(b.label || "تمپلیت جدید", b.from_date || null, b.to_date || null, b.sort_order ?? 0,
    b.theme || "orbit", b.font || "Vazirmatn", new Date().toISOString(), req.user.id);
  res.json(db.prepare("SELECT * FROM templates WHERE id=?").get(r.lastInsertRowid));
});
app.put("/api/templates/:id", requireAdmin, (req, res) => {
  const cur = db.prepare("SELECT * FROM templates WHERE id=?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "not found" });
  if (cur.locked && !isOwnerReq(req)) {
    return res.status(403).json({ error: "این تمپلیت قفل شده — فقط مالک آرشیو می‌تواند ویرایشش کند." });
  }
  const b = { ...cur, ...req.body };
  db.prepare("UPDATE templates SET label=?, from_date=?, to_date=?, sort_order=?, theme=?, font=?, hide_stats=? WHERE id=?")
    .run(b.label, b.from_date, b.to_date, b.sort_order, b.theme || "orbit", b.font || "Vazirmatn", b.hide_stats ? 1 : 0, req.params.id);
  res.json(db.prepare("SELECT * FROM templates WHERE id=?").get(req.params.id));
});
// custom header text for a template (shown in the top bar while inside it).
// empty / missing = back to the template's own label.
app.put("/api/templates/:id/header-title", requireAdmin, (req, res) => {
  const cur = db.prepare("SELECT * FROM templates WHERE id=?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "not found" });
  if (cur.locked && !isOwnerReq(req)) {
    return res.status(403).json({ error: "این تمپلیت قفل شده — فقط مالک آرشیو می‌تواند ویرایشش کند." });
  }
  const raw = req.body && req.body.header_title;
  const v = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, 500) : "";
  db.prepare("UPDATE templates SET header_title=? WHERE id=?").run(v || null, req.params.id);
  res.json({ id: Number(req.params.id), header_title: v || null });
});
// manual order of a template's activities: body { ids: [projectId, ...] } in the new order.
// ids must be exactly this template's activities; anything else is rejected.
app.put("/api/templates/:id/order", requireAdmin, (req, res) => {
  const tpl = db.prepare("SELECT * FROM templates WHERE id=?").get(req.params.id);
  if (!tpl) return res.status(404).json({ error: "not found" });
  if (tpl.locked && !isOwnerReq(req)) {
    return res.status(403).json({ error: "این تمپلیت قفل شده — فقط مالک آرشیو می‌تواند ترتیبش را عوض کند." });
  }
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(Number) : null;
  const own = db.prepare("SELECT id FROM projects WHERE template_id=?").all(tpl.id).map((r) => r.id);
  if (!ids || ids.length !== own.length || new Set(ids).size !== ids.length || !ids.every((id) => own.includes(id))) {
    return res.status(400).json({ error: "فهرست فعالیت‌ها با این تمپلیت جور نیست؛ صفحه را تازه کنید و دوباره امتحان کنید." });
  }
  if (ids.some((id) => !canSeeProject(req, id))) return res.status(403).json({ error: "دسترسی به همهٔ فعالیت‌های این تمپلیت را نداری" });
  const set = db.prepare("UPDATE projects SET sort_order=? WHERE id=? AND template_id=?");
  db.transaction(() => ids.forEach((id, i) => set.run(i + 1, id, tpl.id)))();
  res.json({ ok: true, ids });
});
// manual order of the works inside one activity (drag & drop in management mode).
// body: { ids } — must be exactly this activity's works, in the new order.
app.put("/api/projects/:id/works-order", requireAdmin, (req, res) => {
  const p = db.prepare("SELECT id FROM projects WHERE id=?").get(req.params.id);
  if (!p) return res.status(404).json({ error: "not found" });
  if (!canSeeProject(req, p.id)) return res.status(403).json({ error: "دسترسی به این فعالیت را نداری" });
  if (!requireProjectUnlocked(req, res, p.id)) return;
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(Number) : null;
  const own = db.prepare("SELECT id FROM works WHERE project_id=?").all(p.id).map((r) => r.id);
  if (!ids || ids.length !== own.length || new Set(ids).size !== ids.length || !ids.every((id) => own.includes(id))) {
    return res.status(400).json({ error: "فهرست آثار با این فعالیت جور نیست؛ صفحه را تازه کنید و دوباره امتحان کنید." });
  }
  const set = db.prepare("UPDATE works SET sort_order=? WHERE id=? AND project_id=?");
  db.transaction(() => ids.forEach((id, i) => set.run(i + 1, id, p.id)))();
  res.json({ ok: true, ids });
});
/* ---------- کپی کامل یک تمپلیت برای یک کاربر (فقط مالک آرشیو) ----------
   تمپلیت جدیدی به نام همان کاربر ساخته می‌شود با همهٔ فعالیت‌ها، آمار، آثار (کلیدواژه، فایل‌ها، آمار
   شبکه‌ها، پخش تلویزیونی)، ترتیب‌ها، لوگو، تیزر و عنوان هدر. کپی قفل نیست و کاربر آزادانه ویرایشش می‌کند؛
   تمپلیت اصلی دست نمی‌خورد. فایل‌ها کپی نمی‌شوند (همان آدرس‌ها) پس فضای دیسک اضافه نمی‌گیرد.
   ردیف‌ها با همهٔ ستون‌های فعلی جدول کپی می‌شوند (از PRAGMA)، پس ستون‌های بعدی هم خودکار همراه می‌آیند. */
// the copy stays connected to its original, so «آپدیت از نسخهٔ اصلی» can bring later changes over — see tplsync.js
const tsync = require("./tplsync").create(db, { firstDisplayableMediaUrl });
app.post("/api/templates/:id/copy-to-user", requireOwner, (req, res) => {
  const src = db.prepare("SELECT * FROM templates WHERE id=?").get(req.params.id);
  if (!src) return res.status(404).json({ error: "تمپلیت پیدا نشد" });
  const user = db.prepare("SELECT id, username, role FROM users WHERE id=?").get(req.body && req.body.user_id);
  if (!user) return res.status(400).json({ error: "کاربر مقصد پیدا نشد" });
  const label = String((req.body && req.body.label) || "").trim() || src.label;
  const now = new Date().toISOString();

  const result = db.transaction(() => {
    const maxOrder = db.prepare("SELECT COALESCE(MAX(sort_order),0) m FROM templates").get().m;
    const { id: tid, activities: acts, works } = tsync.copyTemplate(src, { label, userId: user.id, sortOrder: maxOrder + 1 });
    // the user must be able to see it: admins see what they created; a user who already has an access
    // list (restricted) gets this template added to it. Someone who sees everything needs nothing —
    // adding a first permission row would restrict them to just this one template.
    const hasPerms = db.prepare("SELECT COUNT(*) c FROM user_permissions WHERE user_id=?").get(user.id).c > 0;
    if (hasPerms) {
      db.prepare("INSERT INTO user_permissions (user_id,template_id,project_id,created_at) VALUES (?,?,NULL,?)").run(user.id, tid, now);
    }
    return { id: tid, label, activities: acts, works, granted: hasPerms };
  })();
  res.json({ ...result, user: { id: user.id, username: user.username } });
});

/* «آپدیت از نسخهٔ اصلی»: GET = پیش‌نمایش تغییرات (هیچ چیز ذخیره نمی‌شود)، POST = اعمال.
   مالک آرشیو، یا خودِ صاحب کپی (اگر قفل نباشد). */
function canSyncTemplate(req, t) {
  if (isOwnerReq(req)) return true;
  return !!(req.user && req.user.role === "admin" && t.created_by === req.user.id && !t.locked);
}
function syncRoute(apply) {
  return (req, res) => {
    const t = db.prepare("SELECT * FROM templates WHERE id=?").get(req.params.id);
    if (!t) return res.status(404).json({ error: "تمپلیت پیدا نشد" });
    if (!canSyncTemplate(req, t)) return res.status(403).json({ error: "اجازهٔ آپدیت این تمپلیت را نداری" });
    const r = tsync.sync(t.id, { apply });
    if (!r.linked) {
      // not connected (made before this feature, or its original was deleted) — the owner can connect it
      const candidates = isOwnerReq(req)
        ? db.prepare("SELECT id, label, locked, hidden FROM templates WHERE id<>? ORDER BY sort_order, id").all(t.id)
        : [];
      return res.json({ linked: false, candidates });
    }
    res.json(r);
  };
}
app.get("/api/templates/:id/sync", requireAdmin, syncRoute(false));
app.post("/api/templates/:id/sync", requireAdmin, syncRoute(true));
// connect an existing copy to its original (only the owner): items are paired by title and file addresses
app.post("/api/templates/:id/link-source", requireOwner, (req, res) => {
  const t = db.prepare("SELECT * FROM templates WHERE id=?").get(req.params.id);
  const src = db.prepare("SELECT * FROM templates WHERE id=?").get(req.body && req.body.source_id);
  if (!t || !src) return res.status(404).json({ error: "تمپلیت پیدا نشد" });
  if (t.id === src.id) return res.status(400).json({ error: "یک تمپلیت نمی‌تواند نسخهٔ اصلیِ خودش باشد" });
  const m = tsync.linkExisting(t.id, src.id);
  res.json({ ...m, ...tsync.sync(t.id, { apply: false }) });
});

// hide/unhide — only the archive owner. A hidden template is seen by owners only (plus explicit grants).
app.put("/api/templates/:id/hidden", requireOwner, (req, res) => {
  const cur = db.prepare("SELECT id FROM templates WHERE id=?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "not found" });
  db.prepare("UPDATE templates SET hidden=? WHERE id=?").run(req.body && req.body.hidden ? 1 : 0, cur.id);
  res.json(db.prepare("SELECT * FROM templates WHERE id=?").get(cur.id));
});

// lock/unlock — a switch only the archive owner can flip. everyone else keeps
// full read access and can still duplicate works out of a locked template; they
// just can't add/edit/delete anything inside it (enforced at each route above).
app.put("/api/templates/:id/lock", requireOwner, (req, res) => {
  const cur = db.prepare("SELECT * FROM templates WHERE id=?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "not found" });
  const locked = !!req.body.locked;
  db.prepare("UPDATE templates SET locked=? WHERE id=?").run(locked ? 1 : 0, req.params.id);
  res.json({ id: Number(req.params.id), locked });
});
app.delete("/api/templates/:id", requireAdmin, (req, res) => {
  const cur = db.prepare("SELECT * FROM templates WHERE id=?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "not found" });
  if (cur.locked && !isOwnerReq(req)) {
    return res.status(403).json({ error: "این تمپلیت قفل شده — فقط مالک آرشیو می‌تواند حذفش کند." });
  }
  db.prepare("UPDATE projects SET template_id=NULL WHERE template_id=?").run(req.params.id);
  db.prepare("DELETE FROM template_sync_links WHERE copy_template_id=?").run(req.params.id);
  db.prepare("DELETE FROM templates WHERE id=?").run(req.params.id);
  res.json({ ok: true });
});

/* ---------- projects ---------- */
app.get("/api/projects", (req, res) => {
  const { from, to, templateId } = req.query;
  let rows;
  if (templateId) {
    rows = db.prepare("SELECT * FROM projects WHERE template_id=? ORDER BY sort_order IS NULL, sort_order, start_date, id").all(templateId);
  } else if (from && to) {
    rows = db.prepare(
      "SELECT * FROM projects WHERE start_date IS NOT NULL AND start_date BETWEEN ? AND ? ORDER BY start_date"
    ).all(from, to);
  } else {
    rows = db.prepare("SELECT * FROM projects ORDER BY start_date").all();
  }
  if (isRestricted(req.user)) {
    const allowed = visibleProjectIdSet(req.user);
    rows = rows.filter((p) => allowed.has(p.id));
  }
  const out = rows.map((p) => ({
    ...p,
    worksCount: db.prepare("SELECT COUNT(*) c FROM works WHERE project_id=?").get(p.id).c,
    templateLocked: isTemplateLockedForProject(p.id),
    teaser_preview: teaserPreview.urlFor(p.teaser_url),
    ...projectExtras(p.id),
  }));
  res.json(out);
});

app.get("/api/projects/all", (req, res) => {
  let rows = db.prepare("SELECT id,title,sub,start_date,end_date,template_id FROM projects ORDER BY sort_order IS NULL, sort_order, start_date, id").all();
  if (isRestricted(req.user)) {
    const allowed = visibleProjectIdSet(req.user);
    rows = rows.filter((p) => allowed.has(p.id));
  }
  res.json(rows);
});

app.get("/api/projects/:id", (req, res) => {
  if (!canSeeProject(req, req.params.id)) return res.status(403).json({ error: "دسترسی به این فعالیت را نداری" });
  const p = db.prepare("SELECT * FROM projects WHERE id=?").get(req.params.id);
  if (!p) return res.status(404).json({ error: "not found" });
  // the activity page loads its works through GET /api/works; only embed them on request (?works=1)
  res.json({ ...hydrateProject(p, { withWorks: req.query.works === "1" }), ...projectExtras(p.id) });
});

app.post("/api/projects", requireAdmin, (req, res) => {
  const b = req.body;
  if (b.template_id) {
    const tpl = db.prepare("SELECT locked, created_by FROM templates WHERE id=?").get(b.template_id);
    if (tpl) {
      if (tpl.locked && !isOwnerReq(req)) {
        return res.status(403).json({ error: "این تمپلیت قفل شده — فقط مالک آرشیو می‌تواند فعالیت جدید در آن بسازد." });
      }
      if (!tpl.locked && !isOwnerReq(req) && tpl.created_by && tpl.created_by !== req.user.id) {
        return res.status(403).json({ error: "این تمپلیت متعلق به کاربر دیگری است." });
      }
    }
  }
  const r = db.prepare(
    `INSERT INTO projects (title,sub,start_date,end_date,teaser_url,node_x,node_y,node_size,node_font,node_bold,orbit,template_id,created_at,created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    b.title || "فعالیت جدید", b.sub || "", b.start_date || null, b.end_date || null, b.teaser_url || null,
    b.node_x ?? 50, b.node_y ?? 35, b.node_size ?? 56, b.node_font ?? 12, b.node_bold ?? 0,
    b.orbit ?? 1, b.template_id ?? null, new Date().toISOString(), req.user.id
  );
  res.json(hydrateProject(db.prepare("SELECT * FROM projects WHERE id=?").get(r.lastInsertRowid)));
});

app.put("/api/projects/:id", requireAdmin, (req, res) => {
  const cur = db.prepare("SELECT * FROM projects WHERE id=?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "not found" });
  if (!canSeeProject(req, cur.id)) return res.status(403).json({ error: "دسترسی به این فعالیت را نداری" });
  if (!requireProjectUnlocked(req, res, cur.id)) return;
  const b = { ...cur, ...req.body };
  db.prepare(
    `UPDATE projects SET title=?,sub=?,start_date=?,end_date=?,teaser_url=?,node_x=?,node_y=?,node_size=?,node_font=?,node_bold=?,orbit=?,template_id=?,hide_stats=?,logo_url=? WHERE id=?`
  ).run(b.title, b.sub, b.start_date, b.end_date ?? null, b.teaser_url, b.node_x, b.node_y, b.node_size, b.node_font, b.node_bold, b.orbit, b.template_id ?? null, b.hide_stats ? 1 : 0, b.logo_url || null, req.params.id);
  if (b.teaser_url && b.teaser_url !== cur.teaser_url) teaserPreview.enqueue(b.teaser_url);
  // moved to another template → its old position means nothing there; goes to the end
  if (String(b.template_id ?? "") !== String(cur.template_id ?? "")) {
    db.prepare("UPDATE projects SET sort_order=NULL WHERE id=?").run(req.params.id);
  }
  res.json(hydrateProject(db.prepare("SELECT * FROM projects WHERE id=?").get(req.params.id)));
});

app.delete("/api/projects/:id", requireAdmin, (req, res) => {
  const cur = db.prepare("SELECT * FROM projects WHERE id=?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "not found" });
  if (!canSeeProject(req, cur.id)) return res.status(403).json({ error: "دسترسی به این فعالیت را نداری" });
  if (!requireProjectUnlocked(req, res, cur.id)) return;
  db.prepare("DELETE FROM projects WHERE id=?").run(req.params.id);
  res.json({ ok: true });
});

/* full deep-copy of a project (stats + works + their keywords/media/platform-views)
   into another template, so an activity doesn't have to be redefined by hand. */
app.post("/api/projects/:id/duplicate", requireAdmin, (req, res) => {
  const src = db.prepare("SELECT * FROM projects WHERE id=?").get(req.params.id);
  if (!src) return res.status(404).json({ error: "not found" });
  if (!canSeeProject(req, src.id)) return res.status(403).json({ error: "دسترسی به این فعالیت را نداری" });
  const targetTemplateId = req.body.template_id ?? null;
  if (targetTemplateId) {
    const tpl = db.prepare("SELECT locked, created_by FROM templates WHERE id=?").get(targetTemplateId);
    if (tpl) {
      if (tpl.locked && !isOwnerReq(req)) {
        return res.status(403).json({ error: "این تمپلیت قفل شده — فقط مالک آرشیو می‌تواند فعالیت جدید در آن بسازد." });
      }
      if (!tpl.locked && !isOwnerReq(req) && tpl.created_by && tpl.created_by !== req.user.id) {
        return res.status(403).json({ error: "این تمپلیت متعلق به کاربر دیگری است." });
      }
    }
  }

  const newId = db.transaction(() => {
    const now = new Date().toISOString();
    const pr = db.prepare(
      `INSERT INTO projects (title,sub,start_date,end_date,teaser_url,node_x,node_y,node_size,node_font,node_bold,orbit,template_id,created_at,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      // همان عنوان؛ برچسب «(کپی)» نمی‌خواهیم (به‌هرحال بعداً ویرایش می‌شود)
      src.title, src.sub, src.start_date, src.end_date, src.teaser_url,
      src.node_x, src.node_y, src.node_size, src.node_font, src.node_bold, src.orbit,
      targetTemplateId, now, req.user.id
    );
    const pid = pr.lastInsertRowid;

    const stats = db.prepare("SELECT * FROM stats WHERE project_id=? ORDER BY sort_order").all(src.id);
    const insStat = db.prepare("INSERT INTO stats (project_id,label,value,descr,sort_order) VALUES (?,?,?,?,?)");
    stats.forEach((s) => insStat.run(pid, s.label, s.value, s.descr, s.sort_order));

    const works = db.prepare("SELECT * FROM works WHERE project_id=?").all(src.id);
    const insWork = db.prepare(
      `INSERT INTO works (project_id,type,title,descr,axis,campaign,event_date,url,featured,created_at,sort_order)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    );
    const insKw = db.prepare("INSERT INTO work_keywords (work_id,text) VALUES (?,?)");
    const insPV = db.prepare("INSERT INTO work_platform_views (work_id,platform_id,views,likes,comments) VALUES (?,?,?,?,?)");
    const insMedia = db.prepare("INSERT INTO work_media (work_id,url,kind,sort_order) VALUES (?,?,?,?)");
    const insTv = db.prepare("INSERT INTO tv_broadcasts (work_id,platform_id,date,time) VALUES (?,?,?,?)");

    for (const w of works) {
      const wr = insWork.run(pid, w.type, w.title, w.descr, w.axis, w.campaign, w.event_date, w.url, w.featured, now, w.sort_order ?? null);
      const wid = wr.lastInsertRowid;
      keywordsOf(w.id).forEach((k) => insKw.run(wid, k));
      db.prepare("SELECT platform_id,views,likes,comments FROM work_platform_views WHERE work_id=?").all(w.id)
        .forEach((pv) => insPV.run(wid, pv.platform_id, pv.views, pv.likes, pv.comments));
      mediaOf(w.id).forEach((m) => insMedia.run(wid, m.url, m.kind, m.sort_order));
      db.prepare("SELECT platform_id,date,time FROM tv_broadcasts WHERE work_id=?").all(w.id)
        .forEach((t) => insTv.run(wid, t.platform_id, t.date, t.time));
    }
    return pid;
  })();

  res.json(hydrateProject(db.prepare("SELECT * FROM projects WHERE id=?").get(newId)));
});

/* ---------- stats ---------- */
// requireEditor: admin OR the restricted "content editor" role — but still scoped
// to whatever templates/activities that person was actually granted.
app.put("/api/projects/:id/stats", requireEditor, (req, res) => {
  if (!canSeeProject(req, req.params.id)) return res.status(403).json({ error: "دسترسی نداری" });
  if (!requireProjectUnlocked(req, res, req.params.id)) return;
  const pid = req.params.id;
  const items = req.body.stats || [];
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM stats WHERE project_id=?").run(pid);
    const ins = db.prepare("INSERT INTO stats (project_id,label,value,descr,sort_order) VALUES (?,?,?,?,?)");
    items.forEach((s, i) => ins.run(pid, s.label, s.value, s.descr || "", i));
  });
  tx();
  res.json(db.prepare("SELECT * FROM stats WHERE project_id=? ORDER BY sort_order").all(pid));
});

/* previously-used stat titles across all projects, for the suggestion dropdown */
app.get("/api/stat-labels", (req, res) => {
  const prefix = (req.query.prefix || "").trim();
  const rows = prefix
    ? db.prepare("SELECT DISTINCT label FROM stats WHERE label LIKE ? ORDER BY label LIMIT 20").all(prefix + "%")
    : db.prepare("SELECT DISTINCT label FROM stats WHERE label IS NOT NULL AND TRIM(label)<>'' ORDER BY label LIMIT 100").all();
  res.json(rows.map((r) => r.label));
});

/* ---------- works ---------- */
app.get("/api/works", (req, res) => {
  const { projectId, type, q, keyword, from, to, featured } = req.query;
  let { sort } = req.query;
  // "curated": اگر مدیر برای این فعالیت ترتیب دستی چیده، همان؛ وگرنه پربازدیدترین‌ها (ردیف فعالیت‌ها در صفحهٔ اول)
  if (sort === "curated") {
    const manual = projectId && db.prepare("SELECT 1 FROM works WHERE project_id=? AND sort_order IS NOT NULL LIMIT 1").get(projectId);
    sort = manual ? "manual" : "views";
  }
  if (projectId && !canSeeProject(req, projectId)) return res.status(403).json({ error: "دسترسی نداری" });
  // unified: q searches text fields AND keywords; legacy keyword param also supported
  const unifiedQ = q || keyword || "";

  let sql = "SELECT DISTINCT w.* FROM works w";
  const args = [];
  const where = [];
  if (projectId) { where.push("w.project_id=?"); args.push(projectId); }
  // a work's "type" may hold several comma-separated keys (multi-type works), so
  // matching one type means "contains this key", not "equals exactly"
  if (type && type !== "all") { where.push("(',' || w.type || ',') LIKE ?"); args.push(`%,${type},%`); }
  if (featured) { where.push("w.featured=1"); }
  if (from) { where.push("w.event_date>=?"); args.push(from); }
  if (to)   { where.push("w.event_date<=?"); args.push(to); }
  // متن جستجو بعد از خواندن ردیف‌ها (و بعد از فیلتر پروژه/نوع/تاریخ) در JS یکسان‌سازی و تطبیق داده می‌شود
  // (LIKE در SQLite برای فارسی حساس به ی/ي، ک/ك و نیم‌فاصله است و کل عبارت را پشت‌سرهم می‌خواهد)
  if (where.length) sql += " WHERE " + where.join(" AND ");
  if (sort === "views") {
    // used to hydrate every work just to order by views; sum in SQL instead
    sql = sql.replace("SELECT DISTINCT w.*",
      "SELECT DISTINCT w.*, (SELECT COALESCE(SUM(v.views),0) FROM work_platform_views v WHERE v.work_id=w.id) AS _views");
    sql += " ORDER BY _views DESC, datetime(w.created_at) DESC";
  }
  else if (sort === "old")   sql += " ORDER BY datetime(w.created_at) ASC";
  else if (sort === "title") sql += " ORDER BY w.title COLLATE NOCASE";
  // ترتیب دستیِ مدیر؛ آثاری که هنوز جا داده نشده‌اند (تازه‌ها) بالای فهرست، جدیدترین اول
  else if (sort === "manual") sql += " ORDER BY w.sort_order IS NOT NULL, w.sort_order, datetime(w.created_at) DESC";
  else sql += " ORDER BY datetime(w.created_at) DESC";

  let rows = db.prepare(sql).all(...args);
  const matcher = makeMatcher(unifiedQ);
  if (matcher) {
    const kwRows = projectId
      ? db.prepare("SELECT k.work_id, k.text FROM work_keywords k JOIN works w ON w.id=k.work_id WHERE w.project_id=?").all(projectId)
      : db.prepare("SELECT work_id, text FROM work_keywords").all();
    const kw = new Map();
    for (const r of kwRows) { const a = kw.get(r.work_id); if (a) a.push(r.text); else kw.set(r.work_id, [r.text]); }
    // مدیر می‌تواند با نام فایلِ اکسل هم جستجو کند (نام فایل فقط به مدیر داده می‌شود)
    const withFile = !!(req.user && req.user.role === "admin");
    rows = rows.filter((w) => matcher([w.title, w.descr, w.axis, w.campaign, ...(withFile ? [w.file_name] : []), ...(kw.get(w.id) || [])]));
  }
  if (!projectId && isRestricted(req.user)) {
    const allowed = visibleProjectIdSet(req.user);
    rows = rows.filter((w) => allowed.has(w.project_id));
  }
  // optional paging: hydrate only the slice that is actually returned
  res.setHeader("X-Total-Count", String(rows.length));
  const limit = Math.max(0, parseInt(req.query.limit, 10) || 0);
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  if (limit) rows = rows.slice(offset, offset + limit);
  const isAdminReq = !!(req.user && req.user.role === "admin");
  res.json(rows.map(({ _views, ...w }) => {
    const h = hydrateWork(w);
    if (isAdminReq && w.file_name) h.fileName = String(w.file_name).split(/[|\n\r]+/).map((x) => x.trim()).filter(Boolean).join(" | ");
    return h;
  }));
});

/* featured works belonging to a template (across all its projects) */
app.get("/api/templates/:id/featured-works", (req, res) => {
  if (isRestricted(req.user) && !visibleTemplateIdSet(req.user).has(Number(req.params.id))) {
    return res.status(403).json({ error: "دسترسی نداری" });
  }
  const rows = db.prepare(
    `SELECT w.* FROM works w JOIN projects p ON p.id=w.project_id
     WHERE p.template_id=? AND w.featured=1 ORDER BY datetime(w.created_at) DESC`
  ).all(req.params.id);
  let out = rows.map(hydrateWork);
  if (isRestricted(req.user)) {
    const allowed = visibleProjectIdSet(req.user);
    out = out.filter((w) => allowed.has(w.project_id));
  }
  res.json(out);
});

/* full stats report for a template: per-activity and aggregate totals for
   views/likes/comments and work-type counts, used by the report/dashboard page */
app.get("/api/templates/:id/report", (req, res) => {
  const templateId = Number(req.params.id);
  const template = db.prepare("SELECT id,label FROM templates WHERE id=?").get(templateId);
  if (!template) return res.status(404).json({ error: "not found" });
  if (isRestricted(req.user) && !visibleTemplateIdSet(req.user).has(templateId)) {
    return res.status(403).json({ error: "دسترسی نداری" });
  }

  let projects = db.prepare("SELECT id,title,hide_stats FROM projects WHERE template_id=? ORDER BY sort_order IS NULL, sort_order, start_date, id").all(templateId);
  const tplHidden = !!(db.prepare("SELECT hide_stats FROM templates WHERE id=?").get(templateId) || {}).hide_stats;
  if (isRestricted(req.user)) {
    const allowed = visibleProjectIdSet(req.user);
    projects = projects.filter((p) => allowed.has(p.id));
  }

  const allTypes = db.prepare("SELECT key,label FROM work_types ORDER BY id").all();

  const activities = projects.map((p) => {
    const works = db.prepare("SELECT id,type,hide_stats FROM works WHERE project_id=?").all(p.id);
    let views = 0, likes = 0, comments = 0;
    // "visible" = what people who can't see hidden stats get (skips hidden works / activity)
    const statsHidden = tplHidden ? "template" : p.hide_stats ? "project" : null;
    const visible = { views: 0, likes: 0, comments: 0 };
    const typeCounts = {};
    allTypes.forEach((t) => (typeCounts[t.key] = 0));
    works.forEach((w) => {
      const wv = totalViews(w.id), wl = totalLikes(w.id), wc = totalComments(w.id);
      views += wv; likes += wl; comments += wc;
      if (!statsHidden && !w.hide_stats) { visible.views += wv; visible.likes += wl; visible.comments += wc; }
      String(w.type || "").split(",").filter(Boolean).forEach((k) => {
        typeCounts[k] = (typeCounts[k] || 0) + 1;
      });
    });
    return { id: p.id, title: p.title, workCount: works.length, views, likes, comments, statsHidden, visible, typeCounts };
  });

  const totals = activities.reduce((acc, a) => {
    acc.views += a.views; acc.likes += a.likes; acc.comments += a.comments; acc.workCount += a.workCount;
    acc.visible.views += a.visible.views; acc.visible.likes += a.visible.likes; acc.visible.comments += a.visible.comments;
    Object.entries(a.typeCounts).forEach(([k, v]) => { acc.typeCounts[k] = (acc.typeCounts[k] || 0) + v; });
    return acc;
  }, { views: 0, likes: 0, comments: 0, workCount: 0, typeCounts: {}, visible: { views: 0, likes: 0, comments: 0 } });

  res.json({ template: { ...template, statsHidden: tplHidden }, types: allTypes, activities, totals });
});

app.get("/api/works/:id", (req, res) => {
  const w = db.prepare("SELECT * FROM works WHERE id=?").get(req.params.id);
  if (!w) return res.status(404).json({ error: "not found" });
  if (!canSeeProject(req, w.project_id)) return res.status(403).json({ error: "دسترسی نداری" });
  res.json(hydrateWork(w));
});

function saveKeywords(workId, keywords) {
  db.prepare("DELETE FROM work_keywords WHERE work_id=?").run(workId);
  const ins = db.prepare("INSERT INTO work_keywords (work_id,text) VALUES (?,?)");
  (keywords || []).map((k) => String(k).trim()).filter(Boolean)
    .forEach((k) => ins.run(workId, k));
}
function savePlatformViews(workId, platformViews) {
  db.prepare("DELETE FROM work_platform_views WHERE work_id=?").run(workId);
  const ins = db.prepare("INSERT INTO work_platform_views (work_id,platform_id,views,likes,comments) VALUES (?,?,?,?,?)");
  (platformViews || []).forEach((pv) =>
    ins.run(workId, pv.platform_id, Number(pv.views) || 0, Number(pv.likes) || 0, Number(pv.comments) || 0));
}
function saveTvBroadcasts(workId, tv) {
  db.prepare("DELETE FROM tv_broadcasts WHERE work_id=?").run(workId);
  const ins = db.prepare("INSERT INTO tv_broadcasts (work_id,platform_id,date,time) VALUES (?,?,?,?)");
  (tv || []).filter((t) => t && t.platform_id && t.date && t.time)
    .forEach((t) => ins.run(workId, t.platform_id, t.date, t.time));
}
// when engagement is entered on a work that was copied out of another (e.g. a
// non-owner admin's copy of a locked archive's work), mirror the same numbers
// onto the original — so the archive itself stays up to date with real reach,
// without needing the archive owner to enter it a second time.
// note: this is a full mirror, not an aggregate — if the same source has been
// copied into more than one place, whichever copy was saved last "wins" on the
// source. Fine for the common case of one destination per source.
function propagateEngagementToSource(workId, platformViews, tv) {
  const w = db.prepare("SELECT copied_from_work_id FROM works WHERE id=?").get(workId);
  if (!w || !w.copied_from_work_id) return;
  const src = db.prepare("SELECT id FROM works WHERE id=?").get(w.copied_from_work_id);
  if (!src) return; // original was since deleted — nothing to sync to
  if (platformViews !== undefined) savePlatformViews(src.id, platformViews);
  if (tv !== undefined) saveTvBroadcasts(src.id, tv);
}
/* the card thumbnail in the works list is driven by works.url — this must always
   point at an actual image/video/audio file, never at a link, regardless of what
   order the admin arranged the gallery in. a link has nothing to render as a thumb. */
function guessMediaKind(url, kind) {
  if (kind === "link") return "link";
  const ext = String(url || "").toLowerCase().split(/[?#]/)[0].split(".").pop();
  if (["mp4", "webm", "mov", "mkv", "avi", "m4v", "ogv"].includes(ext)) return "video";
  if (["mp3", "wav", "ogg", "oga", "m4a", "aac", "flac", "opus"].includes(ext)) return "audio";
  if (["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif"].includes(ext)) return "image";
  return kind || "image";
}
function firstDisplayableMediaUrl(media) {
  if (!Array.isArray(media)) return null;
  const item = media.find((m) => m && m.url && guessMediaKind(m.url, m.kind) !== "link");
  return item ? item.url : null;
}
function saveMedia(workId, media) {
  // نام اصلی/جایگاه اکسلِ فایل‌های وصل‌شده (recon.js) با ویرایش اثر از بین نرود: بر اساس آدرس نگه داشته می‌شود
  const keep = new Map(db.prepare("SELECT url,orig_name,expect,link_mode FROM work_media WHERE work_id=?").all(workId).map((r) => [r.url, r]));
  db.prepare("DELETE FROM work_media WHERE work_id=?").run(workId);
  const ins = db.prepare("INSERT INTO work_media (work_id,url,kind,sort_order,orig_name,expect,link_mode) VALUES (?,?,?,?,?,?,?)");
  (media || []).filter((m) => m && m.url).forEach((m, i) => {
    const k = keep.get(m.url) || {};
    ins.run(workId, m.url, m.kind || "image", i, k.orig_name || null, k.expect || null, k.link_mode || null);
  });
}

app.post("/api/works", requireAdmin, (req, res) => {
  const b = req.body;
  if (!canSeeProject(req, b.project_id)) return res.status(403).json({ error: "دسترسی به این فعالیت را نداری" });
  if (!requireProjectUnlocked(req, res, b.project_id)) return;
  const tx = db.transaction(() => {
    // primary url = explicit url, else first *displayable* media item (never a link)
    const primaryUrl = b.url || firstDisplayableMediaUrl(b.media);
    const r = db.prepare(
      `INSERT INTO works (project_id,type,title,descr,axis,campaign,event_date,url,featured,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(b.project_id, b.type, b.title, b.descr || "", b.axis || "", b.campaign || "",
      b.event_date || null, primaryUrl, b.featured ? 1 : 0, new Date().toISOString());
    const id = r.lastInsertRowid;
    saveKeywords(id, b.keywords);
    savePlatformViews(id, b.platformViews);
    saveTvBroadcasts(id, b.tv);
    saveMedia(id, b.media);
    return id;
  });
  const id = tx();
  res.json(hydrateWork(db.prepare("SELECT * FROM works WHERE id=?").get(id)));
});

app.put("/api/works/:id", requireAdmin, (req, res) => {
  const cur = db.prepare("SELECT * FROM works WHERE id=?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "not found" });
  if (!canSeeProject(req, cur.project_id)) return res.status(403).json({ error: "دسترسی به این اثر را نداری" });
  if (!requireProjectUnlocked(req, res, cur.project_id)) return;
  const b = { ...cur, ...req.body };
  const tx = db.transaction(() => {
    // keep url in sync with the first displayable (non-link) media item when media provided
    let url = b.url;
    if ("media" in req.body) {
      url = firstDisplayableMediaUrl(b.media) || b.url || null;
    }
    db.prepare(
      `UPDATE works SET type=?,title=?,descr=?,axis=?,campaign=?,event_date=?,url=?,featured=?,hide_stats=? WHERE id=?`
    ).run(b.type, b.title, b.descr, b.axis, b.campaign, b.event_date, url, b.featured ? 1 : 0, b.hide_stats ? 1 : 0, req.params.id);
    if ("keywords" in req.body) saveKeywords(req.params.id, b.keywords);
    if ("platformViews" in req.body) savePlatformViews(req.params.id, b.platformViews);
    if ("tv" in req.body) saveTvBroadcasts(req.params.id, b.tv);
    if ("media" in req.body) saveMedia(req.params.id, b.media);
  });
  tx();
  propagateEngagementToSource(
    req.params.id,
    ("platformViews" in req.body) ? b.platformViews : undefined,
    ("tv" in req.body) ? b.tv : undefined
  );
  res.json(hydrateWork(db.prepare("SELECT * FROM works WHERE id=?").get(req.params.id)));
});

app.delete("/api/works/:id", requireAdmin, (req, res) => {
  const cur = db.prepare("SELECT * FROM works WHERE id=?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "not found" });
  if (!canSeeProject(req, cur.project_id)) return res.status(403).json({ error: "دسترسی به این اثر را نداری" });
  if (!requireProjectUnlocked(req, res, cur.project_id)) return;
  db.prepare("DELETE FROM works WHERE id=?").run(req.params.id);
  res.json({ ok: true });
});

/* narrow endpoint for the "editor" role: touches ONLY platform-view numbers and the
   TV broadcast schedule — never title/description/media/keywords/type, and never
   deletes anything. This is the entire surface that role is allowed to write to. */
app.put("/api/works/:id/engagement", requireEditor, (req, res) => {
  const cur = db.prepare("SELECT * FROM works WHERE id=?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "not found" });
  if (!canSeeProject(req, cur.project_id)) return res.status(403).json({ error: "دسترسی نداری" });
  if (!requireProjectUnlocked(req, res, cur.project_id)) return;
  const b = req.body || {};
  const tx = db.transaction(() => {
    if ("platformViews" in b) savePlatformViews(req.params.id, b.platformViews);
    if ("tv" in b) saveTvBroadcasts(req.params.id, b.tv);
  });
  tx();
  propagateEngagementToSource(req.params.id, b.platformViews, b.tv);
  res.json(hydrateWork(db.prepare("SELECT * FROM works WHERE id=?").get(req.params.id)));
});

/* share link for a single work's public (no-login) page — any logged-in user who can
   see the work may create/reuse its link; the token itself is what gates public access */
app.post("/api/works/:id/share", (req, res) => {
  const w = db.prepare("SELECT * FROM works WHERE id=?").get(req.params.id);
  if (!w) return res.status(404).json({ error: "not found" });
  if (!canSeeProject(req, w.project_id)) return res.status(403).json({ error: "دسترسی نداری" });
  let token = w.share_token;
  if (!token) {
    token = crypto.randomBytes(16).toString("hex");
    db.prepare("UPDATE works SET share_token=? WHERE id=?").run(token, w.id);
  }
  res.json({ token });
});
app.delete("/api/works/:id/share", (req, res) => {
  const w = db.prepare("SELECT * FROM works WHERE id=?").get(req.params.id);
  if (!w) return res.status(404).json({ error: "not found" });
  if (!canSeeProject(req, w.project_id)) return res.status(403).json({ error: "دسترسی نداری" });
  db.prepare("UPDATE works SET share_token=NULL WHERE id=?").run(req.params.id);
  res.json({ ok: true });
});

/* copy (or move) a single work into another activity, which may belong to a
   different template — or no template at all. */
app.post("/api/works/:id/duplicate", requireAdmin, (req, res) => {
  const src = db.prepare("SELECT * FROM works WHERE id=?").get(req.params.id);
  if (!src) return res.status(404).json({ error: "not found" });
  if (!canSeeProject(req, src.project_id)) return res.status(403).json({ error: "دسترسی به این اثر را نداری" });
  const targetProjectId = req.body.project_id;
  const move = !!req.body.move;
  const targetProject = db.prepare("SELECT id FROM projects WHERE id=?").get(targetProjectId);
  if (!targetProject) return res.status(400).json({ error: "فعالیت مقصد پیدا نشد" });
  if (!canSeeProject(req, targetProjectId)) return res.status(403).json({ error: "به فعالیت مقصد دسترسی نداری" });
  if (!requireProjectUnlocked(req, res, targetProjectId)) return; // can't add INTO a template locked by someone else

  // copying OUT of a locked template is always allowed (that's the whole point of
  // being able to reuse archived material) — but "move" deletes the source, which
  // is exactly what a lock exists to prevent. force a plain copy in that case.
  if (move && !requireProjectUnlocked(req, res, src.project_id)) return;

  // block re-copying the same work into an activity it's already in (by title) —
  // unless it was since removed from there. Doesn't apply when moving OUT of that
  // same activity (there's nothing to collide with) or moving the work onto itself.
  if (String(targetProjectId) !== String(src.project_id) || !move) {
    const dupe = db.prepare(
      "SELECT id FROM works WHERE project_id=? AND title=? AND id<>?"
    ).get(targetProjectId, src.title, src.id);
    if (dupe) {
      return res.status(409).json({ error: `اثر «${src.title}» قبلاً در این فعالیت وجود دارد (تکراری). اگر می‌خوای دوباره اضافه‌ش کنی، اول نسخهٔ قبلی را از آن فعالیت حذف کن.` });
    }
  }

  const newId = db.transaction(() => {
    const now = new Date().toISOString();
    const r = db.prepare(
      `INSERT INTO works (project_id,type,title,descr,axis,campaign,event_date,url,featured,created_at,copied_from_work_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).run(targetProjectId, src.type, src.title, src.descr, src.axis, src.campaign, src.event_date, src.url, src.featured, now,
      move ? null : src.id); // only a real copy links back — a moved work has no separate "original" to sync to
    const wid = r.lastInsertRowid;
    const insKw = db.prepare("INSERT INTO work_keywords (work_id,text) VALUES (?,?)");
    keywordsOf(src.id).forEach((k) => insKw.run(wid, k));
    const insPV = db.prepare("INSERT INTO work_platform_views (work_id,platform_id,views,likes,comments) VALUES (?,?,?,?,?)");
    db.prepare("SELECT platform_id,views,likes,comments FROM work_platform_views WHERE work_id=?").all(src.id)
      .forEach((pv) => insPV.run(wid, pv.platform_id, pv.views, pv.likes, pv.comments));
    const insMedia = db.prepare("INSERT INTO work_media (work_id,url,kind,sort_order) VALUES (?,?,?,?)");
    mediaOf(src.id).forEach((m) => insMedia.run(wid, m.url, m.kind, m.sort_order));
    const insTv = db.prepare("INSERT INTO tv_broadcasts (work_id,platform_id,date,time) VALUES (?,?,?,?)");
    db.prepare("SELECT platform_id,date,time FROM tv_broadcasts WHERE work_id=?").all(src.id)
      .forEach((t) => insTv.run(wid, t.platform_id, t.date, t.time));
    if (move) db.prepare("DELETE FROM works WHERE id=?").run(src.id);
    return wid;
  })();

  res.json({ ...hydrateWork(db.prepare("SELECT * FROM works WHERE id=?").get(newId)), moved: move });
});

/* ساخت آلبوم: چند اثر یک فعالیت در اولین اثرِ فهرست ادغام می‌شوند.
   فایل‌های بقیه (به ترتیب فهرست) به اثر اصلی اضافه می‌شود؛ عنوان و مشخصات اثر اصلی می‌ماند، نوع‌ها و کلیدواژه‌ها
   ترکیب می‌شود، بازدید/لایک/دیدگاه هر پلتفرم جمع و پخش تلویزیونی منتقل می‌شود. اثرهای دیگر حذف می‌شوند
   (فایل‌ها پاک نمی‌شوند: همه به اثر اصلی رفته‌اند). یک تراکنش: یا همه، یا هیچ. */
app.post("/api/projects/:pid/works/merge", requireAdmin, (req, res) => {
  const pid = Number(req.params.pid);
  if (!canSeeProject(req, pid)) return res.status(403).json({ error: "دسترسی به این فعالیت را نداری" });
  if (!requireProjectUnlocked(req, res, pid)) return;
  const ids = [...new Set((Array.isArray(req.body && req.body.ids) ? req.body.ids : []).map(Number).filter(Boolean))];
  if (ids.length < 2) return res.status(400).json({ error: "حداقل دو اثر انتخاب کن" });
  if (ids.length > 200) return res.status(400).json({ error: "حداکثر ۲۰۰ اثر در هر آلبوم" });
  const works = ids.map((id) => db.prepare("SELECT * FROM works WHERE id=? AND project_id=?").get(id, pid));
  if (works.some((w) => !w)) return res.status(404).json({ error: "یکی از آثار پیدا نشد یا در این فعالیت نیست" });
  const main = works[0];

  const mediaFor = (w) => {
    const rows = db.prepare("SELECT url,kind,orig_name,expect,link_mode FROM work_media WHERE work_id=? ORDER BY sort_order, id").all(w.id);
    return rows.length || !w.url ? rows : [{ url: w.url, kind: guessMediaKind(w.url, w.type), orig_name: null, expect: null, link_mode: null }];
  };

  db.transaction(() => {
    // فایل‌ها: اصلی اول، بعد بقیه به ترتیب فهرست؛ آدرس تکراری یک‌بار
    const seen = new Set(), all = [];
    for (const w of works) for (const m of mediaFor(w)) { if (m.url && !seen.has(m.url)) { seen.add(m.url); all.push(m); } }
    db.prepare("DELETE FROM work_media WHERE work_id=?").run(main.id);
    const ins = db.prepare("INSERT INTO work_media (work_id,url,kind,sort_order,orig_name,expect,link_mode) VALUES (?,?,?,?,?,?,?)");
    all.forEach((m, i) => ins.run(main.id, m.url, m.kind || "image", i, m.orig_name || null, m.expect || null, m.link_mode || null));

    // نوع‌ها (ممکن است چندتایی با ویرگول باشد)، کلیدواژه‌ها، نام‌های فایل اکسل
    const types = [...new Set(works.flatMap((w) => String(w.type || "").split(",").map((x) => x.trim()).filter(Boolean)))];
    const kws = [...new Set(works.flatMap((w) => keywordsOf(w.id)))];
    const names = [...new Set(works.flatMap((w) => String(w.file_name || "").split(/[|\n\r]+/).map((x) => x.trim()).filter(Boolean)))];
    saveKeywords(main.id, kws);
    db.prepare("UPDATE works SET type=?, url=?, file_name=?, featured=?, event_date=COALESCE(event_date,?) WHERE id=?").run(
      types.join(",") || main.type, firstDisplayableMediaUrl(all) || main.url || null, names.length ? names.join("|") : null,
      works.some((w) => w.featured) ? 1 : 0, (works.find((w) => w.event_date) || {}).event_date || null, main.id);

    // بازدید/لایک/دیدگاه هر پلتفرم جمع می‌شود؛ پخش تلویزیونی منتقل می‌شود
    const pv = new Map(db.prepare("SELECT platform_id,views,likes,comments FROM work_platform_views WHERE work_id=?").all(main.id).map((r) => [r.platform_id, r]));
    for (const w of works.slice(1)) {
      for (const r of db.prepare("SELECT platform_id,views,likes,comments FROM work_platform_views WHERE work_id=?").all(w.id)) {
        const cur = pv.get(r.platform_id);
        if (cur) { cur.views = (cur.views || 0) + (r.views || 0); cur.likes = (cur.likes || 0) + (r.likes || 0); cur.comments = (cur.comments || 0) + (r.comments || 0); }
        else pv.set(r.platform_id, { ...r });
      }
    }
    db.prepare("DELETE FROM work_platform_views WHERE work_id=?").run(main.id);
    const insPv = db.prepare("INSERT INTO work_platform_views (work_id,platform_id,views,likes,comments) VALUES (?,?,?,?,?)");
    pv.forEach((r, platformId) => insPv.run(main.id, platformId, r.views || 0, r.likes || 0, r.comments || 0));
    const haveTv = new Set(db.prepare("SELECT platform_id,date,time FROM tv_broadcasts WHERE work_id=?").all(main.id).map((t) => `${t.platform_id}|${t.date}|${t.time}`));
    const insTv = db.prepare("INSERT INTO tv_broadcasts (work_id,platform_id,date,time) VALUES (?,?,?,?)");
    for (const w of works.slice(1)) {
      for (const t of db.prepare("SELECT platform_id,date,time FROM tv_broadcasts WHERE work_id=?").all(w.id)) {
        const k = `${t.platform_id}|${t.date}|${t.time}`;
        if (!haveTv.has(k)) { haveTv.add(k); insTv.run(main.id, t.platform_id, t.date, t.time); }
      }
    }
    // کپی‌هایی که از یکی از این اثرها ساخته شده بودند، به اثر اصلی وصل شوند (نه به اثرِ حذف‌شده)
    for (const w of works.slice(1)) db.prepare("UPDATE works SET copied_from_work_id=? WHERE copied_from_work_id=?").run(main.id, w.id);
    for (const w of works.slice(1)) db.prepare("DELETE FROM works WHERE id=?").run(w.id);
  })();

  res.json(hydrateWork(db.prepare("SELECT * FROM works WHERE id=?").get(main.id)));
});

/* تطبیق اثرهای اکسل با فایل‌های آپلودشده (نام فایل در اکسل ← فایل) — recon.js */
const recon = require("./recon").create(app, { db, requireAdmin, canSeeProject, requireProjectUnlocked, saveKeywords });

/* similar works: shares >=1 keyword (OR), ranked by shared count —
   scoped to the same template (or, if the work's activity has no template, just that activity) */
app.get("/api/works/:id/similar", (req, res) => {
  const kws = keywordsOf(req.params.id);
  if (!kws.length) return res.json([]);
  const srcWork = db.prepare("SELECT project_id FROM works WHERE id=?").get(req.params.id);
  if (!srcWork) return res.json([]);
  if (!canSeeProject(req, srcWork.project_id)) return res.status(403).json({ error: "دسترسی نداری" });
  const srcProject = db.prepare("SELECT template_id FROM projects WHERE id=?").get(srcWork.project_id);
  const templateId = srcProject?.template_id ?? null;
  const ph = kws.map(() => "?").join(",");

  let sql, args;
  if (templateId) {
    sql = `SELECT w.*, COUNT(*) shared
           FROM works w JOIN work_keywords k ON k.work_id=w.id
           JOIN projects p ON p.id=w.project_id
           WHERE k.text IN (${ph}) AND w.id<>? AND p.template_id=?
           GROUP BY w.id ORDER BY shared DESC, datetime(w.created_at) DESC LIMIT 6`;
    args = [...kws, req.params.id, templateId];
  } else {
    sql = `SELECT w.*, COUNT(*) shared
           FROM works w JOIN work_keywords k ON k.work_id=w.id
           WHERE k.text IN (${ph}) AND w.id<>? AND w.project_id=?
           GROUP BY w.id ORDER BY shared DESC, datetime(w.created_at) DESC LIMIT 6`;
    args = [...kws, req.params.id, srcWork.project_id];
  }
  const rows = db.prepare(sql).all(...args);
  let out = rows.map(hydrateWork);
  if (isRestricted(req.user)) {
    const allowed = visibleProjectIdSet(req.user);
    out = out.filter((w) => allowed.has(w.project_id));
  }
  res.json(out);
});

const PORT = process.env.PORT || 4000;
// HOST: اپ ویندوز فقط روی 127.0.0.1 گوش می‌دهد (از شبکه در دسترس نیست)؛ سرور اصلی بدون HOST مثل قبل
app.listen(PORT, process.env.HOST || undefined, () => console.log(`Madar API on http://localhost:${PORT}`));
store.start();

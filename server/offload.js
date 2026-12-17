// انتقال فایل‌های uploads/ به S3 و خواندن از همان‌جا.
// آدرس‌ها عوض نمی‌شوند (/uploads/…): اگر فایل روی دیسک باشد از دیسک، وگرنه از S3 خوانده می‌شود.
//
// ایمنی:
//  - فایل محلی فقط بعد از آپلود موفق و تأیید حجم روی S3 (HEAD) پاک می‌شود
//  - هر فایل منتقل‌شده قبل از پاک شدن نسخهٔ محلی در جدول s3_objects ثبت می‌شود؛ پس هیچ لحظه‌ای «گم» نیست
//  - اگر S3 در دسترس نبود، فایل روی دیسک می‌ماند و دوباره تلاش می‌شود (صف s3_queue با ری‌استارت هم می‌ماند)
//  - فقط فایل‌های تازه خودکار منتقل می‌شوند؛ فایل‌های قدیمی با scripts/s3-migrate.js
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { pipeline } = require("stream");
const s3 = require("./s3");

const REQUIRED = ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY", "S3_SECRET_KEY"];
const mimeOf = (name) => express.static.mime.lookup(name);

/* نام نسبی امن داخل uploads/: بدون «..»، بدون بخش خالی یا مخفی (پوشه‌های موقت) */
const validRel = (rel) => !!rel && !rel.includes("\\") && !rel.includes("\0") && rel.split("/").every((s) => s && !s.startsWith("."));

function create(UP, db, env = process.env) {
  const offline = env.MADAR_OFFLINE === "1";   // اپ ویندوز هیچ‌وقت به S3 وصل نمی‌شود
  const missing = REQUIRED.filter((k) => !env[k]);
  const enabled = !offline && !missing.length;
  const moveNew = enabled && env.S3_MOVE_NEW !== "0";
  const keepLocal = env.S3_KEEP_LOCAL === "1";
  // آزمایش/انتخاب منبع خواندن: "video" = ویدئوها از S3 خوانده شوند حتی اگر روی دیسک هم باشند؛ "all" = همه. خالی = اول دیسک.
  const readFirst = enabled && ["video", "all"].includes(env.S3_READ_FIRST) ? env.S3_READ_FIRST : "";
  const VIDEO_RE = /\.(mp4|webm|mov|mkv|m4v|avi|ogv)$/i;
  const PINNED_RE = /^_hls\/.+\.m3u8$/;
  const delayMs = (env.S3_MOVE_DELAY_SEC != null && env.S3_MOVE_DELAY_SEC !== "" ? Number(env.S3_MOVE_DELAY_SEC) : 120) * 1000;
  const keyPrefix = env.S3_PREFIX != null ? env.S3_PREFIX.replace(/^\/+/, "") : "uploads/";
  const client = enabled ? s3.create({
    endpoint: env.S3_ENDPOINT, region: env.S3_REGION || "us-east-1", bucket: env.S3_BUCKET,
    accessKey: env.S3_ACCESS_KEY, secretKey: env.S3_SECRET_KEY, pathStyle: env.S3_FORCE_PATH_STYLE !== "0",
  }) : null;
  const TMP = path.join(UP, ".s3tmp");

  if (!offline) {
    db.exec(`CREATE TABLE IF NOT EXISTS s3_objects (rel TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL, uploaded_at TEXT);
             CREATE TABLE IF NOT EXISTS s3_queue (rel TEXT PRIMARY KEY, not_before INTEGER NOT NULL, tries INTEGER DEFAULT 0, error TEXT);`);
  }

  const absOf = (rel) => path.join(UP, ...rel.split("/"));
  const keyOf = (rel) => keyPrefix + rel;
  const localStat = (rel) => { try { const st = fs.statSync(absOf(rel)); return st.isFile() ? st : null; } catch { return null; } };
  const row = (rel) => (enabled ? db.prepare("SELECT * FROM s3_objects WHERE rel=?").get(rel) : undefined);
  const has = (rel) => !!row(rel);
  const exists = (rel) => !!localStat(rel) || has(rel);
  const readsFirst = (rel) => !!readFirst && (readFirst === "all" || VIDEO_RE.test(rel)) && has(rel);
  const statOf = (rel) => {
    const st = localStat(rel);
    if (st) return { size: st.size, mtimeMs: st.mtimeMs };
    const r = row(rel);
    return r ? { size: r.size, mtimeMs: r.mtime } : null;
  };
  // فایل‌های روی S3 زیر یک پوشه (dir با «/» تمام شود)
  const list = (dir) => (enabled
    ? db.prepare("SELECT rel FROM s3_objects WHERE substr(rel, 1, ?) = ?").all(dir.length, dir).map((r) => r.rel)
    : []);

  /* مسیر محلی برای پردازش (ffmpeg): اگر فایل فقط روی S3 است، موقت دانلود می‌شود. بعد از کار release() را صدا بزن. */
  async function acquire(rel) {
    if (localStat(rel)) return { path: absOf(rel), release() {} };
    const r = row(rel);
    if (!r) throw new Error("فایل پیدا نشد: " + rel);
    fs.mkdirSync(TMP, { recursive: true });
    const tmp = path.join(TMP, `${crypto.randomBytes(6).toString("hex")}-${path.basename(rel)}`);
    const release = () => { try { fs.unlinkSync(tmp); } catch {} };
    try {
      await client.download(keyOf(rel), tmp);
      if (fs.statSync(tmp).size !== r.size) throw new Error("دانلود از S3 ناقص است: " + rel);
    } catch (e) { release(); throw e; }
    return { path: tmp, release };
  }

  function pruneDirs(dir) {
    while (dir.startsWith(UP + path.sep)) {
      try { fs.rmdirSync(dir); } catch { return; }   // فقط پوشهٔ خالی
      dir = path.dirname(dir);
    }
  }

  /* یک فایل محلی → S3 (و اگر keep نبود، پاک کردن از دیسک). تعداد بایت را برمی‌گرداند. */
  async function offload(rel, { keep = keepLocal } = {}) {
    if (!enabled) throw new Error("S3 تنظیم نشده");
    const st = localStat(rel);
    if (!st) return 0;
    const known = row(rel);
    let remote = known && known.size === st.size ? await client.head(keyOf(rel)) : null;
    if (!remote || remote.size !== st.size) {
      await client.put(keyOf(rel), absOf(rel), mimeOf(rel));
      remote = await client.head(keyOf(rel));
      if (!remote || remote.size !== st.size) throw new Error(`حجم روی S3 با فایل یکی نیست (${remote ? remote.size : "نبود"}/${st.size})`);
    }
    db.prepare("INSERT OR REPLACE INTO s3_objects (rel,size,mtime,uploaded_at) VALUES (?,?,?,?)")
      .run(rel, st.size, Math.floor(st.mtimeMs), new Date().toISOString());
    if (/^_hls\/.+\/s000[0-3]\.ts$/.test(rel)) client.get(keyOf(rel), {}).then((r) => r.resume(), () => {});   // اولین تکه‌ها را یک‌بار بخوان تا اولین بازدیدکننده معطل نشود
    if (!keep && !PINNED_RE.test(rel)) {   // فهرست‌های HLS (.m3u8) کوچک‌اند؛ روی دیسک می‌مانند تا شروع پخش از S3 معطل نشود
      const now = localStat(rel);
      if (now && now.size === st.size && now.mtimeMs === st.mtimeMs) {   // در این فاصله عوض نشده باشد
        fs.unlinkSync(absOf(rel));
        pruneDirs(path.dirname(absOf(rel)));
      }
    }
    return st.size;
  }

  /* برگرداندن یک فایل از S3 به دیسک (نسخهٔ S3 می‌ماند) */
  async function restore(rel) {
    const r = row(rel);
    if (!r || localStat(rel)) return 0;
    const src = await acquire(rel);
    fs.mkdirSync(path.dirname(absOf(rel)), { recursive: true });
    fs.renameSync(src.path, absOf(rel));
    fs.utimesSync(absOf(rel), new Date(), new Date(r.mtime));
    return r.size;
  }

  /* ---------- صف فایل‌های تازه ---------- */
  let busy = false, started = false;
  function enqueue(rel, { delay = delayMs } = {}) {
    if (!moveNew || !validRel(rel)) return false;
    db.prepare("INSERT OR REPLACE INTO s3_queue (rel,not_before,tries,error) VALUES (?,?,0,NULL)").run(rel, Date.now() + delay);
    if (started) setTimeout(pump, delay + 50).unref();
    return true;
  }
  /* همهٔ فایل‌های یک پوشه (خروجی HLS) */
  function enqueueTree(dirRel) {
    if (!moveNew) return;
    let entries = [];
    try { entries = fs.readdirSync(absOf(dirRel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) (e.isDirectory() ? enqueueTree : enqueue)(`${dirRel}/${e.name}`);
  }
  async function move(job) {
    try {
      await offload(job.rel);
      db.prepare("DELETE FROM s3_queue WHERE rel=?").run(job.rel);
    } catch (e) {
      const tries = job.tries + 1;
      const wait = Math.min(60, 2 ** tries) * 60e3;
      db.prepare("UPDATE s3_queue SET tries=?, not_before=?, error=? WHERE rel=?")
        .run(tries, Date.now() + wait, String(e.message || e).slice(0, 300), job.rel);
      console.warn(`[s3] ${job.rel}: ${e.message} — تلاش دوباره ${wait / 60e3} دقیقهٔ دیگر`);
    }
  }
  async function pump() {
    if (busy || !moveNew) return;
    busy = true;
    try {
      for (;;) {
        const jobs = db.prepare("SELECT * FROM s3_queue WHERE not_before<=? ORDER BY not_before LIMIT 4").all(Date.now());
        if (!jobs.length) break;
        await Promise.all(jobs.map(move));
      }
    } catch (e) { console.error("[s3]", e); }
    finally { busy = false; }
  }
  /* فقط سرور صدا می‌زند (اسکریپت انتقال صف را اجرا نمی‌کند) */
  function start() {
    if (!enabled) {
      if (!offline && missing.length < REQUIRED.length) console.warn("[s3] تنظیمات ناقص است، S3 خاموش ماند. کم است: " + missing.join(", "));
      return;
    }
    started = true;
    try {   // باقی‌ماندهٔ دانلودهای موقت قبلی
      for (const f of fs.readdirSync(TMP)) {
        const p = path.join(TMP, f);
        if (Date.now() - fs.statSync(p).mtimeMs > 6 * 3600e3) fs.unlinkSync(p);
      }
    } catch {}
    setInterval(pump, 30e3).unref();
    setTimeout(pump, 5e3).unref();
    console.log(`[s3] روشن: ${env.S3_BUCKET}${moveNew ? "" : " (انتقال فایل‌های تازه خاموش)"}`);
  }

  /* پاسخ دادن به یک درخواست از روی S3 (با Range برای جلو/عقب بردن ویدئو).
     اگر فایل روی S3 نیست false برمی‌گرداند و هیچ چیزی نمی‌نویسد. */
  function serve(rel, req, res, { cacheControl = "public, max-age=2592000", validators = true } = {}) {
    const r = validRel(rel) ? row(rel) : null;
    if (!r) return false;
    const etag = `"${r.size.toString(16)}-${r.mtime.toString(16)}"`;
    const modified = new Date(r.mtime).toUTCString();
    res.setHeader("Content-Type", mimeOf(rel));
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("X-Storage", "s3");   // برای آزمایش: در DevTools معلوم است فایل از کجا آمده
    res.setHeader("Cache-Control", cacheControl);
    res.setHeader("Content-Disposition", "inline");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (validators) {
      res.setHeader("ETag", etag);
      res.setHeader("Last-Modified", modified);
      if (req.headers["if-none-match"] === etag) { res.statusCode = 304; res.end(); return true; }
    }
    if (req.method === "HEAD") { res.setHeader("Content-Length", r.size); res.end(); return true; }

    let range = /^bytes=(\d+-\d*|-\d+)$/.test(req.headers.range || "") ? req.headers.range : undefined;
    // «N بایت آخر» را خودمان به بازهٔ دقیق تبدیل می‌کنیم (همهٔ سرویس‌ها درست پیاده‌اش نکرده‌اند)
    const suffix = /^bytes=-(\d+)$/.exec(range || "");
    if (suffix) range = Number(suffix[1]) > 0 && r.size > 0 ? `bytes=${Math.max(0, r.size - Number(suffix[1]))}-${r.size - 1}` : undefined;
    const ifRange = req.headers["if-range"];
    if (ifRange && ifRange !== etag && ifRange !== modified) range = undefined;

    const abort = new AbortController();
    res.on("close", () => { if (!res.writableFinished) abort.abort(); });
    const refuse = (status) => {
      if (res.headersSent) return res.destroy();
      for (const h of ["Content-Type", "ETag", "Last-Modified", "Content-Disposition"]) res.removeHeader(h);
      res.setHeader("Cache-Control", "no-store");
      res.statusCode = status;
      res.end();
    };
    client.get(keyOf(rel), { range, signal: abort.signal, keepTimeout: false }).then((up) => {
      if (up.statusCode === 416) { up.resume(); res.setHeader("Content-Range", `bytes */${r.size}`); return refuse(416); }
      if (up.statusCode !== 200 && up.statusCode !== 206) {
        up.resume();
        console.warn(`[s3] خواندن ${rel}: HTTP ${up.statusCode}`);
        return refuse(up.statusCode === 404 ? 404 : 502);
      }
      res.statusCode = up.statusCode;
      for (const h of ["content-length", "content-range"]) if (up.headers[h]) res.setHeader(h, up.headers[h]);
      pipeline(up, res, () => {});
    }).catch((e) => {
      if (abort.signal.aborted) return;
      console.warn(`[s3] خواندن ${rel}: ${e.message}`);
      refuse(502);
    });
    return true;
  }

  const status = () => ({
    enabled, moveNew, keepLocal, readFirst, missing: enabled ? [] : missing,
    objects: offline ? 0 : db.prepare("SELECT COUNT(*) c, COALESCE(SUM(size),0) bytes FROM s3_objects").get(),
    queue: offline ? 0 : db.prepare("SELECT COUNT(*) c FROM s3_queue").get().c,
    errors: offline ? [] : db.prepare("SELECT rel, tries, error FROM s3_queue WHERE error IS NOT NULL ORDER BY not_before DESC LIMIT 20").all(),
  });

  return {
    enabled, missing, client, keyOf, has, exists, readsFirst, statOf, list, acquire, offload, restore,
    enqueue, enqueueTree, start, serve, status,
  };
}

module.exports = { create, validRel };

// نسخهٔ سبک تیزر فعالیت‌ها — فقط برای پیش‌نمایش روی صفحهٔ تمپلیت (کارت‌ها و پرده‌ها).
// فایل اصلی تیزر ۱۰۰ تا ۳۰۰ مگابایت است؛ روی صفحهٔ تمپلیت ده‌ها تیزر کنار هم هستند و فقط یک قاب کوچک می‌خواهند.
// صفحهٔ خودِ فعالیت همچنان فایل اصلی را پخش می‌کند.
//
// ایمنی:
//  - فایل اصلی هرگز تغییر نمی‌کند؛ خروجی فقط در uploads/_preview/<نام-فایل>.mp4 ساخته می‌شود
//  - خروجی اول در فایل موقت ساخته و بعد rename می‌شود — نیمه‌کاره هیچ‌وقت سرو نمی‌شود
//  - یک کار هم‌زمان با اولویت پایین (nice)؛ اگر فضای خالی دیسک کم باشد (< TEASER_PREVIEW_MIN_FREE_GB، پیش‌فرض ۳) ساخته نمی‌شود
//  - اگر ffmpeg نبود یا خطا شد، چیزی ساخته نمی‌شود و همان فایل اصلی پخش می‌شود
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { findFfmpeg, VID_EXT } = require("./thumbs");

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const MIN_FREE = (Number(process.env.TEASER_PREVIEW_MIN_FREE_GB) || 3) * 1024 ** 3;

function create(UP, db, store) {
  const DIR = path.join(UP, "_preview");
  const queue = [];
  const failed = new Set();
  let running = null;

  const fileOf = (url) => {
    const m = /^\/uploads\/([^/?#]+)$/.exec(String(url || ""));
    if (!m || !NAME_RE.test(m[1])) return null;
    const ext = m[1].split(".").pop().toLowerCase();
    return VID_EXT.has(ext) ? m[1] : null;
  };
  const outOf = (file) => path.join(DIR, file + ".mp4");

  // آدرس نسخهٔ سبک، فقط اگر ساخته شده باشد
  function urlFor(url) {
    const f = fileOf(url);
    if (!f) return null;
    const url_ = `/uploads/_preview/${f}.mp4`;
    try { if (fs.statSync(outOf(f)).size > 0) return url_; } catch { /* شاید روی S3 */ }
    return store.has(`_preview/${f}.mp4`) ? url_ : null;
  }

  function freeBytes() {
    try { const s = fs.statfsSync(UP); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; }
  }

  async function run(file) {
    if (!store.exists(file)) return false;
    let source;
    try { source = await store.acquire(file); }
    catch (e) { console.warn("[teaser-preview]", e.message); return false; }
    try {
      const ok = await encode(file, source.path);
      if (ok) store.enqueue(`_preview/${file}.mp4`);
      return ok;
    } finally { source.release(); }
  }

  function encode(file, src) {
    return new Promise((resolve) => {
      fs.mkdirSync(DIR, { recursive: true });
      const tmp = path.join(DIR, `.tmp-${process.pid}-${file}.mp4`);
      const vf = "scale=w='if(gt(iw,ih),-2,min(540,iw))':h='if(gt(iw,ih),min(540,ih),-2)',format=yuv420p";
      const args = ["-y", "-hide_banner", "-loglevel", "error", "-i", src, "-vf", vf,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "29", "-maxrate", "1000k", "-bufsize", "2000k",
        "-c:a", "aac", "-b:a", "64k", "-ac", "2", "-movflags", "+faststart", "-max_muxing_queue_size", "1024", "-f", "mp4", tmp];
      const ff = findFfmpeg();
      const p = process.platform === "win32" ? spawn(ff, args, { stdio: "ignore", windowsHide: true }) : spawn("nice", ["-n", "15", ff, ...args], { stdio: "ignore" });
      const kill = setTimeout(() => { try { p.kill("SIGKILL"); } catch {} }, 15 * 60 * 1000);
      p.on("error", () => { clearTimeout(kill); try { fs.unlinkSync(tmp); } catch {} resolve(false); });
      p.on("close", (code) => {
        clearTimeout(kill);
        let ok = false;
        try {
          if (code === 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 0) { fs.renameSync(tmp, outOf(file)); ok = true; }
          else fs.unlinkSync(tmp);
        } catch {}
        resolve(ok);
      });
    });
  }

  async function pump() {
    if (running) return;
    while (queue.length) {
      const file = queue.shift();
      if (urlFor("/uploads/" + file)) continue;
      if (freeBytes() < MIN_FREE) { console.warn("[teaser-preview] فضای دیسک کم است؛ ساخته نشد"); queue.length = 0; break; }
      running = file;
      const t0 = Date.now();
      const ok = await run(file);
      running = null;
      if (ok) console.log(`[teaser-preview] ${file} (${Math.round((Date.now() - t0) / 1000)}s)`);
      else { failed.add(file); console.warn(`[teaser-preview] ناموفق: ${file}`); }
    }
  }

  function enqueue(url) {
    const f = fileOf(url);
    if (!f || failed.has(f) || queue.includes(f) || running === f || urlFor(url)) return false;
    queue.push(f);
    setImmediate(() => { pump().catch((e) => console.error("[teaser-preview]", e)); });
    return true;
  }

  function backfill() {
    let n = 0;
    db.prepare("SELECT DISTINCT teaser_url AS url FROM projects WHERE teaser_url LIKE '/uploads/%'").all().forEach((r) => { if (enqueue(r.url)) n++; });
    return n;
  }

  const status = () => ({ queue: queue.length, running, failed: failed.size });
  return { DIR, urlFor, enqueue, backfill, status };
}

module.exports = { create };

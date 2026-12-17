// پخش تکه‌تکه (HLS) با چند کیفیت برای ویدئوهای آپلودی — مثل یوتیوب.
// هر ویدئو یک بار به H.264 در چند کیفیت (۱۰۸۰/۷۲۰/۴۸۰؛ فقط کیفیت‌هایی که از خودِ فایل بالاتر نیستند)
// و تکه‌های ۴ ثانیه‌ای تبدیل می‌شود. پخش‌کننده با کیفیت پایین سریع شروع می‌کند و بسته به سرعت
// اینترنت بالا/پایین می‌رود؛ کاربر هم می‌تواند دستی کیفیت را انتخاب کند.
// (۶۰٪ ویدئوهای فعلی HEVC هستند که در خیلی از مرورگرها پخش نمی‌شوند؛ خروجی H.264 همه‌جا پخش می‌شود.)
//
// ایمنی:
//  - فایل اصلی هرگز تغییر نمی‌کند یا پاک نمی‌شود؛ خروجی فقط در uploads/_hls/<نام-فایل>/ ساخته می‌شود
//  - خروجی اول در پوشهٔ موقت ساخته و بعد با یک rename نهایی می‌شود — نیمه‌کاره هیچ‌وقت سرو نمی‌شود
//  - یک کار هم‌زمان (HLS_CONCURRENCY)، با اولویت پایین (nice) تا سایت کند نشود
//  - اگر فضای خالی دیسک کمتر از HLS_MIN_FREE_GB (پیش‌فرض ۱۰) شود، صف خودش متوقف می‌شود
//  - هر فایل حداکثر ۲ بار تلاش می‌شود؛ اگر ffmpeg نبود، همه‌چیز بی‌صدا غیرفعال است و فایل اصلی پخش می‌شود
//  - «بازهٔ ساعت مجاز» (به وقت پاریس، با ساعت تابستانی/زمستانی؛ از تنظیمات): ویدئوهای قدیمی فقط در این بازه تبدیل می‌شوند؛
//    ویدئوی تازه‌آپلودشده همیشه همان موقع. کاری که شروع شده تا آخر می‌رود، حتی اگر بازه تمام شود.
const fs = require("fs");
const path = require("path");
const { spawn, execFile } = require("child_process");
const { findFfmpeg, VID_EXT } = require("./thumbs");

// سقف بیت‌ریت هر کیفیت (کیلوبیت) — بر اساس آزمایش روی ویدئوهای واقعی سرور: بیشتر آن‌ها HEVC
// فشرده (~۱ Mbps) هستند، پس این سقف‌ها کیفیت را حفظ می‌کنند و حجم کل را معقول نگه می‌دارند (~۳٫۷ Mbps برای هر سه).
const LADDER = [
  { h: 1080, maxrate: 2500 },
  { h: 720,  maxrate: 1400 },
  { h: 480,  maxrate: 700 },
];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const MAX_TRIES = 2;
const DEFAULT_WINDOW = { start: "18:30", end: "04:00" };
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutesOf = (hhmm) => { const m = HHMM.exec(hhmm || ""); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const WINDOW_TZ = process.env.HLS_WINDOW_TZ || "Europe/Paris";
const tzFmt = new Intl.DateTimeFormat("en-GB", { timeZone: WINDOW_TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const tzNow = () => minutesOf(tzFmt.format(new Date()));
// [start, end) in minutes; a window may cross midnight (18:30 → 04:00); start == end means "all day"
function inWindow(w, m = tzNow()) {
  const s = minutesOf(w.start), e = minutesOf(w.end);
  if (s == null || e == null || s === e) return true;
  return s < e ? m >= s && m < e : m >= s || m < e;
}

const ORIGINAL_DATA_ID = "com.vivide.original";

function create(UP, db, store) {
  const DIR = path.join(UP, "_hls");
  const MAX = Math.max(1, Number(process.env.HLS_CONCURRENCY) || 1);
  const MIN_FREE = (Number(process.env.HLS_MIN_FREE_GB) || 10) * 1e9;
  const enabled = process.env.HLS_ENABLED !== "0";
  let FFMPEG = findFfmpeg();
  let available = null;

  db.exec(`CREATE TABLE IF NOT EXISTS hls_jobs (
    file TEXT PRIMARY KEY,
    status TEXT NOT NULL,          -- queued | running | done | failed
    rungs TEXT,                    -- e.g. "1080,720,480"
    error TEXT,
    tries INTEGER DEFAULT 0,
    duration REAL,
    took REAL,
    updated_at TEXT
  )`);
  try { fs.mkdirSync(DIR, { recursive: true }); } catch {}

  // what is already converted (a finished folder always has master.m3u8)
  const done = new Set();
  try {
    for (const name of fs.readdirSync(DIR)) {
      if (name.startsWith(".")) {   // leftovers of an interrupted job
        try { fs.rmSync(path.join(DIR, name), { recursive: true, force: true }); } catch {}
        continue;
      }
      if (fs.existsSync(path.join(DIR, name, "master.m3u8"))) done.add(name);
    }
  } catch {}
  // converted folders that were moved to S3
  for (const rel of store.list("_hls/")) {
    const m = /^_hls\/([^/]+)\/master\.m3u8$/.exec(rel);
    if (m) done.add(m[1]);
  }
  // a job that was running when the server stopped goes back into the queue
  db.prepare("UPDATE hls_jobs SET status='queued' WHERE status='running'").run();

  const now = () => new Date().toISOString();
  const setJob = (file, fields) => {
    const cur = db.prepare("SELECT * FROM hls_jobs WHERE file=?").get(file);
    const row = { file, status: "queued", rungs: null, error: null, tries: 0, duration: null, took: null, ...(cur || {}), ...fields, updated_at: now() };
    db.prepare(`INSERT INTO hls_jobs (file,status,rungs,error,tries,duration,took,updated_at) VALUES (@file,@status,@rungs,@error,@tries,@duration,@took,@updated_at)
                ON CONFLICT(file) DO UPDATE SET status=@status,rungs=@rungs,error=@error,tries=@tries,duration=@duration,took=@took,updated_at=@updated_at`).run(row);
  };

  /* "/uploads/<name>" of a video → name, else null */
  function fileOf(url) {
    const m = /^\/uploads\/([^/?#]+)$/.exec(String(url || ""));
    if (!m) return null;
    const file = m[1];
    if (!NAME_RE.test(file) || file.includes("..")) return null;
    return VID_EXT.has(file.toLowerCase().split(".").pop()) ? file : null;
  }
  // converted = remembered as done AND its playlist is still on disk (folders removed by hand are noticed)
  function isDone(file) {
    if (!done.has(file)) return false;
    if (fs.existsSync(path.join(DIR, file, "master.m3u8")) || store.has(`_hls/${file}/master.m3u8`)) return true;
    done.delete(file);
    return false;
  }
  /* address of the converted version, or null when it isn't ready (the original is played then) */
  function urlFor(url) {
    const file = fileOf(url);
    return file && isDone(file) ? `/uploads/_hls/${file}/master.m3u8` : null;
  }

  const probe = () => new Promise((resolve) => {
    if (available !== null) return resolve(available);
    FFMPEG = findFfmpeg();
    execFile(FFMPEG, ["-version"], { timeout: 8000, windowsHide: true }, (err) => { available = !err; resolve(available); });
  });

  function info(src) {
    return new Promise((resolve) => {
      execFile(FFMPEG, ["-hide_banner", "-i", src], { timeout: 30000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (_e, _so, se) => {
        const e = String(se || "");
        const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(e);
        const v = /Video: (\w+)[^\n]*?, (\d{2,5})x(\d{2,5})/.exec(e);
        if (!v) return resolve(null);
        let w = +v[2], h = +v[3];
        const rot = /rotate\s*:\s*(-?\d+)|rotation of (-?[\d.]+)/.exec(e);
        if (rot && Math.abs(Math.round(Number(rot[1] ?? rot[2]))) % 180 === 90) [w, h] = [h, w];
        resolve({ w, h, audio: /Audio:/.test(e), duration: d ? (+d[1]) * 3600 + (+d[2]) * 60 + parseFloat(d[3]) : 0 });
      });
    });
  }

  const even = (x) => Math.max(2, Math.round(x / 2) * 2);

  /* one ffmpeg process decodes the source once and writes one HLS output per quality.
     (the multi-variant "var_stream_map" mode is avoided on purpose: the server's ffmpeg build crashes on it;
      the master playlist is written by writeMaster() instead, from the real segment sizes) */
  function args(src, inf, out) {
    const short = Math.min(inf.w, inf.h);
    let rungs = LADDER.filter((r) => r.h <= short);
    if (!rungs.length) rungs = [{ h: even(short / 2), maxrate: 600 }];
    const portrait = inf.h > inf.w;
    const n = rungs.length;
    const fc = `[0:v]split=${n}${rungs.map((_, i) => `[v${i}]`).join("")};` +
      rungs.map((r, i) => `[v${i}]scale=${portrait ? `${r.h}:-2` : `-2:${r.h}`},format=yuv420p[o${i}]`).join(";");
    const a = ["-hide_banner", "-loglevel", "error", "-y", "-i", src, "-filter_complex", fc];
    rungs.forEach((r, i) => {
      a.push("-map", `[o${i}]`);
      if (inf.audio) a.push("-map", "0:a:0", "-c:a", "aac", "-b:a", "128k", "-ac", "2");
      a.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-profile:v", "high",
        "-maxrate", `${r.maxrate}k`, "-bufsize", `${r.maxrate * 2}k`,
        "-force_key_frames", "expr:gte(t,n_forced*4)", "-sc_threshold", "0",
        "-f", "hls", "-hls_time", "4", "-hls_playlist_type", "vod", "-hls_flags", "independent_segments",
        "-hls_segment_filename", path.join(out, String(i), "s%04d.ts"), path.join(out, String(i), "index.m3u8"));
    });
    return { a, rungs: rungs.map((r) => r.h), portrait };
  }

  /* master.m3u8: one line per quality with its real peak/average bitrate (from the segments) and size */
  function writeMaster(out, inf, rungs, portrait) {
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-INDEPENDENT-SEGMENTS"];
    // ابعاد فایل اصلی (که همیشه می‌ماند و بالاتر از همهٔ پله‌هاست) تا پخش‌کننده بداند گزینهٔ «اصلی» چه کیفیتی دارد
    lines.push(`#EXT-X-SESSION-DATA:DATA-ID="${ORIGINAL_DATA_ID}",VALUE="${inf.w}x${inf.h}"`);
    rungs.forEach((h, i) => {
      const dir = path.join(out, String(i));
      const pl = fs.readFileSync(path.join(dir, "index.m3u8"), "utf8");
      const durs = [...pl.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => parseFloat(m[1]));
      const segs = [...pl.matchAll(/^(s\d+\.ts)$/gm)].map((m) => m[1]);
      const sizes = segs.map((s) => fs.statSync(path.join(dir, s)).size);
      let peak = 0, total = 0, secs = 0;
      sizes.forEach((sz, k) => { const d = durs[k] || 0; if (d > 0) peak = Math.max(peak, Math.round(sz * 8 / d)); total += sz; secs += d; });
      const avg = Math.round(total * 8 / Math.max(0.1, secs));
      const W = portrait ? h : even(h * inf.w / inf.h);
      const H = portrait ? even(h * inf.h / inf.w) : h;
      const codecs = inf.audio ? "avc1.640028,mp4a.40.2" : "avc1.640028";
      lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${peak || avg},AVERAGE-BANDWIDTH=${avg},RESOLUTION=${W}x${H},CODECS="${codecs}"`, `${i}/index.m3u8`);
    });
    fs.writeFileSync(path.join(out, "master.m3u8"), lines.join("\n") + "\n");
  }

  function freeBytes() {
    try { const s = fs.statfsSync(DIR); return s.bavail * s.bsize; } catch { return Infinity; }
  }

  const urgent = [];    // new uploads — converted right away, any time of day
  const backlog = [];   // existing videos — only inside the allowed hours
  const queued = new Set();
  let running = 0;
  let current = null;
  let pausedForDisk = false;

  const getSetting = (k) => { const r = db.prepare("SELECT value FROM settings WHERE key=?").get(k); return r ? r.value : null; };
  function windowOf() {
    const start = getSetting("hls_window_start"), end = getSetting("hls_window_end");
    return { start: HHMM.test(start || "") ? start : DEFAULT_WINDOW.start, end: HHMM.test(end || "") ? end : DEFAULT_WINDOW.end };
  }
  function setWindow(start, end) {
    if (!HHMM.test(start || "") || !HHMM.test(end || "")) throw new Error("ساعت باید به شکل ۲۴ساعته مثل 18:30 باشد");
    const set = db.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)");
    set.run("hls_window_start", start); set.run("hls_window_end", end);
    setImmediate(pump);
    return windowOf();
  }
  // outside the window the backlog waits; check once a minute whether the window has opened
  setInterval(() => { if (backlog.length && !running) pump(); }, 60e3).unref();

  async function convert(file) {
    if (!store.exists(file)) { setJob(file, { status: "failed", error: "فایل اصلی پیدا نشد", tries: MAX_TRIES }); return; }
    const source = await store.acquire(file);   // اگر روی S3 است، موقت دانلود می‌شود
    try { await convertFrom(file, source.path); } finally { source.release(); }
  }

  async function convertFrom(file, src) {
    const inf = await info(src);
    if (!inf) { setJob(file, { status: "failed", error: "ویدئو خوانده نشد", tries: MAX_TRIES }); return; }
    const tmp = path.join(DIR, `.tmp-${file}-${process.pid}`);
    fs.rmSync(tmp, { recursive: true, force: true });
    const { a, rungs, portrait } = args(src, inf, tmp);
    rungs.forEach((_, i) => fs.mkdirSync(path.join(tmp, String(i)), { recursive: true }));
    const prev = db.prepare("SELECT tries FROM hls_jobs WHERE file=?").get(file);
    setJob(file, { status: "running", rungs: rungs.join(","), duration: inf.duration, error: null, tries: (prev?.tries || 0) + 1 });
    current = { file, started: Date.now(), duration: inf.duration };
    const t0 = Date.now();
    const limitMs = Math.max(10 * 60e3, inf.duration * 6e3);   // generous: 6× realtime, at least 10 minutes
    const ok = await new Promise((resolve) => {
      const nice = process.platform !== "win32";
      const p = nice ? spawn("nice", ["-n", "15", FFMPEG, ...a], { stdio: ["ignore", "ignore", "pipe"] })
                     : spawn(FFMPEG, a, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
      let err = "";
      p.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
      const timer = setTimeout(() => { err += " [timeout]"; p.kill("SIGKILL"); }, limitMs);
      p.on("error", (e) => { clearTimeout(timer); resolve({ ok: false, err: String(e.message || e) }); });
      p.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) return resolve({ ok: false, err: `${err} [exit ${code}]` });
        try { writeMaster(tmp, inf, rungs, portrait); resolve({ ok: true }); }
        catch (e) { resolve({ ok: false, err: "master: " + (e && e.message || e) }); }
      });
    });
    current = null;
    const took = (Date.now() - t0) / 1000;
    if (ok.ok) {
      const final = path.join(DIR, file);
      fs.rmSync(final, { recursive: true, force: true });
      fs.renameSync(tmp, final);
      done.add(file);
      store.enqueueTree(`_hls/${file}`);
      setJob(file, { status: "done", took, error: null });
    } else {
      fs.rmSync(tmp, { recursive: true, force: true });
      setJob(file, { status: "failed", took, error: String(ok.err || "خطای ناشناخته").trim().slice(-500) });
    }
  }

  const nextFile = () => (urgent.length ? urgent.shift() : (backlog.length && inWindow(windowOf()) ? backlog.shift() : null));
  const hasWork = () => urgent.length > 0 || (backlog.length > 0 && inWindow(windowOf()));

  async function pump() {
    if (!enabled) return;
    while (running < MAX && hasWork()) {
      if (freeBytes() < MIN_FREE) {
        if (!pausedForDisk) console.warn("[hls] کمبود فضای دیسک — صف تبدیل متوقف شد");
        pausedForDisk = true;
        setTimeout(pump, 10 * 60e3);   // check again in 10 minutes
        return;
      }
      pausedForDisk = false;
      if (!(await probe())) return;
      const file = nextFile();
      if (!file) return;
      running++;
      convert(file)
        .catch((e) => setJob(file, { status: "failed", error: String(e && e.message || e).slice(0, 500) }))
        .finally(() => { running--; queued.delete(file); pump(); });
    }
  }

  /* add one video to the queue (new uploads go to the front so they're ready quickly) */
  function enqueue(url, { front = false } = {}) {
    const file = fileOf(url);
    if (!enabled || !file || isDone(file) || queued.has(file)) return false;
    if (!store.exists(file)) return false;
    const j = db.prepare("SELECT status, tries FROM hls_jobs WHERE file=?").get(file);
    if (j && j.status === "failed" && j.tries >= MAX_TRIES) return false;
    queued.add(file);
    if (front) urgent.push(file); else backlog.push(file);
    if (!j || j.status !== "queued") setJob(file, { status: "queued" });
    setImmediate(pump);
    return true;
  }

  /* every video the archive uses (works, album files, teasers) that isn't converted yet */
  function backfill() {
    const urls = new Set();
    db.prepare("SELECT url FROM works WHERE url LIKE '/uploads/%'").all().forEach((r) => urls.add(r.url));
    db.prepare("SELECT url FROM work_media WHERE url LIKE '/uploads/%'").all().forEach((r) => urls.add(r.url));
    db.prepare("SELECT teaser_url AS url FROM projects WHERE teaser_url LIKE '/uploads/%'").all().forEach((r) => urls.add(r.url));
    let n = 0;
    // teasers first (they play on every activity page), then the rest
    const teasers = new Set(db.prepare("SELECT teaser_url AS url FROM projects WHERE teaser_url LIKE '/uploads/%'").all().map((r) => r.url));
    [...teasers, ...[...urls].filter((u) => !teasers.has(u))].forEach((u) => { if (enqueue(u)) n++; });
    return n;
  }

  function status() {
    const rows = db.prepare("SELECT status, COUNT(*) c FROM hls_jobs GROUP BY status").all();
    const counts = Object.fromEntries(rows.map((r) => [r.status, r.c]));
    const failed = db.prepare("SELECT file, error, tries FROM hls_jobs WHERE status='failed' ORDER BY updated_at DESC LIMIT 20").all();
    const win = windowOf();
    return {
      window: { ...win, open: inWindow(win), tz: WINDOW_TZ, now: tzFmt.format(new Date()) }, waiting: backlog.length > 0 && !inWindow(win) && !urgent.length,
      enabled, ffmpeg: available, ready: done.size, queue: urgent.length + backlog.length, running: current
        ? { file: current.file, seconds: Math.round((Date.now() - current.started) / 1000), duration: Math.round(current.duration) } : null,
      pausedForDisk, freeGB: Math.round(freeBytes() / 1e9), counts, failed,
    };
  }

  return { urlFor, fileOf, enqueue, backfill, status, setWindow, DIR };
}

module.exports = { create, inWindow };

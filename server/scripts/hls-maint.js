// نگهداری نسخه‌های HLS که قبلاً ساخته شده‌اند (یک‌بار مصرف / هر وقت لازم شد).
//
//   bash hls-maint.sh --tag    ابعاد فایل اصلی را داخل master.m3u8 هر ویدئو می‌نویسد (برای گزینهٔ «اصلی» پخش‌کننده)
//   bash hls-maint.sh --pin    همهٔ فهرست‌های HLS (.m3u8) را از S3 روی دیسک می‌آورد تا شروع پخش معطل S3 نشود
//   bash hls-maint.sh --warm   اولین تکه‌های هر ویدئو را یک‌بار از S3 می‌خواند (اولین خواندنِ هر فایل در ParsPack ۱ تا ۳ ثانیه است)
//   --dry-run                  فقط می‌گوید چند مورد را عوض می‌کند
//
// چیزی از فایل‌های اصلی یا تکه‌های ویدئو عوض نمی‌شود. هر وقت قطع شد دوباره اجرا کنید.
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

process.chdir(path.join(__dirname, ".."));
require("../env");
const db = require("../db");
const { findFfmpeg } = require("../thumbs");

const args = new Set(process.argv.slice(2));
const UP = path.resolve(process.env.UPLOADS_DIR || path.join(__dirname, "..", "..", "uploads"));
const DRY = args.has("--dry-run");
const CONC = Math.max(1, Number(process.env.HLS_MAINT_CONCURRENCY) || 4);
const WARM_N = Math.max(2, Number([...args].map((a) => /^--warm=(\d+)$/.exec(a)).find(Boolean)?.[1]) || 2);   // --warm=3 → سه تکهٔ اول هر پله
const SID = "com.vivide.original";

async function pool(list, label, work) {
  let next = 0, done = 0, failed = 0, last = 0;
  const worker = async () => {
    while (next < list.length) {
      const it = list[next++];
      try { await work(it); } catch (e) { failed++; if (failed <= 5) console.warn("  ✗", it, e.message); }
      done++;
      if (Date.now() - last > 3000 || done === list.length) { last = Date.now(); console.log(`  ${label} ${done}/${list.length} — ناموفق: ${failed}`); }
    }
  };
  await Promise.all(Array.from({ length: CONC }, worker));
  return { done, failed };
}

function dimsOf(ffmpeg, src) {
  return new Promise((resolve) => {
    execFile(ffmpeg, ["-hide_banner", "-i", src], { timeout: 60000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (_e, _o, se) => {
      const e = String(se || "");
      const v = /Video: (\w+)[^\n]*?, (\d{2,5})x(\d{2,5})/.exec(e);
      if (!v) return resolve(null);
      let w = +v[2], h = +v[3];
      const rot = /rotate\s*:\s*(-?\d+)|rotation of (-?[\d.]+)/.exec(e);
      if (rot && Math.abs(Math.round(Number(rot[1] ?? rot[2]))) % 180 === 90) [w, h] = [h, w];
      resolve({ w, h });
    });
  });
}

async function tag(store) {
  const ffmpeg = findFfmpeg();
  const masters = db.prepare("SELECT rel FROM s3_objects WHERE rel LIKE '\\_hls/%/master.m3u8' ESCAPE '\\'").all().map((r) => r.rel);
  const onDisk = path.join(UP, "_hls");
  try { for (const d of fs.readdirSync(onDisk)) { const rel = `_hls/${d}/master.m3u8`; if (!masters.includes(rel) && fs.existsSync(path.join(UP, rel))) masters.push(rel); } } catch {}
  console.log(`${masters.length} فهرست اصلی (master) پیدا شد`);
  let patched = 0, already = 0, noSrc = 0;
  const r = await pool(masters, "برچسب", async (rel) => {
    const file = rel.split("/")[1];
    const mp = path.join(UP, rel);
    let text;
    if (fs.existsSync(mp)) text = fs.readFileSync(mp, "utf8");
    else { const a = await store.acquire(rel); try { text = fs.readFileSync(a.path, "utf8"); } finally { a.release(); } }
    if (text.includes(SID)) { already++; return; }
    if (!store.exists(file)) { noSrc++; throw new Error("فایل اصلی پیدا نشد"); }
    if (DRY) { patched++; return; }
    const src = await store.acquire(file);
    let d;
    try { d = await dimsOf(ffmpeg, src.path); } finally { src.release(); }
    if (!d) throw new Error("ابعاد ویدئو خوانده نشد");
    const lines = text.split(/\r?\n/).filter((l, i, a) => !(l === "" && i === a.length - 1));
    const at = Math.max(1, lines.findIndex((l) => l.startsWith("#EXT-X-INDEPENDENT-SEGMENTS")) + 1);
    lines.splice(at, 0, `#EXT-X-SESSION-DATA:DATA-ID="${SID}",VALUE="${d.w}x${d.h}"`);
    fs.mkdirSync(path.dirname(mp), { recursive: true });
    const tmp = `${mp}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, lines.join("\n") + "\n");
    fs.renameSync(tmp, mp);
    await store.offload(rel, { keep: true });   // نسخهٔ S3 هم به‌روز می‌شود؛ فهرست روی دیسک می‌ماند
    patched++;
  });
  console.log(`\nنتیجه: ${patched} فهرست برچسب خورد${DRY ? " (آزمایشی)" : ""}، ${already} از قبل داشت، ${r.failed} مشکل`);
}

async function pin(store) {
  const rels = db.prepare("SELECT rel FROM s3_objects WHERE rel LIKE '\\_hls/%.m3u8' ESCAPE '\\'").all().map((r) => r.rel)
    .filter((rel) => !fs.existsSync(path.join(UP, rel)));
  console.log(`${rels.length} فهرست HLS روی دیسک نیست`);
  if (DRY) return;
  const r = await pool(rels, "بازگردانی", (rel) => store.restore(rel));
  console.log(`\nنتیجه: ${r.done - r.failed} فهرست روی دیسک آمد، ${r.failed} مشکل`);
}

async function warm(store) {
  // برای هر ویدئو: دو تکهٔ اول کم‌کیفیت‌ترین پله (شروع پخش از آن است) و تکهٔ اول بقیهٔ پله‌ها
  const rows = db.prepare("SELECT rel FROM s3_objects WHERE rel LIKE '\\_hls/%/s00__.ts' ESCAPE '\\'").all().map((r) => r.rel);
  const byFile = new Map();
  for (const rel of rows) {
    const [, file, rung, seg] = rel.split("/");
    if (!byFile.has(file)) byFile.set(file, { max: -1, items: [] });
    const f = byFile.get(file); f.max = Math.max(f.max, +rung); f.items.push({ rel, rung: +rung, seg });
  }
  const list = [];
  for (const f of byFile.values()) for (const it of f.items) { const k = +/s(\d+)\.ts/.exec(it.seg)[1]; if (k < WARM_N) list.push(it.rel); }
  console.log(`${list.length} تکه از ${byFile.size} ویدئو`);
  if (DRY) return;
  let bytes = 0;
  const r = await pool(list, "گرم‌کردن", async (rel) => {
    const res = await store.client.get(store.keyOf(rel), {});
    if (res.statusCode !== 200) { res.resume(); throw new Error("HTTP " + res.statusCode); }
    for await (const c of res) bytes += c.length;
  });
  console.log(`\nنتیجه: ${r.done - r.failed} تکه خوانده شد (${(bytes / 1024 ** 2).toFixed(0)} MB)، ${r.failed} مشکل`);
}

(async () => {
  const store = require("../offload").create(UP, db);
  if (!store.enabled) { console.error("S3 تنظیم نشده (server/.env)"); process.exit(1); }
  const known = ["--tag", "--pin", "--warm", "--dry-run", `--warm=${WARM_N}`];
  const unknown = [...args].filter((a) => !known.includes(a));
  if (unknown.length || !(args.has("--tag") || args.has("--pin") || (args.has("--warm") || [...args].some((a) => a.startsWith("--warm="))))) {
    console.error("استفاده: bash hls-maint.sh [--tag] [--pin] [--warm] [--dry-run]"); process.exit(unknown.length ? 1 : 0);
  }
  if (args.has("--tag")) await tag(store);
  if (args.has("--pin")) await pin(store);
  if ((args.has("--warm") || [...args].some((a) => a.startsWith("--warm=")))) await warm(store);
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });

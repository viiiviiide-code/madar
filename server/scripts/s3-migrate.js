// انتقال فایل‌های قدیمی uploads/ به S3 (اصلی‌ها و همهٔ نسخه‌های تبدیل‌شده).
//
//   bash s3-migrate.sh --check       اتصال و دسترسی S3 را امتحان می‌کند (چیزی منتقل نمی‌شود)
//   bash s3-migrate.sh --dry-run     فقط می‌گوید چند فایل و چند گیگ منتقل می‌شود
//   bash s3-migrate.sh               همه را منتقل می‌کند و بعد از تأیید حجم، از دیسک پاک می‌کند
//   bash s3-migrate.sh --keep-local  فقط کپی می‌کند؛ چیزی از دیسک پاک نمی‌شود
//   bash s3-migrate.sh --verify      هر فایلِ روی دیسک را با نسخهٔ S3 مقایسه می‌کند (حجم و MD5)
//   bash s3-migrate.sh --restore     همه را از S3 به دیسک برمی‌گرداند
//
// هر وقت قطع شد دوباره اجرا کنید: از همان‌جا ادامه می‌دهد. سایت در حین انتقال کار می‌کند.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

process.chdir(path.join(__dirname, ".."));
require("../env");
const db = require("../db");

const args = new Set(process.argv.slice(2));
const KNOWN = ["--check", "--dry-run", "--keep-local", "--verify", "--restore"];
const unknown = [...args].filter((a) => !KNOWN.includes(a));
const UP = path.resolve(process.env.UPLOADS_DIR || path.join(__dirname, "..", "..", "uploads"));
const CONCURRENCY = Math.max(1, Number(process.env.S3_MIGRATE_CONCURRENCY) || 3);
const gb = (b) => (b / 1024 ** 3).toFixed(2) + " GB";

/* همهٔ فایل‌های تمام‌شده؛ پوشه‌های موقت، فایل‌های نیمه‌کاره و آپلودهای در حال انجام کنار گذاشته می‌شوند */
function walk(dir, base, out, minAge) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name.includes(".tmp-") || e.name.endsWith(".part")) continue;
    const abs = path.join(dir, e.name), rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) walk(abs, rel, out, minAge);
    else if (e.isFile()) {
      const st = fs.statSync(abs);
      if (Date.now() - st.mtimeMs < minAge) out.skipped++;
      else out.files.push({ rel, size: st.size });
    }
  }
  return out;
}

async function each(list, label, work) {
  let next = 0, done = 0, bytes = 0, last = 0;
  const failed = [];
  const worker = async () => {
    while (next < list.length) {
      const f = list[next++];
      try { const n = await work(f.rel); bytes += n; }   // «bytes += await» با چند کارگر هم‌زمان جمع را خراب می‌کرد
      catch (e) { failed.push(`${f.rel}: ${e.message}`); if (failed.length <= 5) console.warn("  ✗", failed[failed.length - 1]); }
      done++;
      if (Date.now() - last > 3000 || done === list.length) { last = Date.now(); console.log(`  ${label} ${done}/${list.length} — ${gb(bytes)} — ناموفق: ${failed.length}`); }
      // اگر هیچ‌کدام موفق نمی‌شود، تنظیمات یا شبکه مشکل دارد؛ ادامه دادن بی‌فایده است
      if (failed.length >= 20 && failed.length === done) next = list.length;
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return { done, bytes, failed };
}

const md5 = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash("md5");
  fs.createReadStream(file).on("data", (d) => h.update(d)).on("error", reject).on("end", () => resolve(h.digest("hex")));
});

/* آیا هر چه روی دیسک است، سالم روی S3 هم هست؟ چیزی را تغییر نمی‌دهد. */
async function verify(store) {
  const { files } = walk(UP, "", { files: [], skipped: 0 }, 0);
  console.log(`بررسی ${files.length} فایلِ روی دیسک با نسخهٔ S3`);
  let noHash = 0;
  const r = await each(files, "بررسی", async (rel) => {
    const abs = path.join(UP, rel);
    const local = fs.statSync(abs);
    const remote = await store.client.head(store.keyOf(rel));
    if (!remote) throw new Error("روی S3 نیست");
    if (remote.size !== local.size) throw new Error(`حجم فرق دارد (${remote.size}/${local.size})`);
    if (!store.has(rel)) throw new Error("در فهرست دیتابیس ثبت نشده");
    if (/^[0-9a-f]{32}$/.test(remote.etag)) { if (remote.etag !== await md5(abs)) throw new Error("محتوا فرق دارد (MD5)"); }
    else noHash++;
    return local.size;
  });
  if (noHash) console.log(`برای ${noHash} فایل، S3 اثر انگشت محتوا نداد؛ فقط حجم مقایسه شد.`);
  console.log(`\nنتیجه: ${r.done - r.failed.length} فایل سالم، ${r.failed.length} مورد مشکل‌دار`);
  if (r.failed.length) { console.log(r.failed.slice(0, 30).join("\n")); process.exitCode = 1; }
}

async function check(store) {
  const rel = `_check/${Date.now()}.txt`;
  const tmp = path.join(UP, `.s3check-${process.pid}`);
  const body = "madar s3 check";
  fs.writeFileSync(tmp, body);
  const key = store.keyOf(rel);
  try {
    await store.client.put(key, tmp, "text/plain");
    console.log("  ✓ نوشتن");
    const h = await store.client.head(key);
    if (!h || h.size !== body.length) throw new Error("HEAD حجم درست برنگرداند");
    console.log("  ✓ خواندن مشخصات");
    const res = await store.client.get(key, { range: "bytes=0-4" });
    let got = "";
    for await (const c of res) got += c;
    if (res.statusCode !== 206 || got !== "madar") throw new Error(`خواندن تکه‌ای (Range) جواب نداد: HTTP ${res.statusCode}`);
    console.log("  ✓ خواندن تکه‌ای (برای پخش ویدئو)");
    await store.client.del(key);
    console.log("  ✓ پاک کردن");
  } finally { fs.rmSync(tmp, { force: true }); }
}

async function main() {
  if (unknown.length) throw new Error("گزینهٔ ناشناخته: " + unknown.join(" ") + "\nگزینه‌ها: " + KNOWN.join(" "));
  console.log(`دیتابیس: ${db.name}\nفایل‌ها: ${UP}`);
  const store = require("../offload").create(UP, db);
  if (!store.enabled) throw new Error("S3 تنظیم نشده. این‌ها را در server/.env بگذارید: " + (store.missing.join(", ") || "(حالت آفلاین)"));
  console.log(`S3: ${process.env.S3_ENDPOINT} / ${process.env.S3_BUCKET}\n`);

  if (args.has("--check")) { await check(store); console.log("\nS3 درست تنظیم شده است."); return; }

  if (args.has("--restore")) {
    const rows = db.prepare("SELECT rel, size FROM s3_objects").all().filter((r) => !fs.existsSync(path.join(UP, r.rel)));
    const total = rows.reduce((a, f) => a + f.size, 0);
    console.log(`برگرداندن ${rows.length} فایل (${gb(total)}) به دیسک`);
    if (args.has("--dry-run") || !rows.length) return;
    const s = fs.statfsSync(UP);
    if (s.bavail * s.bsize < total + 1024 ** 3) throw new Error("فضای دیسک برای برگرداندن کافی نیست");
    const r = await each(rows, "برگشت", (rel) => store.restore(rel));
    if (r.failed.length) process.exitCode = 1;
    return;
  }

  if (args.has("--verify")) return verify(store);

  const found = walk(UP, "", { files: [], skipped: 0 }, Number(process.env.S3_MIGRATE_MIN_AGE_SEC ?? 300) * 1000);
  const keep = args.has("--keep-local");
  const total = found.files.reduce((a, f) => a + f.size, 0);
  console.log(`${found.files.length} فایل (${gb(total)})${keep ? " — فقط کپی، نسخهٔ دیسک می‌ماند" : " — بعد از تأیید روی S3 از دیسک پاک می‌شود"}`);
  if (found.skipped) console.log(`${found.skipped} فایلِ تازه‌تر از چند دقیقه این بار کنار گذاشته شد.`);
  if (args.has("--dry-run") || !found.files.length) return;
  await check(store);
  const r = await each(found.files, keep ? "کپی" : "انتقال", (rel) => store.offload(rel, { keep }));
  console.log(`\nتمام شد: ${r.done - r.failed.length} فایل (${gb(r.bytes)})، ناموفق: ${r.failed.length}`);
  if (r.failed.length) {
    console.log(r.failed.slice(0, 20).join("\n"));
    console.log("فایل‌های ناموفق روی دیسک مانده‌اند؛ دوباره اجرا کنید.");
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error("\n✗ " + e.message); process.exitCode = 1; });

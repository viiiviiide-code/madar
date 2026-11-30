/* همگام‌سازی فولدر دیتای اپ با سایت.
   ۱. فهرست (manifest) را با کلید دستگاه می‌گیرد
   ۲. فقط فایل‌های جدید/عوض‌شده را دانلود می‌کند (با ادامه از جای قطع‌شده، ۴ دانلود هم‌زمان)
   ۳. اگر همه کامل شد: دیتابیس تازه را می‌گیرد و جایگزین می‌کند، بعد فایل‌هایی را که دیگر لازم نیستند پاک می‌کند
   تا وقتی همه‌چیز کامل نشده، دیتای قبلی دست نمی‌خورد و اپ با همان کار می‌کند. */
const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");

const CONCURRENCY = 4;
const RETRIES = 4;

function readJSON(f) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } }
function writeJSON(f, v) { const tmp = f + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(v, null, 2)); fs.renameSync(tmp, f); }

function request(url, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(u, { method, headers, timeout: 60000 }, resolve);
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
async function json(url, opts = {}) {
  const res = await request(url, opts);
  const chunks = [];
  for await (const c of res) chunks.push(c);
  const text = Buffer.concat(chunks).toString("utf8");
  let data = null; try { data = JSON.parse(text); } catch {}
  if (res.statusCode >= 400) {
    const err = new Error((data && data.error) || `خطای سرور (${res.statusCode})`);
    err.status = res.statusCode;
    throw err;
  }
  return data;
}

async function pair(server, username, password, device) {
  return json(`${server.replace(/\/+$/, "")}/api/app/pair`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password, device }),
  });
}

/* one file → dest, resuming a previous .part; verifies the final size */
async function download(url, dest, size, onBytes, signal, extraHeaders = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + ".part";
  let have = 0;
  try { have = fs.statSync(part).size; } catch {}
  if (have > size) { fs.rmSync(part, { force: true }); have = 0; }
  if (have < size || size === 0) {
    const headers = { ...extraHeaders, ...(have ? { Range: `bytes=${have}-` } : {}) };
    const res = await request(url, { headers });
    if (signal.aborted) { res.destroy(); throw new Error("canceled"); }
    if (res.statusCode === 200 && have) { have = 0; }                 // server ignored Range → start over
    else if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); throw new Error(`HTTP ${res.statusCode}`); }
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(part, { flags: have ? "a" : "w" });
      const abort = () => { res.destroy(new Error("canceled")); };
      signal.addEventListener("abort", abort, { once: true });
      res.on("data", (c) => onBytes(c.length));
      res.on("error", reject);
      out.on("error", reject);
      out.on("finish", resolve);
      res.pipe(out);
    });
  }
  const got = fs.statSync(part).size;
  if (got !== size) throw new Error(`حجم فایل ناقص است (${got}/${size})`);
  fs.rmSync(dest, { force: true });
  fs.renameSync(part, dest);
}

function walk(dir, base, out) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const abs = path.join(dir, e.name), rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) walk(abs, rel, out); else out.push(rel);
  }
  return out;
}

class Sync {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.cfgFile = path.join(dataDir, "app.json");
  }
  get cfg() { return readJSON(this.cfgFile); }
  saveCfg(patch) { writeJSON(this.cfgFile, { ...(this.cfg || {}), ...patch }); }
  base() { return String(this.cfg.server || "").replace(/\/+$/, ""); }

  /* what an update would do — nothing is written */
  async check() {
    const cfg = this.cfg;
    const q = cfg.quality || "hi";
    const m = await json(`${this.base()}/api/app/manifest?q=${encodeURIComponent(q)}`, { headers: { "X-App-Token": cfg.deviceToken } });
    const want = new Set();
    const todo = [];
    for (const f of m.files) {
      want.add(f.p);
      let st = null; try { st = fs.statSync(path.join(this.dataDir, ...f.p.split("/"))); } catch {}
      if (!st || st.size !== f.s) todo.push(f);
    }
    const stale = walk(path.join(this.dataDir, "uploads"), "uploads", [])
      .filter((p) => !p.endsWith(".part") && !want.has(p));
    const dbChanged = m.version !== cfg.version || !fs.existsSync(path.join(this.dataDir, "madar.db"));
    return {
      manifest: m, todo, stale, dbChanged,
      bytes: todo.reduce((a, f) => a + f.s, 0), totalBytes: m.totalBytes, totalFiles: m.files.length,
      upToDate: !todo.length && !stale.length && !dbChanged,
    };
  }

  /* run an update. onProgress({phase, doneBytes, bytes, doneFiles, files, speed, failed}) */
  async run(plan, onProgress, signal, { beforeSwap } = {}) {
    const cfg = this.cfg;
    const base = this.base();
    let doneBytes = 0, doneFiles = 0;
    const failed = [];
    const t0 = Date.now();
    const report = (phase) => onProgress({
      phase, doneBytes, bytes: plan.bytes, doneFiles, files: plan.todo.length, failed: failed.length,
      speed: doneBytes / Math.max(1, (Date.now() - t0) / 1000),
    });
    let lastReport = 0;
    const tick = (n) => { doneBytes += n; const now = Date.now(); if (now - lastReport > 250) { lastReport = now; report("files"); } };

    const queue = [...plan.todo];
    const worker = async () => {
      while (queue.length && !signal.aborted) {
        const f = queue.shift();
        const dest = path.join(this.dataDir, ...f.p.split("/"));
        const url = `${base}/${f.p.split("/").map(encodeURIComponent).join("/")}`;
        let ok = false;
        for (let i = 0; i < RETRIES && !ok && !signal.aborted; i++) {
          // a retry resumes the .part file, so bytes already counted stay counted
          try { await download(url, dest, f.s, tick, signal); ok = true; }
          catch {
            if (signal.aborted) break;
            await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
          }
        }
        if (ok) doneFiles++; else if (!signal.aborted) failed.push(f.p);
        report("files");
      }
    };
    report("files");
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (signal.aborted) return { canceled: true };
    if (failed.length) return { failed };

    // every file is here — now the database, then the switch
    report("db");
    if (plan.dbChanged) {
      const tmp = path.join(this.dataDir, "madar.db.new");
      fs.rmSync(tmp, { force: true });
      await download(`${base}/api/app/db`, tmp, plan.manifest.db.size, () => {}, signal, { "X-App-Token": cfg.deviceToken });
      if (beforeSwap) await beforeSwap();
      const live = path.join(this.dataDir, "madar.db");
      for (const ext of ["-wal", "-shm"]) fs.rmSync(live + ext, { force: true });
      fs.rmSync(live, { force: true });
      fs.renameSync(tmp, live);
    }
    report("cleanup");
    for (const p of plan.stale) fs.rmSync(path.join(this.dataDir, ...p.split("/")), { force: true });
    this.saveCfg({
      version: plan.manifest.version, syncedAt: new Date().toISOString(),
      user: plan.manifest.user, files: plan.manifest.files.length, totalBytes: plan.manifest.totalBytes,
    });
    report("done");
    return { ok: true, dbChanged: plan.dbChanged };
  }
}

module.exports = { Sync, pair, readJSON, writeJSON };

/* تطبیق اثرهای اکسل با فایل‌های آپلودشده
   ---------------------------------------------------------------------------
   اکسل ستونی به نام «نام فایل» دارد (works.file_name؛ چند نام با | جدا می‌شود). فایل‌ها بعداً دسته‌دسته
   آپلود می‌شوند و هر فایل با نام اصلی‌اش (client → POST …/files/claim) به اثر مربوط وصل می‌شود:
     - دقیقاً یک اثرِ منتظرِ آن نام → اتصال خودکار (work_media.link_mode='auto')
     - هیچ اثری یا چند اثر → فایل در «فایل‌های بدون اثر» (loose_files) می‌ماند تا مدیر دستی وصل کند
   هیچ‌چیز از این بخش به بیننده‌ها نمی‌رسد: فقط مسیرهای مدیر. */

const { norm, splitNames, similarity } = require("./fname");

const DISPLAYABLE = (k) => k !== "link";

function create(app, { db, requireAdmin, canSeeProject, requireProjectUnlocked, saveKeywords }) {
  /* ---------- helpers ---------- */
  const guard = (req, res, projectId) => {
    const p = db.prepare("SELECT id FROM projects WHERE id=?").get(projectId);
    if (!p) { res.status(404).json({ error: "فعالیت پیدا نشد" }); return false; }
    if (!canSeeProject(req, projectId)) { res.status(403).json({ error: "دسترسی به این فعالیت را نداری" }); return false; }
    return requireProjectUnlocked(req, res, projectId);
  };

  const kindOfName = (name, fallback) => {
    const ext = String(name || "").toLowerCase().split(".").pop();
    if (["mp4", "webm", "mov", "mkv", "avi", "m4v", "ogv"].includes(ext)) return "video";
    if (["mp3", "wav", "ogg", "oga", "m4a", "aac", "flac", "opus"].includes(ext)) return "audio";
    if (["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif"].includes(ext)) return "image";
    return fallback || "image";
  };

  /* همهٔ «جایگاه»های فایلِ یک فعالیت: هر نام اکسل یک جایگاه است، پر (media) یا خالی */
  function slotsOfProject(projectId) {
    const works = db.prepare(
      "SELECT id,title,type,file_name FROM works WHERE project_id=? AND file_name IS NOT NULL AND TRIM(file_name)<>'' ORDER BY id"
    ).all(projectId);
    if (!works.length) return [];
    const mediaBy = new Map();
    db.prepare(
      `SELECT m.id,m.work_id,m.url,m.kind,m.orig_name,m.expect,m.link_mode FROM work_media m
       JOIN works w ON w.id=m.work_id WHERE w.project_id=? ORDER BY m.sort_order, m.id`
    ).all(projectId).forEach((m) => {
      if (!mediaBy.has(m.work_id)) mediaBy.set(m.work_id, []);
      mediaBy.get(m.work_id).push(m);
    });
    const out = [];
    for (const w of works) {
      const used = new Set();
      const media = mediaBy.get(w.id) || [];
      splitNames(w.file_name).forEach((raw, idx) => {
        const n = norm(raw);
        const m = media.find((x) => x.expect != null && !used.has(x.id) && norm(x.expect) === n);
        if (m) used.add(m.id);
        out.push({ work_id: w.id, title: w.title, type: w.type, raw, n, idx, media: m || null });
      });
    }
    return out;
  }

  /* کارهای یک اثر را به ترتیب جایگاه‌ها بچین و آدرس اصلی اثر را روی اولین فایل قابل‌نمایش بگذار */
  function reorderWork(workId) {
    const w = db.prepare("SELECT file_name,url FROM works WHERE id=?").get(workId);
    if (!w) return;
    const names = splitNames(w.file_name).map(norm);
    const media = db.prepare("SELECT id,url,kind,expect FROM work_media WHERE work_id=? ORDER BY sort_order, id").all(workId);
    const key = (m, pos) => {
      const i = m.expect != null ? names.indexOf(norm(m.expect)) : -1;
      return i >= 0 ? i : 1000 + pos;
    };
    const sorted = media.map((m, pos) => ({ m, k: key(m, pos) })).sort((a, b) => a.k - b.k).map((x) => x.m);
    const upd = db.prepare("UPDATE work_media SET sort_order=? WHERE id=?");
    sorted.forEach((m, i) => upd.run(i, m.id));
    const first = sorted.find((m) => DISPLAYABLE(m.kind));
    db.prepare("UPDATE works SET url=? WHERE id=?").run(first ? first.url : null, workId);
  }

  function attach(workId, file, expectRaw, mode) {
    db.prepare(
      "INSERT INTO work_media (work_id,url,kind,sort_order,orig_name,expect,link_mode) VALUES (?,?,?,?,?,?,?)"
    ).run(workId, file.url, file.kind || kindOfName(file.orig_name || file.url), 9999, file.orig_name || null, expectRaw || null, mode);
    reorderWork(workId);
  }

  const urlTaken = (url) =>
    !!(db.prepare("SELECT 1 FROM work_media WHERE url=?").get(url) || db.prepare("SELECT 1 FROM loose_files WHERE url=?").get(url));

  /* یک فایل تازه‌آپلودشده را (در صورت امکان) خودکار به اثرش وصل کن */
  function claim(projectId, f) {
    const url = String(f.url || "");
    if (!/^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(url)) return { status: "error", error: "آدرس فایل نامعتبر است" };
    if (urlTaken(url)) return { status: "duplicate" };
    const file = { url, kind: f.kind || kindOfName(f.name), orig_name: String(f.name || "").slice(0, 300), size: Number(f.size) || null };
    const n = norm(file.orig_name);
    const cands = n ? slotsOfProject(projectId).filter((s) => !s.media && s.n === n) : [];
    if (cands.length === 1) {
      const s = cands[0];
      attach(s.work_id, file, s.raw, "auto");
      return { status: "matched", work_id: s.work_id, title: s.title, expect: s.raw };
    }
    const r = db.prepare("INSERT INTO loose_files (project_id,url,kind,orig_name,size,created_at) VALUES (?,?,?,?,?,?)")
      .run(projectId, file.url, file.kind, file.orig_name, file.size, new Date().toISOString());
    return { status: cands.length > 1 ? "ambiguous" : "loose", loose_id: Number(r.lastInsertRowid) };
  }

  /* فایل‌های بدون اثرِ موجود را دوباره امتحان کن (مثلاً بعد از ایمپورت اکسل) */
  function claimLoose(projectId) {
    let n = 0;
    for (const l of db.prepare("SELECT * FROM loose_files WHERE project_id=? ORDER BY id").all(projectId)) {
      const k = norm(l.orig_name);
      if (!k) continue;
      const cands = slotsOfProject(projectId).filter((s) => !s.media && s.n === k);
      if (cands.length !== 1) continue;
      db.transaction(() => {
        attach(cands[0].work_id, l, cands[0].raw, "auto");
        db.prepare("DELETE FROM loose_files WHERE id=?").run(l.id);
      })();
      n++;
    }
    return n;
  }

  /* ---------- ایمپورت ردیف‌های اکسل ---------- */
  app.post("/api/projects/:pid/import-rows", requireAdmin, (req, res) => {
    const pid = Number(req.params.pid);
    if (!guard(req, res, pid)) return;
    const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows : [];
    if (!rows.length) return res.status(400).json({ error: "ردیفی ارسال نشد" });
    if (rows.length > 5000) return res.status(400).json({ error: "حداکثر ۵۰۰۰ ردیف در هر بار" });

    const report = { total: rows.length, created: 0, linked: 0, noTitle: 0, skipped: [], claimed: 0 };
    // نام‌های فایلی که همین الان در فعالیت هست (برای تشخیص تکراری)
    const taken = new Set();
    db.prepare("SELECT file_name FROM works WHERE project_id=? AND file_name IS NOT NULL AND TRIM(file_name)<>''")
      .all(pid).forEach((w) => splitNames(w.file_name).forEach((nm) => taken.add(norm(nm))));
    // آثار قبلاً-ایمپورت‌شده که هنوز نه نام فایلی دارند نه فایلی: به ترتیب ثبت، به ردیف‌های هم‌عنوان وصل می‌شوند
    const free = db.prepare(
      `SELECT id,title,type FROM works w WHERE project_id=? AND (file_name IS NULL OR TRIM(file_name)='')
         AND NOT EXISTS (SELECT 1 FROM work_media m WHERE m.work_id=w.id) ORDER BY id`
    ).all(pid);
    const takeFree = (title, type) => {
      const t = norm(title);
      let i = free.findIndex((w) => norm(w.title) === t && w.type === type);
      if (i < 0) i = free.findIndex((w) => norm(w.title) === t);
      return i < 0 ? null : free.splice(i, 1)[0];
    };

    const insWork = db.prepare(
      `INSERT INTO works (project_id,type,title,descr,axis,campaign,event_date,url,featured,created_at,file_name)
       VALUES (?,?,?,?,?,?,?,?,0,?,?)`);
    const run = () => {
      for (const r of rows) {
        const title = String(r.title || "").trim();
        if (!title) { report.noTitle++; continue; }
        const names = splitNames(r.file_name);
        const keys = names.map(norm);
        const dupKey = keys.find((k, i) => taken.has(k) || keys.indexOf(k) !== i);
        if (dupKey) { report.skipped.push({ title, file_name: names[keys.indexOf(dupKey)], reason: "نام فایل تکراری است" }); continue; }
        keys.forEach((k) => taken.add(k));
        const fileName = names.length ? names.join("|") : null;
        if (fileName) {
          const old = takeFree(title, r.type);
          if (old) { db.prepare("UPDATE works SET file_name=? WHERE id=?").run(fileName, old.id); report.linked++; continue; }
        }
        const id = insWork.run(pid, r.type, title, String(r.descr || ""), String(r.axis || ""), String(r.campaign || ""),
          r.event_date || null, null, new Date().toISOString(), fileName).lastInsertRowid;
        saveKeywords(id, r.keywords);
        report.created++;
      }
    };
    if (req.body.dry) {
      // پیش‌نمایش: همین کار را در یک تراکنش انجام می‌دهد و عقب می‌کشد؛ هیچ‌چیز ذخیره نمی‌شود
      const ROLLBACK = new Error("dry-run");
      try { db.transaction(() => { run(); throw ROLLBACK; })(); } catch (e) { if (e !== ROLLBACK) throw e; }
      report.dry = true;
      return res.json(report);
    }
    db.transaction(run)();
    report.claimed = claimLoose(pid);
    res.json(report);
  });

  /* ---------- یک فایل آپلودشده را ثبت و در صورت امکان وصل کن ---------- */
  app.post("/api/projects/:pid/files/claim", requireAdmin, (req, res) => {
    const pid = Number(req.params.pid);
    if (!guard(req, res, pid)) return;
    const r = claim(pid, req.body || {});
    if (r.status === "error") return res.status(400).json({ error: r.error });
    res.json(r);
  });

  /* ---------- گزارش تطبیق ---------- */
  app.get("/api/projects/:pid/recon", requireAdmin, (req, res) => {
    const pid = Number(req.params.pid);
    if (!canSeeProject(req, pid)) return res.status(403).json({ error: "دسترسی به این فعالیت را نداری" });
    const slots = slotsOfProject(pid);
    const matched = [], pending = [];
    for (const s of slots) {
      if (s.media) {
        matched.push({
          work_id: s.work_id, title: s.title, expect: s.raw, media_id: s.media.id, url: s.media.url, kind: s.media.kind,
          orig_name: s.media.orig_name, mode: s.media.link_mode || "auto",
          exact: !!s.media.orig_name && norm(s.media.orig_name) === s.n,
        });
      } else {
        pending.push({ work_id: s.work_id, title: s.title, type: s.type, expect: s.raw });
      }
    }
    const loose = db.prepare("SELECT id,url,kind,orig_name,size,created_at FROM loose_files WHERE project_id=? ORDER BY id DESC").all(pid)
      .map((l) => {
        let best = null, score = 0;
        for (const p of pending) {
          const sc = similarity(l.orig_name, p.expect);
          if (sc > score) { score = sc; best = p; }
        }
        return { ...l, suggest: best && score >= 0.55 ? { work_id: best.work_id, title: best.title, expect: best.expect, score: Math.round(score * 100) / 100 } : null };
      });
    const works = db.prepare("SELECT COUNT(*) c FROM works WHERE project_id=? AND file_name IS NOT NULL AND TRIM(file_name)<>''").get(pid).c;
    res.json({ counts: { works, matched: matched.length, pending: pending.length, loose: loose.length }, matched, pending, loose });
  });

  /* ---------- وصل کردن دستی یک فایل بدون اثر به یک اثر ---------- */
  app.post("/api/projects/:pid/files/attach", requireAdmin, (req, res) => {
    const pid = Number(req.params.pid);
    if (!guard(req, res, pid)) return;
    const l = db.prepare("SELECT * FROM loose_files WHERE id=? AND project_id=?").get(req.body && req.body.loose_id, pid);
    if (!l) return res.status(404).json({ error: "این فایل دیگر در فهرست نیست" });
    const w = db.prepare("SELECT id FROM works WHERE id=? AND project_id=?").get(req.body && req.body.work_id, pid);
    if (!w) return res.status(404).json({ error: "اثر پیدا نشد" });
    // کدام نامِ اکسلِ این اثر را پر می‌کند: همان که فرستاده شد، وگرنه اولین جایگاه خالی
    const free = slotsOfProject(pid).filter((s) => s.work_id === w.id && !s.media);
    const want = req.body.expect ? free.find((s) => s.n === norm(req.body.expect)) : null;
    const slot = want || free[0] || null;
    db.transaction(() => {
      attach(w.id, l, slot ? slot.raw : null, "manual");
      db.prepare("DELETE FROM loose_files WHERE id=?").run(l.id);
    })();
    res.json({ ok: true, work_id: w.id, expect: slot ? slot.raw : null });
  });

  /* ---------- جدا کردن فایل از اثر (برمی‌گردد به «فایل‌های بدون اثر») ---------- */
  app.post("/api/works/:id/files/detach", requireAdmin, (req, res) => {
    const w = db.prepare("SELECT id,project_id FROM works WHERE id=?").get(req.params.id);
    if (!w) return res.status(404).json({ error: "اثر پیدا نشد" });
    if (!guard(req, res, w.project_id)) return;
    const m = db.prepare("SELECT * FROM work_media WHERE id=? AND work_id=?").get(req.body && req.body.media_id, w.id);
    if (!m) return res.status(404).json({ error: "فایل پیدا نشد" });
    db.transaction(() => {
      db.prepare("DELETE FROM work_media WHERE id=?").run(m.id);
      db.prepare("INSERT INTO loose_files (project_id,url,kind,orig_name,size,created_at) VALUES (?,?,?,?,?,?)")
        .run(w.project_id, m.url, m.kind, m.orig_name || decodeURIComponent(String(m.url).split("/").pop()), null, new Date().toISOString());
      reorderWork(w.id);
    })();
    res.json({ ok: true });
  });

  /* ---------- حذف از فهرست «بدون اثر» (خودِ فایل از ذخیره‌گاه پاک نمی‌شود) ---------- */
  app.delete("/api/projects/:pid/files/:lid", requireAdmin, (req, res) => {
    const pid = Number(req.params.pid);
    if (!guard(req, res, pid)) return;
    const r = db.prepare("DELETE FROM loose_files WHERE id=? AND project_id=?").run(req.params.lid, pid);
    res.json({ ok: r.changes > 0 });
  });

  return { claim, claimLoose };
}

module.exports = { create };

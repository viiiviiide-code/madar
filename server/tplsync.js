/* ---------- «آپدیت از نسخهٔ اصلی» برای کپیِ یک تمپلیت ----------
   کپی‌ای که با «کپی تمپلیت برای کاربر» ساخته شده، به تمپلیت اصلی وصل می‌ماند. هر فعالیت و اثرِ کپی
   یک «پیوند» به ردیف اصلی‌اش دارد و برای هر بخش (مشخصات، آمار فعالیت، کلیدواژه‌ها، آمار شبکه‌ها،
   پخش تلویزیونی) اثرِ انگشتِ آخرین وضعیتِ هماهنگ‌شده نگه داشته می‌شود.

   ادغام سه‌طرفه است:
     - تغییری که فقط در اصلی رخ داده → به کپی می‌رود
     - تغییری که کاربر در کپی داده → دست نمی‌خورد (اگر هر دو طرف عوض شده باشند، نسخهٔ کاربر می‌ماند)
     - فعالیت/اثر جدید در اصلی → به کپی اضافه می‌شود
     - چیزی که کاربر از کپی‌اش پاک کرده → برنمی‌گردد
     - چیزی که از اصلی پاک شده → از کپی هم پاک می‌شود، مگر کاربر آن را ویرایش کرده باشد
   فایل‌های یک اثر با «آدرس فایل» مقایسه می‌شوند (ذخیرهٔ اثر ردیف‌های فایل را از نو می‌سازد، پس
   شناسهٔ ردیف ثابت نیست). فایل‌ها هیچ‌وقت دوباره ذخیره نمی‌شوند؛ کپی همان آدرس‌ها را دارد. */
const crypto = require("crypto");

const ROLLBACK = Symbol("preview-rollback");

// «آپدیت از نسخهٔ اصلی» فقط چیزهای تازه را اضافه می‌کند: فعالیت/اثر/فایلِ جدیدِ اصلی. هیچ‌چیزِ کپی (متن، مشخصات، آمار،
// تعداد فایل‌ها) را عوض یا پاک نمی‌کند — حتی اگر در اصلی عوض شده یا پاک شده باشد. (برای برگرداندن ادغام سه‌طرفهٔ کامل: false)
const ADDITIVE_ONLY = true;

// columns that are bookkeeping, not content — never compared or carried over
const EXCLUDE = {
  templates: ["id", "label", "sort_order", "created_at", "created_by", "locked", "hidden", "source_template_id", "synced_at"],
  projects: ["id", "template_id", "created_at", "created_by", "sort_order"],
  // url is derived from the media list (first displayable file) and is rewritten with it
  works: ["id", "project_id", "created_at", "share_token", "copied_from_work_id", "sort_order", "url"],
};
const LISTS = {
  s: { table: "stats", fk: "project_id", order: "sort_order, id" },
  k: { table: "work_keywords", fk: "work_id", order: "id" },
  v: { table: "work_platform_views", fk: "work_id", order: "platform_id, id" },
  t: { table: "tv_broadcasts", fk: "work_id", order: "date, time, platform_id, id" },
};
const UNITS = { template: ["f"], project: ["f", "s"], work: ["f", "k", "v", "t"] };
const TABLE = { template: "templates", project: "projects", work: "works" };

function create(db, { firstDisplayableMediaUrl }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS template_sync_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      copy_template_id INTEGER NOT NULL,
      kind TEXT NOT NULL,          -- 'template' | 'project' | 'work'
      src_id INTEGER NOT NULL,
      dst_id INTEGER,              -- NULL: was in the original when linked, but the user had removed it from the copy
      base TEXT                    -- JSON { unit: [srcHash, dstHash], m: [media urls of the original] }
    );
    CREATE INDEX IF NOT EXISTS idx_tsl_copy ON template_sync_links(copy_template_id, kind);
  `);

  const colCache = {};
  const cols = (t) => (colCache[t] ||= db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
  const hash = (v) => crypto.createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);
  const row = (t, id) => (id == null ? undefined : db.prepare(`SELECT * FROM ${t} WHERE id=?`).get(id));

  const fieldsOf = (t, r) => {
    const o = {};
    for (const c of cols(t)) if (!EXCLUDE[t].includes(c)) o[c] = r[c];
    return o;
  };
  const listOf = (u, id) => {
    const { table, fk, order } = LISTS[u];
    return db.prepare(`SELECT * FROM ${table} WHERE ${fk}=? ORDER BY ${order}`).all(id).map((r) => {
      const o = {};
      for (const c of cols(table)) if (c !== "id" && c !== fk) o[c] = r[c];
      return o;
    });
  };
  const unitValue = (kind, u, r) => (u === "f" ? fieldsOf(TABLE[kind], r) : listOf(u, r.id));
  const writeUnit = (kind, u, dstId, value) => {
    if (u === "f") {
      const keys = Object.keys(value);
      if (keys.length) db.prepare(`UPDATE ${TABLE[kind]} SET ${keys.map((k) => `${k}=?`).join(",")} WHERE id=?`).run(...keys.map((k) => value[k]), dstId);
      return;
    }
    const { table, fk } = LISTS[u];
    db.prepare(`DELETE FROM ${table} WHERE ${fk}=?`).run(dstId);
    for (const item of value) {
      const keys = Object.keys(item);
      db.prepare(`INSERT INTO ${table} (${fk},${keys.join(",")}) VALUES (?,${keys.map(() => "?").join(",")})`).run(dstId, ...keys.map((k) => item[k]));
    }
  };
  const mediaOf = (workId) => db.prepare("SELECT url, kind FROM work_media WHERE work_id=? ORDER BY sort_order, id").all(workId);

  function copyRow(table, r, overrides) {
    const cs = cols(table).filter((c) => c !== "id");
    const vals = cs.map((c) => (c in overrides ? overrides[c] : r[c]));
    return Number(db.prepare(`INSERT INTO ${table} (${cs.join(",")}) VALUES (${cs.map(() => "?").join(",")})`).run(...vals).lastInsertRowid);
  }
  const baseFor = (kind, src, dst) => {
    const b = {};
    for (const u of UNITS[kind]) b[u] = [hash(unitValue(kind, u, src)), hash(unitValue(kind, u, dst))];
    return b;
  };
  // when connecting an older copy we can't tell who changed a part that differs — assume the user did,
  // so their version is protected (the copy only follows the original for parts that are still equal)
  const EDITED = "edited";
  const baseForExisting = (kind, src, dst) => {
    const b = baseFor(kind, src, dst);
    for (const u of UNITS[kind]) if (b[u][0] !== b[u][1]) b[u][1] = EDITED;
    return b;
  };
  const addLink = (copyTid, kind, srcId, dstId, base) =>
    db.prepare("INSERT INTO template_sync_links (copy_template_id,kind,src_id,dst_id,base) VALUES (?,?,?,?,?)")
      .run(copyTid, kind, srcId, dstId, base ? JSON.stringify(base) : null);

  /* ---- copying (used by «کپی تمپلیت برای کاربر» and by sync for things new in the original) ---- */
  function copyWork(copyTid, w, dstPid) {
    // an independent copy: no share link and no engagement link back to the original
    const wid = copyRow("works", w, { project_id: dstPid, share_token: null, copied_from_work_id: null });
    for (const t of ["work_keywords", "work_media", "work_platform_views", "tv_broadcasts"]) {
      db.prepare(`SELECT * FROM ${t} WHERE work_id=? ORDER BY id`).all(w.id).forEach((r) => copyRow(t, r, { work_id: wid }));
    }
    const base = baseFor("work", w, row("works", wid));
    base.m = mediaOf(w.id).map((m) => m.url);
    addLink(copyTid, "work", w.id, wid, base);
    return wid;
  }
  function copyProject(copyTid, p, createdBy, now) {
    const pid = copyRow("projects", p, { template_id: copyTid, created_at: now, created_by: createdBy });
    db.prepare("SELECT * FROM stats WHERE project_id=? ORDER BY sort_order, id").all(p.id)
      .forEach((s) => copyRow("stats", s, { project_id: pid }));
    let works = 0;
    for (const w of db.prepare("SELECT * FROM works WHERE project_id=? ORDER BY id").all(p.id)) { copyWork(copyTid, w, pid); works++; }
    addLink(copyTid, "project", p.id, pid, baseFor("project", p, row("projects", pid)));
    return { pid, works };
  }
  // the whole template, for a user. Caller runs it inside a transaction.
  function copyTemplate(src, { label, userId, sortOrder }) {
    const now = new Date().toISOString();
    const tid = copyRow("templates", src, {
      label, created_at: now, created_by: userId, locked: 0, hidden: 0, sort_order: sortOrder,
      source_template_id: src.id, synced_at: now,
    });
    addLink(tid, "template", src.id, tid, baseFor("template", src, row("templates", tid)));
    let activities = 0, works = 0;
    const projects = db.prepare("SELECT * FROM projects WHERE template_id=? ORDER BY sort_order IS NULL, sort_order, id").all(src.id);
    for (const p of projects) { works += copyProject(tid, p, userId, now).works; activities++; }
    return { id: tid, activities, works };
  }

  /* ---- connecting a copy made before links existed: match by title / file addresses ---- */
  const workKey = (w) => {
    const urls = mediaOf(w.id).map((m) => m.url).sort();
    if (urls.length) return "m:" + urls.join("|");
    if (w.url) return "u:" + w.url;
    return "t:" + (w.type || "") + ":" + (w.title || "");
  };
  function linkExisting(copyTid, srcTid) {
    const copy = row("templates", copyTid), src = row("templates", srcTid);
    const copiedAt = copy.created_at || "";
    let matchedActs = 0, matchedWorks = 0;
    db.transaction(() => {
      db.prepare("DELETE FROM template_sync_links WHERE copy_template_id=?").run(copyTid);
      db.prepare("UPDATE templates SET source_template_id=?, synced_at=? WHERE id=?").run(srcTid, new Date().toISOString(), copyTid);
      addLink(copyTid, "template", srcTid, copyTid, baseForExisting("template", src, copy));
      const order = "ORDER BY sort_order IS NULL, sort_order, id";
      const dstProjects = db.prepare(`SELECT * FROM projects WHERE template_id=? ${order}`).all(copyTid);
      const used = new Set();
      for (const p of db.prepare(`SELECT * FROM projects WHERE template_id=? ${order}`).all(srcTid)) {
        const d = dstProjects.find((x) => !used.has(x.id) && (x.title || "") === (p.title || ""));
        if (!d) {
          // already there when the copy was made, yet missing from it → the user removed it
          if ((p.created_at || "") < copiedAt) addLink(copyTid, "project", p.id, null, null);
          continue;
        }
        used.add(d.id); matchedActs++;
        addLink(copyTid, "project", p.id, d.id, baseForExisting("project", p, d));
        const dstWorks = db.prepare("SELECT * FROM works WHERE project_id=? ORDER BY id").all(d.id);
        const keyed = dstWorks.map((w) => ({ w, key: workKey(w), urls: mediaOf(w.id).map((y) => y.url) }));
        const wUsed = new Set();
        for (const w of db.prepare("SELECT * FROM works WHERE project_id=? ORDER BY id").all(p.id)) {
          const k = workKey(w);
          let m = keyed.find((x) => !wUsed.has(x.w.id) && x.key === k);
          if (!m) {
            // files were added/removed on one side since the copy: pair with the work sharing the most files
            const mine = new Set(mediaOf(w.id).map((x) => x.url));
            let best = 0;
            for (const x of keyed) {
              if (wUsed.has(x.w.id) || !mine.size) continue;
              const shared = x.urls.filter((u) => mine.has(u)).length;
              if (shared > best) { best = shared; m = x; }
            }
          }
          if (!m) m = keyed.find((x) => !wUsed.has(x.w.id) && (x.w.title || "") === (w.title || "") && (x.w.type || "") === (w.type || ""));
          if (!m) {
            if ((w.created_at || "") < copiedAt) addLink(copyTid, "work", w.id, null, null);
            continue;
          }
          wUsed.add(m.w.id); matchedWorks++;
          const base = baseForExisting("work", w, m.w);
          // files in both count as the shared starting point: ones only in the copy were added by
          // the user (kept); ones only in the original are treated as new there (added on sync)
          const dstUrls = new Set(mediaOf(m.w.id).map((x) => x.url));
          base.m = mediaOf(w.id).map((x) => x.url).filter((u) => dstUrls.has(u));
          addLink(copyTid, "work", w.id, m.w.id, base);
        }
      }
    })();
    return { matchedActs, matchedWorks };
  }

  /* ---- the sync itself. preview = same run inside a transaction that is rolled back ---- */
  function sync(copyTid, { apply }) {
    const copy = row("templates", copyTid);
    const src = copy && row("templates", copy.source_template_id);
    if (!copy || !src) return { linked: false };
    const now = new Date().toISOString();
    const out = {
      linked: true, source: { id: src.id, label: src.label }, synced_at: copy.synced_at,
      added: { activities: 0, works: 0, files: 0 }, updated: { activities: 0, works: 0 },
      removed: { activities: 0, works: 0, files: 0 }, kept: 0, activities: [],
    };
    const actRow = new Map();   // dst project id → per-activity summary
    const act = (title, dstPid, isNew) => {
      const k = dstPid || "new:" + title;
      if (!actRow.has(k)) actRow.set(k, { title, isNew: !!isNew, newWorks: 0, updatedWorks: 0, newFiles: 0, removedWorks: 0, removedFiles: 0, kept: 0, updatedInfo: false, removed: false });
      return actRow.get(k);
    };

    const run = db.transaction(() => {
      const links = db.prepare("SELECT * FROM template_sync_links WHERE copy_template_id=?").all(copyTid);
      const byKind = { template: new Map(), project: new Map(), work: new Map() };
      links.forEach((l) => { l.base = l.base ? JSON.parse(l.base) : {}; byKind[l.kind]?.set(l.src_id, l); });
      const saveBase = (l) => db.prepare("UPDATE template_sync_links SET base=? WHERE id=?").run(JSON.stringify(l.base), l.id);

      // three-way merge of one row's units. returns { changed, conflict }
      const merge = (kind, l, s, d) => {
        let changed = false, conflict = false;
        for (const u of UNITS[kind]) {
          const sv = unitValue(kind, u, s), hs = hash(sv), hd = hash(unitValue(kind, u, d));
          const [bs, bd] = l.base[u] || [hs, hd];
          if (hs === bs || hs === hd) { if (hs === hd && (bs !== hs || bd !== hd)) l.base[u] = [hs, hd]; continue; }
          if (hd === bd) { writeUnit(kind, u, d.id, sv); l.base[u] = [hs, hs]; changed = true; }
          else conflict = true;   // both sides changed: the user's version stays
        }
        return { changed, conflict };
      };
      const mergeMedia = (l, s, d) => {
        const sm = mediaOf(s.id), dm = mediaOf(d.id);
        const base = new Set(l.base.m || []), su = new Set(sm.map((m) => m.url)), du = new Set(dm.map((m) => m.url));
        const added = sm.filter((m) => !base.has(m.url) && !du.has(m.url));
        const kept = ADDITIVE_ONLY ? dm : dm.filter((m) => !(base.has(m.url) && !su.has(m.url)));
        const removed = dm.length - kept.length;
        l.base.m = sm.map((m) => m.url);
        if (!added.length && !removed) return { added: 0, removed: 0 };
        const list = [...kept, ...added];
        db.prepare("DELETE FROM work_media WHERE work_id=?").run(d.id);
        const ins = db.prepare("INSERT INTO work_media (work_id,url,kind,sort_order) VALUES (?,?,?,?)");
        list.forEach((m, i) => ins.run(d.id, m.url, m.kind || "image", i));
        db.prepare("UPDATE works SET url=? WHERE id=?").run(firstDisplayableMediaUrl(list) || d.url || null, d.id);
        return { added: added.length, removed };
      };
      const unchanged = (kind, l, d) => UNITS[kind].every((u) => !l.base[u] || hash(unitValue(kind, u, d)) === l.base[u][1]);

      // template-level look (theme, font, header text, dates…)
      const tl = byKind.template.get(src.id);
      if (tl && !ADDITIVE_ONLY) { merge("template", tl, src, copy); saveBase(tl); }

      const srcProjects = db.prepare("SELECT * FROM projects WHERE template_id=? ORDER BY sort_order IS NULL, sort_order, id").all(src.id);
      for (const p of srcProjects) {
        const pl = byKind.project.get(p.id);
        if (!pl) {
          const { pid, works } = copyProject(copyTid, p, copy.created_by, now);
          const a = act(p.title, pid, true); a.newWorks = works;
          out.added.activities++; out.added.works += works;
          continue;
        }
        const d = row("projects", pl.dst_id);
        if (!d) continue;   // the user removed this activity from the copy
        const a = act(d.title, d.id, false);
        const pm = ADDITIVE_ONLY ? { changed: false, conflict: false } : merge("project", pl, p, d);
        if (pm.changed) { a.updatedInfo = true; out.updated.activities++; }
        if (pm.conflict) { a.kept++; out.kept++; }
        saveBase(pl);
        for (const w of db.prepare("SELECT * FROM works WHERE project_id=? ORDER BY id").all(p.id)) {
          const wl = byKind.work.get(w.id);
          if (!wl) { copyWork(copyTid, w, d.id); a.newWorks++; out.added.works++; continue; }
          const dw = row("works", wl.dst_id);
          if (!dw) continue;   // the user removed this work from the copy
          const wm = ADDITIVE_ONLY ? { changed: false, conflict: false } : merge("work", wl, w, dw);
          const mm = mergeMedia(wl, w, dw);
          if (wm.changed) { a.updatedWorks++; out.updated.works++; }
          if (wm.conflict) { a.kept++; out.kept++; }
          a.newFiles += mm.added; a.removedFiles += mm.removed;
          out.added.files += mm.added; out.removed.files += mm.removed;
          saveBase(wl);
        }
      }

      // gone from the original: remove from the copy too, unless the user changed it there
      const dropLink = (l) => db.prepare("DELETE FROM template_sync_links WHERE id=?").run(l.id);
      if (!ADDITIVE_ONLY) for (const l of byKind.work.values()) {
        if (row("works", l.src_id)) continue;
        const d = l.dst_id && row("works", l.dst_id);
        if (!d) { dropLink(l); continue; }
        const dp = row("projects", d.project_id);
        const a = act(dp ? dp.title : "", d.project_id, false);
        const filesSame = (() => { const du = mediaOf(d.id).map((m) => m.url).sort(), b = [...(l.base.m || [])].sort(); return du.join("|") === b.join("|"); })();
        if (unchanged("work", l, d) && filesSame) {
          db.prepare("DELETE FROM works WHERE id=?").run(d.id);
          a.removedWorks++; out.removed.works++;
        } else { a.kept++; out.kept++; }
        dropLink(l);
      }
      if (!ADDITIVE_ONLY) for (const l of byKind.project.values()) {
        if (row("projects", l.src_id)) continue;
        const d = l.dst_id && row("projects", l.dst_id);
        if (!d) { dropLink(l); continue; }
        const a = act(d.title, d.id, false);
        const left = db.prepare("SELECT COUNT(*) c FROM works WHERE project_id=?").get(d.id).c;
        if (!left && unchanged("project", l, d)) {
          db.prepare("DELETE FROM projects WHERE id=?").run(d.id);
          a.removed = true; out.removed.activities++;
        } else { a.kept++; out.kept++; }
        dropLink(l);
      }

      if (apply) db.prepare("UPDATE templates SET synced_at=? WHERE id=?").run(now, copyTid);
      else throw ROLLBACK;
    });
    try { run(); } catch (e) { if (e !== ROLLBACK) throw e; }

    out.activities = [...actRow.values()].filter((a) =>
      a.isNew || a.newWorks || a.updatedWorks || a.newFiles || a.removedWorks || a.removedFiles || a.kept || a.updatedInfo || a.removed);
    out.changes = out.added.activities + out.added.works + out.added.files + out.updated.activities + out.updated.works +
      out.removed.activities + out.removed.works + out.removed.files;
    if (apply) out.synced_at = now;
    return out;
  }

  return { copyTemplate, linkExisting, sync };
}

module.exports = { create };

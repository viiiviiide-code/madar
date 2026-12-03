/* صفحهٔ نخست (لندینگ) که پیش از ورود دیده می‌شود.
   چون برای همه و بدون ورود است، فقط ویدئوهایی را نشان می‌دهد که مالک آرشیو خودش انتخاب کرده —
   هیچ‌چیز خودکار از آرشیو بیرون نمی‌رود. انتخاب‌ها در settings نگه داشته می‌شوند:
     landing_media   = [{ workId, url }]
     landing_enabled = "1" | "0"
   اثری که حذف شود، فایلش عوض شود یا تمپلیتش پنهان شود، خودبه‌خود از لندینگ هم می‌افتد. */
const MAX = 12;
const VIDEO = /^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]*\.(mp4|webm|mov|mkv|m4v)$/i;
const thumbUrl = (url, w) => `/uploads/_thumbs/${url.slice("/uploads/".length)}.w${w}.jpg`;
const withThumbs = (x) => ({ ...x, poster: thumbUrl(x.url, 1280), thumb: thumbUrl(x.url, 480) });

function create(db) {
  const getSetting = (k) => { const r = db.prepare("SELECT value FROM settings WHERE key=?").get(k); return r ? r.value : null; };
  const setSetting = (k, v) => db.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)").run(k, v);
  const picks = () => { try { const a = JSON.parse(getSetting("landing_media") || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };

  function resolve(pick) {
    const url = String((pick && pick.url) || "");
    if (!VIDEO.test(url)) return null;
    const w = db.prepare(`SELECT w.id, w.title, w.url, p.title AS project FROM works w JOIN projects p ON p.id=w.project_id
        LEFT JOIN templates t ON t.id=p.template_id WHERE w.id=? AND COALESCE(t.hidden,0)=0`)
      .get(Number(pick.workId));
    if (!w) return null;
    if (w.url !== url && !db.prepare("SELECT 1 FROM work_media WHERE work_id=? AND url=?").get(w.id, url)) return null;
    return { workId: w.id, url, title: w.title || "", project: w.project || "" };
  }
  const selected = () => picks().map(resolve).filter(Boolean).slice(0, MAX);
  const enabled = () => getSetting("landing_enabled") !== "0";
  const state = () => ({ enabled: enabled(), max: MAX, items: selected().map(withThumbs) });

  /* بدون ورود: فقط آنچه برای نمایش لازم است (بدون شناسهٔ اثر) */
  function publicRoute(app) {
    app.get("/api/public/landing", (req, res) => {
      const on = enabled();
      res.set("Cache-Control", "no-cache");
      res.json({ enabled: on, items: on ? selected().map(withThumbs).map(({ workId, ...rest }) => rest) : [] });
    });
  }

  /* مدیریت انتخاب‌ها: فقط مالک آرشیو (چون چیزی را عمومی می‌کند) */
  function ownerRoutes(app, { requireOwner, thumbs }) {
    app.get("/api/landing", requireOwner, (req, res) => res.json(state()));

    app.get("/api/landing/candidates", requireOwner, (req, res) => {
      const q = String(req.query.q || "").trim();
      const rows = db.prepare(`
        SELECT workId, url, title, project, MAX(featured) AS featured, MAX(workId) AS ord FROM (
          SELECT w.id AS workId, m.url AS url, w.title AS title, p.title AS project, w.featured AS featured
            FROM work_media m JOIN works w ON w.id=m.work_id JOIN projects p ON p.id=w.project_id
            LEFT JOIN templates t ON t.id=p.template_id WHERE COALESCE(t.hidden,0)=0
          UNION ALL
          SELECT w.id, w.url, w.title, p.title, w.featured FROM works w JOIN projects p ON p.id=w.project_id
            LEFT JOIN templates t ON t.id=p.template_id WHERE COALESCE(t.hidden,0)=0
        )
        WHERE url LIKE '/uploads/%'
          AND (url LIKE '%.mp4' OR url LIKE '%.mov' OR url LIKE '%.webm' OR url LIKE '%.mkv' OR url LIKE '%.m4v')
          AND (@q = '' OR title LIKE @like OR project LIKE @like)
        GROUP BY url ORDER BY featured DESC, ord DESC LIMIT 60`).all({ q, like: `%${q}%` });
      res.json(rows.filter((r) => VIDEO.test(r.url))
        .map((r) => withThumbs({ workId: r.workId, url: r.url, title: r.title || "", project: r.project || "" })));
    });

    app.put("/api/landing", requireOwner, (req, res) => {
      const body = req.body || {};
      if (Array.isArray(body.items)) {
        const seen = new Set();
        const clean = body.items.map(resolve).filter((x) => x && !seen.has(x.url) && seen.add(x.url)).slice(0, MAX);
        setSetting("landing_media", JSON.stringify(clean.map(({ workId, url }) => ({ workId, url }))));
        clean.forEach((x) => thumbs.warm(x.url));      // پوسترها آماده باشند
      }
      if (typeof body.enabled === "boolean") setSetting("landing_enabled", body.enabled ? "1" : "0");
      res.json(state());
    });
  }

  return { publicRoute, ownerRoutes };
}

module.exports = { create };

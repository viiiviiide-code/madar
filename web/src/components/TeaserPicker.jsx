import React, { useEffect, useMemo, useState } from "react";
import { X, Search, Check, Film } from "lucide-react";
import { api } from "../api";
import { toFa } from "../jalali";
import { VideoCover, mediaKind } from "./ProjectPage.jsx";
import { LazyMount } from "./Lazy.jsx";
import { orderWorks } from "./Vod.jsx";

/* انتخاب تیزر هدر فعالیت از میان ویدئوهای آثار همین فعالیت.
   تیزر فقط یک آدرس است (teaser_url)؛ با انتخاب، آدرسِ همان فایل ویدئوی اثر روی فعالیت ثبت می‌شود
   (فایلی کپی نمی‌شود و فایل‌ها هیچ‌وقت از دیسک پاک نمی‌شوند، پس تیزر با حذف اثر هم نمی‌شکند). */
const norm = (s) => String(s || "").replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/‌/g, " ").toLowerCase();

export default function TeaserPicker({ projectId, current, onPicked, onClose }) {
  const [works, setWorks] = useState(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(null);     // آدرسی که در حال ذخیره است
  const [err, setErr] = useState("");

  useEffect(() => {
    api.works({ projectId }).then((w) => setWorks(Array.isArray(w) ? orderWorks(w) : [])).catch(() => setWorks([]));
  }, [projectId]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // هر ویدئوی هر اثر یک گزینه است (اثرِ آلبومی ممکن است چند ویدئو داشته باشد)
  const options = useMemo(() => {
    const out = [];
    (works || []).forEach((w) => {
      const media = (w.media && w.media.length) ? w.media : (w.url ? [{ url: w.url, kind: w.type }] : []);
      const vids = media.filter((m) => mediaKind(m.url, m.kind) === "video");
      vids.forEach((m, i) => out.push({ key: `${w.id}:${i}`, url: m.url, title: w.title, part: vids.length > 1 ? i + 1 : 0 }));
    });
    return out;
  }, [works]);
  const shown = useMemo(() => {
    const t = norm(q).trim();
    return t ? options.filter((o) => norm(o.title).includes(t)) : options;
  }, [options, q]);

  const pick = async (url) => {
    if (busy) return;
    setBusy(url); setErr("");
    try {
      await api.updateProject(projectId, { teaser_url: url });
      onPicked(url);
    } catch (e) {
      setErr(e?.message || "ذخیره نشد؛ دوباره امتحان کنید.");
      setBusy(null);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card tpk-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="انتخاب تیزر از آثار">
        <div className="tp-head">
          <h3>انتخاب تیزر از آثار این فعالیت</h3>
          <button className="x-btn" onClick={onClose} title="بستن"><X size={18} /></button>
        </div>
        <p className="muted-sm">روی یکی از ویدئوها بزنید تا تیزر بالای صفحهٔ فعالیت شود.</p>

        {options.length > 6 && (
          <div className="tpk-search">
            <Search size={15} />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="جستجو در عنوان آثار…" aria-label="جستجو در عنوان آثار" />
            {q && <button className="x-btn" onClick={() => setQ("")} aria-label="پاک‌کردن"><X size={14} /></button>}
          </div>
        )}

        <div className="tpk-grid">
          {works === null && <p className="muted-sm">در حال بارگذاری…</p>}
          {works !== null && options.length === 0 && (
            <p className="muted-sm tpk-empty"><Film size={16} /> این فعالیت هنوز اثر ویدئویی ندارد.</p>
          )}
          {works !== null && options.length > 0 && shown.length === 0 && <p className="muted-sm">ویدئویی با این عنوان پیدا نشد.</p>}
          {shown.map((o) => {
            const on = o.url === current;
            return (
              <button key={o.key} className={`tpk-item ${on ? "on" : ""}`} onClick={() => pick(o.url)} disabled={!!busy}
                aria-pressed={on} title={o.title}>
                <span className="tpk-thumb">
                  <LazyMount rootMargin="200px 0px" placeholder={<span className="tpk-ph" />}>
                    <VideoCover url={o.url} className="tpk-img" />
                  </LazyMount>
                  {on && <span className="tpk-badge"><Check size={13} /> تیزر فعلی</span>}
                  {busy === o.url && <span className="tpk-badge saving">در حال ذخیره…</span>}
                </span>
                <span className="tpk-t">{o.title}{o.part ? ` — ویدئوی ${toFa(o.part)}` : ""}</span>
              </button>
            );
          })}
        </div>
        {err && <p className="ro-err">{err}</p>}
      </div>
    </div>
  );
}

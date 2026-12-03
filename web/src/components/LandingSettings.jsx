import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Plus, Check, ChevronRight, ChevronLeft, Search, ExternalLink, Video, RefreshCw } from "lucide-react";
import { api } from "../api";
import { toFa } from "../jalali";
import { ThumbImg } from "./Lazy.jsx";

/* انتخاب ویدئوهای صفحهٔ نخست (لندینگ) — فقط مالک آرشیو، چون این ویدئوها بدون ورود دیده می‌شوند */
function Thumb({ item }) {
  return <ThumbImg className="lps-img" url={item.url} w={480} alt="" loading="lazy" decoding="async" draggable="false" />;
}

export default function LandingSettings() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);

  useEffect(() => { api.landing().then(setData).catch((e) => setErr(e.message || "خطا")); }, []);

  const save = async (patch) => {
    setBusy(true); setErr("");
    try { setData(await api.saveLanding(patch)); return true; }
    catch (e) { setErr(e.message || "ذخیره نشد؛ دوباره امتحان کنید."); return false; }
    finally { setBusy(false); }
  };

  if (!data) return err ? <p className="ro-err">{err}</p> : <p className="muted-sm">در حال بارگذاری…</p>;
  const items = data.items;
  const move = (i, d) => {
    const next = [...items];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x);
    setData({ ...data, items: next });
    save({ items: next });
  };

  return (
    <div className="lps">
      <p className="muted-sm">ویدئوهای انتخاب‌شده <b>بدون ورود، برای همه</b> دیده می‌شوند. اگر چیزی انتخاب نشود، فقط موشن مدار نمایش داده می‌شود.</p>
      <div className="toggles">
        <button type="button" className={`tg ${data.enabled ? "on" : ""}`} aria-pressed={data.enabled} disabled={busy}
          onClick={() => save({ enabled: !data.enabled })}>
          <span className="tg-dot" /> نمایش صفحهٔ نخست پیش از ورود
        </button>
        <a className="btn ghost sm" href="/?intro=1" target="_blank" rel="noreferrer"><ExternalLink size={14} /> پیش‌نمایش</a>
      </div>

      {items.length > 0 && (
        <ol className="lps-list">
          {items.map((it, i) => (
            <li key={it.url} className="lps-item">
              <span className="lps-frame"><Thumb item={it} /></span>
              <span className="lps-t" title={it.title}><b>{it.title}</b><em>{it.project}</em></span>
              <span className="lps-acts">
                <button type="button" className="lps-ic" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={`جلو بردن «${it.title}»`} title="یکی جلوتر"><ChevronRight size={15} /></button>
                <button type="button" className="lps-ic" disabled={busy || i === items.length - 1} onClick={() => move(i, 1)} aria-label={`عقب بردن «${it.title}»`} title="یکی عقب‌تر"><ChevronLeft size={15} /></button>
                <button type="button" className="lps-ic del" disabled={busy} onClick={() => save({ items: items.filter((x) => x.url !== it.url) })} aria-label={`برداشتن «${it.title}»`} title="برداشتن"><X size={15} /></button>
              </span>
            </li>
          ))}
        </ol>
      )}

      <button type="button" className="btn gold sm" onClick={() => setPicking(true)} disabled={busy}>
        <Plus size={14} /> {items.length ? `افزودن یا تغییر ویدئوها (${toFa(items.length)} از ${toFa(data.max)})` : "انتخاب ویدئو"}
      </button>
      {err && <p className="ro-err">{err}</p>}

      {picking && <Picker initial={items} max={data.max} busy={busy} onClose={() => setPicking(false)}
        onSave={async (list) => { if (await save({ items: list })) setPicking(false); }} />}
    </div>
  );
}

function Picker({ initial, max, busy, onClose, onSave }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState(null);
  const [sel, setSel] = useState(initial);
  const [err, setErr] = useState("");
  const input = useRef(null);

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    let dead = false;
    const t = setTimeout(() => {
      api.landingCandidates(q).then((r) => { if (!dead) { setFound(r); setErr(""); } })
        .catch((e) => { if (!dead) { setFound([]); setErr(e.message || "خطا"); } });
    }, q ? 300 : 0);
    return () => { dead = true; clearTimeout(t); };
  }, [q]);
  useEffect(() => {
    const key = (e) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [busy]);

  const picked = new Map(sel.map((x, i) => [x.url, i + 1]));
  const full = sel.length >= max;
  const toggle = (it) => setSel((s) => (s.some((x) => x.url === it.url) ? s.filter((x) => x.url !== it.url) : s.length >= max ? s : [...s, it]));

  return createPortal(
    <div className="modal-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal-card lps-card" role="dialog" aria-modal="true" aria-label="انتخاب ویدئوهای صفحهٔ نخست">
        <div className="tp-head">
          <h3>ویدئوهای صفحهٔ نخست</h3>
          <button type="button" className="x-btn" onClick={onClose} disabled={busy} aria-label="بستن"><X size={18} /></button>
        </div>
        <label className="lps-search">
          <Search size={15} />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="جستجو در عنوان اثر یا فعالیت…" aria-label="جستجو" />
        </label>

        <div className="lps-grid">
          {found === null && <p className="muted-sm"><RefreshCw size={14} className="spin" /> در حال جستجو…</p>}
          {found?.length === 0 && !err && <p className="muted-sm">ویدئویی با این عبارت پیدا نشد. عبارت دیگری بنویسید.</p>}
          {found?.map((it) => {
            const n = picked.get(it.url);
            return (
              <button type="button" key={it.url} className={`lps-pick ${n ? "on" : ""}`} aria-pressed={!!n} disabled={!n && full} onClick={() => toggle(it)}>
                <span className="lps-frame">
                  <Video size={20} className="lps-ph" />
                  <Thumb item={it} />
                  {n ? <span className="lps-n"><Check size={12} /> {toFa(n)}</span> : null}
                </span>
                <b>{it.title}</b><em>{it.project}</em>
              </button>
            );
          })}
        </div>
        {err && <p className="ro-err">{err}</p>}

        <div className="dp-actions lps-foot">
          <span className="muted-sm">{toFa(sel.length)} از {toFa(max)} انتخاب شده{full ? "؛ برای افزودن، یکی را بردارید" : ""}</span>
          <button type="button" className="btn ghost sm" onClick={onClose} disabled={busy}>انصراف</button>
          <button type="button" className="btn gold sm" onClick={() => onSave(sel)} disabled={busy}>{busy ? "در حال ذخیره…" : "ذخیره"}</button>
        </div>
      </div>
    </div>,
    document.body
  );
}

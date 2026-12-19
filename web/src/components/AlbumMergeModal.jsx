import React, { useState } from "react";
import { X, ArrowUp, ArrowDown, Images, Star, Music } from "lucide-react";
import { api } from "../api";
import { toFa } from "../jalali";
import { ThumbImg } from "./Lazy.jsx";
import { VideoCover, mediaKind, albumCount } from "./ProjectPage.jsx";

/* ساخت آلبوم از چند اثر انتخاب‌شده (مدیر).
   اولین اثرِ فهرست «اثر اصلی» است: عنوان و مشخصاتش می‌ماند و فایل‌های بقیه به ترتیب فهرست به آن اضافه می‌شود.
   اثرهای دیگر از فهرست حذف می‌شوند (فایل‌ها پاک نمی‌شوند). */
function Mini({ w }) {
  const k = w.url ? mediaKind(w.url, w.type) : null;
  if (k === "video") return <VideoCover url={w.url} className="am-thumb" />;
  if (k === "image") return <ThumbImg url={w.url} w={480} className="am-thumb" loading="lazy" decoding="async" />;
  return <div className="am-thumb ph">{k === "audio" ? <Music size={18} /> : <Images size={18} />}</div>;
}

export default function AlbumMergeModal({ projectId, works, onClose, onDone }) {
  const [list, setList] = useState(() => works);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const move = (i, d) => setList((l) => {
    const j = i + d; if (j < 0 || j >= l.length) return l;
    const n = [...l]; [n[i], n[j]] = [n[j], n[i]]; return n;
  });
  const total = list.reduce((s, w) => s + Math.max(1, (w.media || []).length || (w.url ? 1 : 0)), 0);

  const go = async () => {
    setBusy(true); setErr("");
    try { const r = await api.mergeWorks(projectId, list.map((w) => w.id)); onDone?.(r); }
    catch (e) { setErr(e.message || "ساخت آلبوم ناموفق بود."); setBusy(false); }
  };

  return (
    <div className="modal-overlay" onClick={busy ? undefined : onClose}>
      <div className="modal-card am-card" onClick={(e) => e.stopPropagation()}>
        <div className="tp-head">
          <h3 style={{ display: "flex", alignItems: "center", gap: 8 }}><Images size={17} /> ساخت آلبوم از {toFa(list.length)} اثر</h3>
          <button className="x-btn" onClick={onClose} disabled={busy}><X size={18} /></button>
        </div>
        <p className="muted-sm">
          اولین اثر «اثر اصلی» است: عنوان و مشخصاتش می‌ماند و فایل‌های بقیه به ترتیب این فهرست پشت سرش می‌آید. با فلش‌ها ترتیب (و اثر اصلی) را عوض کن.
        </p>
        <div className="am-list">
          {list.map((w, i) => (
            <div key={w.id} className={`am-row ${i === 0 ? "is-main" : ""}`}>
              <span className="am-num">{toFa(i + 1)}</span>
              <Mini w={w} />
              <div className="am-main">
                <b dir="auto">{w.title}</b>
                <span className="muted-sm">
                  {i === 0 ? <><Star size={11} fill="currentColor" /> اثر اصلی · </> : "به اثر اصلی اضافه می‌شود · "}
                  {toFa(Math.max(albumCount(w), w.url ? 1 : 0))} فایل
                </span>
              </div>
              <div className="am-move">
                <button className="mini" disabled={i === 0 || busy} onClick={() => move(i, -1)} title="بالاتر"><ArrowUp size={14} /></button>
                <button className="mini" disabled={i === list.length - 1 || busy} onClick={() => move(i, 1)} title="پایین‌تر"><ArrowDown size={14} /></button>
              </div>
            </div>
          ))}
        </div>
        <div className="am-note">
          نتیجه: یک اثر با حدود {toFa(total)} فایل. {toFa(list.length - 1)} اثر دیگر از فهرست حذف می‌شود؛ خودِ فایل‌ها پاک نمی‌شوند.
          کلیدواژه‌ها و نوع‌ها ترکیب می‌شود، بازدیدها جمع می‌شود. لینک اشتراک‌گذاری اثرهای حذف‌شده از کار می‌افتد.
        </div>
        {err && <p className="import-log" style={{ color: "var(--coral)" }}>{err}</p>}
        <div className="batch-actions">
          <button className="btn ghost sm" onClick={onClose} disabled={busy}>انصراف</button>
          <button className="btn gold sm" onClick={go} disabled={busy || list.length < 2}>
            <Images size={14} /> {busy ? "در حال ساخت…" : "ساخت آلبوم"}
          </button>
        </div>
      </div>
    </div>
  );
}

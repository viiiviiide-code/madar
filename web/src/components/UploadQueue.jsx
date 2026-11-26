import React, { useEffect, useRef, useState } from "react";
import { Upload, X, RotateCw, Check, ChevronDown, ChevronUp, AlertCircle, Clock } from "lucide-react";
import { useUploads, isActive, cancel, retry, remove, clearFinished } from "../uploads";
import { toFa } from "../jalali";

const fmtSize = (b) => {
  if (!b) return "";
  if (b >= 1024 * 1024 * 1024) return toFa((b / 1024 / 1024 / 1024).toFixed(1)) + " گیگ";
  if (b >= 1024 * 1024) return toFa((b / 1024 / 1024).toFixed(1)) + " مگ";
  return toFa(Math.max(1, Math.round(b / 1024))) + " کیلو";
};

/* پنل شناور صف بارگذاری — در همهٔ صفحه‌ها دیده می‌شود */
export default function UploadQueue({ onOpen }) {
  const tasks = useUploads();
  const [open, setOpen] = useState(true);
  const activeCount = tasks.filter(isActive).length;
  const errCount = tasks.filter((t) => t.status === "error").length;
  const prevActive = useRef(activeCount);

  // a new upload pops the panel open so the user sees it was queued
  useEffect(() => {
    if (activeCount > prevActive.current) setOpen(true);
    prevActive.current = activeCount;
  }, [activeCount]);

  if (!tasks.length) return null;

  const cur = tasks.find((t) => t.status === "uploading");
  const head = activeCount
    ? `در حال بارگذاری — ${toFa(activeCount)} فایل مانده${cur ? ` · ${toFa(cur.pct)}٪` : ""}`
    : errCount
      ? `${toFa(errCount)} بارگذاری ناموفق`
      : "همهٔ بارگذاری‌ها تمام شد";

  return (
    <div className={`uq ${open ? "open" : ""}`} role="region" aria-label="صف بارگذاری">
      <div className="uq-head">
        <button className="uq-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {activeCount ? <Upload size={15} className="uq-pulse" /> : errCount ? <AlertCircle size={15} className="uq-err-ic" /> : <Check size={15} className="uq-ok-ic" />}
          <span className="uq-title">{head}</span>
          {open ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
        </button>
        {!activeCount && (
          <button className="uq-x" title="بستن" onClick={clearFinished}><X size={14} /></button>
        )}
      </div>
      {cur && !open && (
        <div className="uq-mini-bar"><span style={{ width: cur.pct + "%" }} /></div>
      )}
      {open && (
        <div className="uq-list">
          {tasks.map((t) => (
            <div key={t.id} className={`uq-item s-${t.status}`}>
              <div className="uq-row">
                <span className="uq-st">
                  {t.status === "uploading" ? <Upload size={13} />
                    : t.status === "queued" ? <Clock size={13} />
                    : t.status === "done" ? <Check size={13} />
                    : t.status === "error" ? <AlertCircle size={13} />
                    : <X size={13} />}
                </span>
                <span className="uq-name" title={t.name} dir="auto">{t.name}</span>
                <span className="uq-meta">
                  {t.status === "uploading" ? `${toFa(t.pct)}٪`
                    : t.status === "queued" ? "در صف"
                    : t.status === "canceled" ? "لغو شد"
                    : fmtSize(t.size)}
                </span>
                {isActive(t) && <button className="uq-btn" title="لغو" onClick={() => cancel(t.id)}><X size={13} /></button>}
                {t.status === "error" && t.file && <button className="uq-btn" title="تلاش دوباره" onClick={() => retry(t.id)}><RotateCw size={13} /></button>}
                {!isActive(t) && <button className="uq-btn" title="حذف از فهرست" onClick={() => remove(t.id)}><X size={13} /></button>}
              </div>
              {t.status === "uploading" && (
                <div className="uq-bar"><span style={{ width: t.pct + "%" }} /></div>
              )}
              <div className="uq-sub">
                {t.target.view && onOpen
                  ? <button className="uq-target" onClick={() => onOpen(t.target.view)}>{t.target.label}</button>
                  : <span>{t.target.label}</span>}
                {t.status === "error" && <span className="uq-msg err"> — {t.error}</span>}
                {t.status === "queued" && t.error && <span className="uq-msg"> — {t.error}</span>}
                {t.status === "done" && t.note && <span className="uq-msg ok"> — {t.note}</span>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useRef, useState } from "react";
import { GripVertical, ChevronUp, ChevronDown, X, Save, Film } from "lucide-react";
import { api } from "../api";
import { toFa, formatJalaliMonth } from "../jalali";

/* تغییر ترتیب با کشیدن و رها کردن — پیش‌فرض برای فعالیت‌های یک تمپلیت؛ با پراپ‌های اختیاری
   (heading / saveOrder / thumbOf / subOf / hint) برای آثار یک فعالیت هم استفاده می‌شود.
   با موس و لمس کار می‌کند (Pointer Events) و دکمه‌های بالا/پایین هم برای صفحه‌کلید دارد.
   ترتیب فقط با «ذخیره» ثبت می‌شود. */
export default function ReorderActivities({
  templateId, templateLabel, items, onSaved, onClose,
  heading, hint, saveOrder,
  thumbOf = (p) => p.cover_url,
  subOf = (p) => (p.start_date ? formatJalaliMonth(p.start_date) : "بدون تاریخ"),
}) {
  const [list, setList] = useState(items);
  const [dragId, setDragId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const listRef = useRef(null);
  const drag = useRef(null);          // { id, pointerId, offsetY }
  const [ghostY, setGhostY] = useState(0);

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !drag.current) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const changed = list.some((p, i) => p.id !== items[i]?.id);
  const move = (from, to) => setList((l) => {
    if (to < 0 || to >= l.length || from === to) return l;
    const n = [...l]; const [x] = n.splice(from, 1); n.splice(to, 0, x); return n;
  });

  // pointer drag: the row follows the pointer; the list reorders as it passes other rows' middles
  const onDown = (e, id) => {
    if (e.button !== undefined && e.button !== 0) return;
    const row = e.currentTarget.closest(".ro-row");
    const rect = row.getBoundingClientRect();
    drag.current = { id, pointerId: e.pointerId, offsetY: e.clientY - rect.top, startTop: rect.top };
    setGhostY(0);
    setDragId(id);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  };
  const onMove = (e) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    const rows = Array.from(listRef.current?.querySelectorAll(".ro-row") || []);
    const from = list.findIndex((p) => p.id === d.id);
    let to = from;
    rows.forEach((r, i) => {
      if (i === from) return;
      const b = r.getBoundingClientRect();
      const mid = b.top + b.height / 2;
      if (i < from && e.clientY < mid) to = Math.min(to, i);
      if (i > from && e.clientY > mid) to = Math.max(to, i);
    });
    if (to !== from) {
      move(from, to);
      // keep the dragged row under the pointer after it jumps to its new slot
      const after = rows[to]?.getBoundingClientRect();
      if (after) d.startTop = after.top;
    }
    setGhostY(e.clientY - d.offsetY - d.startTop);
    // scroll the list when dragging near its edges
    const box = listRef.current.getBoundingClientRect();
    if (e.clientY < box.top + 40) listRef.current.scrollTop -= 12;
    else if (e.clientY > box.bottom - 40) listRef.current.scrollTop += 12;
  };
  const onUp = (e) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    drag.current = null;
    setDragId(null);
    setGhostY(0);
  };

  const save = async () => {
    setBusy(true); setErr("");
    try {
      const ids = list.map((p) => p.id);
      await (saveOrder ? saveOrder(ids) : api.reorderActivities(templateId, ids));
      onSaved();
    } catch (e) {
      setErr(e?.message || "ذخیره نشد");
      setBusy(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={() => !drag.current && onClose()}>
      <div className="modal-card ro-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={heading || "تغییر ترتیب فعالیت‌ها"}>
        <div className="tp-head">
          <h3>{heading || `ترتیب فعالیت‌های «${templateLabel}»`}</h3>
          <button className="x-btn" onClick={onClose} title="بستن"><X size={18} /></button>
        </div>
        <p className="muted-sm">{hint || "فعالیت‌ها را از دستگیره بکشید و جابه‌جا کنید (یا با دکمه‌های بالا/پایین)، بعد «ذخیره» بزنید."}</p>

        <div className="ro-list" ref={listRef} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          {list.map((p, i) => (
            <div key={p.id} className={`ro-row ${dragId === p.id ? "dragging" : ""}`}
              style={dragId === p.id ? { transform: `translateY(${ghostY}px)` } : undefined}>
              <button className="ro-handle" aria-label={`جابه‌جا کردن «${p.title}»`} title="بکشید"
                onPointerDown={(e) => onDown(e, p.id)}>
                <GripVertical size={18} />
              </button>
              <span className="ro-num">{toFa(i + 1)}</span>
              {thumbOf(p)
                ? <img className="ro-thumb" src={thumbOf(p)} alt="" draggable={false} loading="lazy"
                    onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} />
                : <span className="ro-thumb ph"><Film size={16} /></span>}
              <span className="ro-text">
                <b>{p.title}</b>
                <small>{subOf(p)}</small>
              </span>
              <span className="ro-arrows">
                <button onClick={() => move(i, i - 1)} disabled={i === 0} title="بالاتر" aria-label="بالاتر"><ChevronUp size={15} /></button>
                <button onClick={() => move(i, i + 1)} disabled={i === list.length - 1} title="پایین‌تر" aria-label="پایین‌تر"><ChevronDown size={15} /></button>
              </span>
            </div>
          ))}
        </div>

        {err && <p className="ro-err">{err}</p>}
        <div className="dp-actions">
          <button className="btn ghost sm" onClick={onClose} disabled={busy}>انصراف</button>
          <button className="btn gold sm" onClick={save} disabled={!changed || busy}>
            <Save size={14} /> {busy ? "در حال ذخیره…" : "ذخیرهٔ ترتیب"}
          </button>
        </div>
      </div>
    </div>
  );
}

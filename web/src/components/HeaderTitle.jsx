import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pencil, Check, X, RotateCcw } from "lucide-react";

/* عنوان هدر بالا: به‌طور پیش‌فرض نام تمپلیت فعلی را نشان می‌دهد و مدیر می‌تواند
   همان‌جا متن دلخواه بنویسد. متن هرچقدر بلند باشد کامل (چندخطی) نمایش داده می‌شود.
   - title       : متنی که نمایش داده می‌شود (متن دلخواه یا نام تمپلیت)
   - defaultTitle: نام خود تمپلیت (برای «بازگشت به نام تمپلیت»)
   - custom      : آیا متن دلخواه ثبت شده است
   - canEdit     : اجازهٔ ویرایش
   - onSave(text): ذخیره؛ متن خالی یعنی برگشت به نام تمپلیت
   - onClick     : کلیک روی عنوان (رفتن به صفحهٔ اول همان حالت) */
export default function HeaderTitle({ title, defaultTitle, custom, canEdit, onSave, onClick }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const taRef = useRef(null);

  // leaving the template (or switching to another) closes the editor
  useEffect(() => { setEditing(false); setErr(""); }, [defaultTitle]);

  // grow the textarea with its content so long text stays fully visible
  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = ta.scrollHeight + "px";
  }, [draft, editing]);

  const start = () => {
    setDraft(title || "");
    setErr("");
    setEditing(true);
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
    });
  };
  const save = async (text) => {
    const v = String(text ?? draft).replace(/\s+/g, " ").trim();
    // typing the template's own name back counts as "no custom text"
    const next = v === (defaultTitle || "") ? "" : v;
    setBusy(true);
    try {
      await onSave(next);
      setEditing(false);
    } catch (e) {
      setErr(e?.message || "ذخیره نشد");
    } finally {
      setBusy(false);
    }
  };

  if (editing) {
    return (
      <div className="brand brand-editing">
        <span className="brand-mark" />
        <div className="brand-edit">
          <textarea
            ref={taRef} className="brand-input" rows={1} value={draft} maxLength={500}
            placeholder={defaultTitle || "عنوان هدر"} disabled={busy}
            onChange={(e) => setDraft(e.target.value.replace(/\n/g, " "))}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); save(); }
              if (e.key === "Escape") { e.preventDefault(); setEditing(false); }
            }}
            aria-label="عنوان هدر"
          />
          <div className="brand-edit-actions">
            <button className="brand-act ok" onClick={() => save()} disabled={busy} title="ذخیره (Enter)"><Check size={15} /></button>
            <button className="brand-act" onClick={() => setEditing(false)} disabled={busy} title="انصراف (Esc)"><X size={15} /></button>
            {custom && (
              <button className="brand-act text" onClick={() => save("")} disabled={busy} title="برگشت به نام تمپلیت">
                <RotateCcw size={13} /> نام تمپلیت
              </button>
            )}
            {err && <span className="brand-err">{err}</span>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="brand-wrap">
      <button className="brand" onClick={onClick}>
        <span className="brand-mark" />
        {title && <b className="brand-title">{title}</b>}
      </button>
      {canEdit && title && (
        <button className="brand-pencil" onClick={start} title="ویرایش عنوان هدر" aria-label="ویرایش عنوان هدر">
          <Pencil size={14} />
        </button>
      )}
    </div>
  );
}

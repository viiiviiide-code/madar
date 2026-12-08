import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X, RefreshCw, Check, Link2, Plus, Pencil, Minus, ShieldCheck } from "lucide-react";
import { api } from "../api";
import { toFa, formatJalali } from "../jalali";

/* «آپدیت از نسخهٔ اصلی» برای کپیِ یک تمپلیت: اول پیش‌نمایش تغییرات، بعد اعمال.
   اگر کپی هنوز به نسخهٔ اصلی وصل نیست (کپی‌های قدیمی)، مالک آرشیو اینجا وصلش می‌کند. */

const timeOf = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d) ? "" : toFa(d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tehran" }));
};
const when = (iso) => (iso ? `${formatJalali(iso.slice(0, 10))}، ساعت ${timeOf(iso)}` : "—");

function Summary({ r }) {
  const items = [
    [r.added.activities, "فعالیت جدید", "add"],
    [r.added.works, "اثر جدید", "add"],
    [r.added.files, "فایل جدید در آثار موجود", "add"],
    [r.updated.activities, "فعالیتِ به‌روزشده", "upd"],
    [r.updated.works, "اثرِ به‌روزشده", "upd"],
    [r.removed.works, "اثرِ حذف‌شده در نسخهٔ اصلی", "del"],
    [r.removed.files, "فایلِ حذف‌شده در نسخهٔ اصلی", "del"],
    [r.removed.activities, "فعالیتِ حذف‌شده در نسخهٔ اصلی", "del"],
  ].filter(([n]) => n > 0);
  const Icon = { add: Plus, upd: Pencil, del: Minus };
  return (
    <ul className="ts-sum">
      {items.map(([n, label, k]) => {
        const I = Icon[k];
        return <li key={label} className={`ts-${k}`}><I size={13} /><b>{toFa(n)}</b> {label}</li>;
      })}
    </ul>
  );
}

function ActivityRows({ list }) {
  if (!list.length) return null;
  const bits = (a) => [
    a.isNew && "فعالیت جدید",
    a.updatedInfo && "مشخصات فعالیت",
    a.newWorks && `${toFa(a.newWorks)} اثر جدید`,
    a.updatedWorks && `${toFa(a.updatedWorks)} اثر به‌روز`,
    a.newFiles && `${toFa(a.newFiles)} فایل جدید`,
    a.removedWorks && `${toFa(a.removedWorks)} اثر حذف`,
    a.removedFiles && `${toFa(a.removedFiles)} فایل حذف`,
    a.removed && "حذف فعالیت",
    a.kept && `${toFa(a.kept)} مورد ویرایش‌شده دست نمی‌خورد`,
  ].filter(Boolean);
  return (
    <div className="ts-acts">
      {list.map((a, i) => (
        <div key={i} className="ts-act">
          <span className="ts-act-title" title={a.title}>{a.title || "—"}</span>
          <span className="ts-act-bits">{bits(a).join("، ")}</span>
        </div>
      ))}
    </div>
  );
}

export default function TemplateSync({ template, isOwner, onClose, onSynced }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [srcId, setSrcId] = useState("");

  const load = () => {
    setErr(""); setData(null);
    api.templateSyncPreview(template.id).then(setData).catch((e) => setErr(e.message || "خطا"));
  };
  useEffect(load, [template.id]);

  const link = async () => {
    if (!srcId) return;
    setBusy(true); setErr("");
    try { setData(await api.linkTemplateSource(template.id, Number(srcId))); }
    catch (e) { setErr(e.message || "وصل نشد"); }
    finally { setBusy(false); }
  };
  const apply = async () => {
    setBusy(true); setErr("");
    try { const r = await api.templateSyncApply(template.id); setDone(r); onSynced?.(); }
    catch (e) { setErr(e.message || "آپدیت انجام نشد"); }
    finally { setBusy(false); }
  };

  const close = () => !busy && onClose();
  let body;
  if (err && !data) body = <p className="ro-err">{err}</p>;
  else if (!data) body = <p className="muted-sm ts-loading"><RefreshCw size={14} className="spin" /> در حال مقایسه با نسخهٔ اصلی…</p>;
  else if (!data.linked) {
    body = isOwner ? (
      <>
        <p className="muted-sm">
          این تمپلیت هنوز به نسخهٔ اصلی‌اش وصل نیست (پیش از این امکان کپی شده). نسخهٔ اصلی را انتخاب کنید؛
          فعالیت‌ها با عنوان و آثار با فایل‌هایشان جفت می‌شوند. هرجا کپی با اصلی فرق دارد، فرض می‌شود کاربر آن را
          ویرایش کرده و دست نمی‌خورد.
        </p>
        <label className="dp-lbl">نسخهٔ اصلی</label>
        <select className="full-select" value={srcId} disabled={busy} onChange={(e) => setSrcId(e.target.value)}>
          <option value="">— انتخاب تمپلیت اصلی —</option>
          {data.candidates.map((t) => (
            <option key={t.id} value={t.id}>{t.label}{t.locked ? " (قفل)" : ""}{t.hidden ? " (پنهان)" : ""}</option>
          ))}
        </select>
        {err && <p className="ro-err">{err}</p>}
        <div className="dp-actions">
          <button className="btn ghost sm" onClick={close} disabled={busy}>انصراف</button>
          <button className="btn gold sm" onClick={link} disabled={!srcId || busy}><Link2 size={14} /> {busy ? "در حال وصل کردن…" : "وصل کن"}</button>
        </div>
      </>
    ) : (
      <p className="muted-sm">این تمپلیت به نسخهٔ اصلی وصل نیست. مالک آرشیو باید یک‌بار آن را وصل کند.</p>
    );
  } else if (done) {
    body = (
      <>
        <p className="um-copy-ok"><Check size={16} /> {done.changes ? "تغییرات نسخهٔ اصلی به این کپی اضافه شد." : "چیزی برای آپدیت نبود."}</p>
        {done.changes > 0 && <Summary r={done} />}
        <div className="dp-actions"><button className="btn gold sm" onClick={onClose}>بستن</button></div>
      </>
    );
  } else {
    body = (
      <>
        <p className="ts-src">
          نسخهٔ اصلی: <b>«{data.source.label}»</b>
          <span className="muted-sm ts-when">آخرین آپدیت: {when(data.synced_at)}</span>
        </p>
        {data.changes > 0 ? (
          <>
            <Summary r={data} />
            <ActivityRows list={data.activities} />
          </>
        ) : (
          <p className="um-copy-ok"><Check size={16} /> این کپی با نسخهٔ اصلی به‌روز است.</p>
        )}
        {data.kept > 0 && (
          <p className="ts-kept"><ShieldCheck size={14} /> {toFa(data.kept)} مورد در این کپی ویرایش شده؛ نسخهٔ این کپی می‌ماند و از اصلی رونویسی نمی‌شود.</p>
        )}
        <p className="muted-sm ts-note">
          فقط فعالیت، اثر و فایلِ تازهٔ نسخهٔ اصلی اضافه می‌شود. متن، مشخصات و فایل‌هایی که در این کپی ویرایش یا حذف کرده‌اید تغییر نمی‌کند و چیزی از آن پاک نمی‌شود.
        </p>
        {err && <p className="ro-err">{err}</p>}
        <div className="dp-actions">
          <button className="btn ghost sm" onClick={close} disabled={busy}>{data.changes ? "انصراف" : "بستن"}</button>
          {data.changes > 0 && (
            <button className="btn gold sm" onClick={apply} disabled={busy}>
              <RefreshCw size={14} className={busy ? "spin" : ""} /> {busy ? "در حال آپدیت…" : "آپدیت کن"}
            </button>
          )}
        </div>
      </>
    );
  }

  return createPortal(
    <div className="modal-overlay" onClick={close}>
      <div className="modal-card um-copy ts-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="آپدیت از نسخهٔ اصلی">
        <div className="tp-head">
          <h3><RefreshCw size={16} /> آپدیت «{template.label}» از نسخهٔ اصلی</h3>
          <button className="x-btn" onClick={close} disabled={busy} title="بستن"><X size={18} /></button>
        </div>
        {body}
      </div>
    </div>,
    document.body
  );
}

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { UploadCloud, X, Check, Trash2, Film, Music, Image as ImageIcon, Layers, Save, AlertCircle } from "lucide-react";
import { api } from "../api";
import { toFa } from "../jalali";
import KeywordInput from "./KeywordInput.jsx";
import JalaliInput from "./JalaliInput.jsx";
import { VideoThumb } from "./ProjectPage.jsx";
import { enqueue, registerTarget, useUploads, isActive, cancelTarget } from "../uploads";

/* آپلود گروهی: چند فایل (ویدئو/عکس/صوت) یکجا با درگ‌اند‌دراپ یا انتخاب، هر فایل یک اثر.
   فایل‌ها از صف سراسری آپلود فرستاده می‌شوند (با رفتن به صفحهٔ دیگر قطع نمی‌شوند) و
   برای هرکدام یک کارت هست که اطلاعاتش را وارد می‌کنی و «ثبت» می‌زنی.
   فهرست کارت‌ها برای هر فعالیت در localStorage می‌ماند تا بستن پنل یا رفتن به صفحهٔ
   دیگر چیزی را از بین نبرد. */

const keyOf = (pid) => `madar_batch_${pid}`;
const taskKey = (pid, rid) => `batch:${pid}:${rid}`;
const readBatch = (pid) => { try { return JSON.parse(localStorage.getItem(keyOf(pid)) || "null"); } catch { return null; } };
const writeBatch = (pid, v) => { try { localStorage.setItem(keyOf(pid), JSON.stringify(v)); } catch {} };

export const batchCount = (pid) => (readBatch(pid)?.rows || []).length;

const VIDEO = /\.(mp4|webm|mov|mkv|avi|m4v|ogv)$/i;
const AUDIO = /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus)$/i;
const IMAGE = /\.(jpe?g|png|gif|webp|bmp|svg|avif)$/i;
function kindOf(file) {
  const t = file.type || "";
  if (t.startsWith("video") || VIDEO.test(file.name)) return "video";
  if (t.startsWith("audio") || AUDIO.test(file.name)) return "audio";
  if (t.startsWith("image") || IMAGE.test(file.name)) return "image";
  return null;   // not a media file — skipped
}
export const isMediaFile = (f) => !!kindOf(f);

const stripExt = (name) => String(name || "").replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
const emptyShared = { type: "", axis: "", campaign: "", event_date: null, keywords: [] };

export default function BatchUpload({ projectId, types, incoming, onIncomingTaken, onAdded, onClose }) {
  const saved = readBatch(projectId);
  const [rows, setRows] = useState(() => saved?.rows || []);
  const [shared, setShared] = useState(() => ({ ...emptyShared, ...(saved?.shared || {}) }));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [axisList, setAxisList] = useState([]);
  const [campList, setCampList] = useState([]);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef(null);
  const tasks = useUploads();

  useEffect(() => { writeBatch(projectId, { rows, shared }); }, [rows, shared, projectId]);
  useEffect(() => {
    api.fieldValues("axis").then((v) => setAxisList(Array.isArray(v) ? v : [])).catch(() => {});
    api.fieldValues("campaign").then((v) => setCampList(Array.isArray(v) ? v : [])).catch(() => {});
  }, []);

  const flash = (m) => { setMsg(m); setTimeout(() => setMsg(""), 3500); };
  const typeFor = (kind) => shared.type || (types.some((t) => t.key === kind) ? kind : (types[0]?.key || kind));
  const patchRow = (rid, p) => setRows((rs) => rs.map((r) => (r.rid === rid ? { ...r, ...p } : r)));

  // finished uploads land in the matching card; when this panel isn't open the queue
  // writes them into the saved batch instead (fallback below)
  const pendingKeys = rows.filter((r) => !r.url).map((r) => r.rid).join(",");
  useLayoutEffect(() => {
    const offs = rows.filter((r) => !r.url).map((r) =>
      registerTarget(taskKey(projectId, r.rid), (item) => patchRow(r.rid, { url: item.url })));
    return () => offs.forEach((off) => off());
  }, [pendingKeys, projectId]);

  // safety net: a finished upload whose card missed the hand-off still gets its address
  useEffect(() => {
    rows.forEach((r) => {
      if (r.url) return;
      const t = tasks.find((x) => x.target.key === taskKey(projectId, r.rid) && x.status === "done" && x.url);
      if (t) patchRow(r.rid, { url: t.url });
    });
  }, [tasks]);

  const addFiles = (fileList) => {
    const files = Array.from(fileList || []);
    const media = files.filter(isMediaFile);
    const skipped = files.length - media.length;
    if (!media.length) { if (skipped) flash("فقط ویدئو، عکس یا فایل صوتی پذیرفته می‌شود."); return; }
    const base = Date.now();
    const newRows = media.map((file, i) => {
      const kind = kindOf(file);
      return {
        rid: `${base}-${i}-${Math.round(Math.random() * 1e6)}`,
        name: file.name, size: file.size, kind, url: null,
        title: stripExt(file.name), type: typeFor(kind),
        axis: shared.axis, campaign: shared.campaign, event_date: shared.event_date,
        keywords: [...(shared.keywords || [])], descr: "",
      };
    });
    setRows((rs) => [...rs, ...newRows]);
    newRows.forEach((row, i) => {
      const pid = projectId, rid = row.rid;
      enqueue([media[i]], {
        key: taskKey(pid, rid),
        label: `آپلود گروهی — ${row.name}`,
        view: { name: "project", id: pid },
        makeItem: (file, url) => ({ url, kind: row.kind }),
        mountedNote: "آماده است؛ اطلاعاتش را وارد و «ثبت» کنید.",
        fallback: (item) => {
          const b = readBatch(pid);
          if (!b || !(b.rows || []).some((r) => r.rid === rid)) return "کارت این فایل حذف شده بود؛ اثری ساخته نشد.";
          b.rows = b.rows.map((r) => (r.rid === rid ? { ...r, url: item.url } : r));
          writeBatch(pid, b);
          return "آماده است؛ در صفحهٔ فعالیت، «آپلود گروهی» را باز کنید و اطلاعاتش را وارد کنید.";
        },
      });
    });
    if (skipped) flash(`${toFa(skipped)} فایل غیرچندرسانه‌ای نادیده گرفته شد.`);
  };

  // files dropped on the activity page (outside this panel) are handed over once
  useEffect(() => {
    if (incoming && incoming.length) { addFiles(incoming); onIncomingTaken?.(); }
  }, [incoming]);

  const statusOf = (r) => {
    if (r.url) return { s: "ready" };
    const t = [...tasks].reverse().find((x) => x.target.key === taskKey(projectId, r.rid));
    if (t && isActive(t)) return { s: t.status, pct: t.pct };
    if (t && t.status === "error") return { s: "error", err: t.error };
    if (t && t.status === "done") return { s: "queued" };   // address arrives via the effect above
    return { s: "lost" };   // e.g. page was refreshed mid-upload
  };

  const removeRow = (rid) => {
    cancelTarget(taskKey(projectId, rid));
    setRows((rs) => rs.filter((r) => r.rid !== rid));
  };

  const submitRow = async (r) => {
    const payload = {
      type: r.type || typeFor(r.kind), title: r.title.trim(), axis: r.axis || "", campaign: r.campaign || "",
      descr: r.descr || "", event_date: r.event_date || null, keywords: r.keywords || [], featured: 0,
      project_id: projectId, media: [{ url: r.url, kind: r.kind }], url: r.url,
    };
    await api.addWork(payload);
    // drop the card from storage right away too: if the panel was closed while saving,
    // the state update below never lands and the card must not come back (no duplicates)
    const b = readBatch(projectId);
    if (b) writeBatch(projectId, { ...b, rows: (b.rows || []).filter((x) => x.rid !== r.rid) });
    setRows((rs) => rs.filter((x) => x.rid !== r.rid));
  };
  const saveOne = async (r) => {
    patchRow(r.rid, { saving: true });
    try { await submitRow(r); onAdded?.(); flash("اثر ثبت شد ✓"); }
    catch (e) { patchRow(r.rid, { saving: false }); flash(e.message || "ثبت ناموفق بود."); }
  };
  const ready = rows.filter((r) => r.url && r.title.trim());
  const saveAll = async () => {
    setBusy(true);
    let ok = 0, fail = 0;
    for (const r of ready) {
      try { await submitRow(r); ok++; } catch { fail++; }
    }
    setBusy(false);
    if (ok) onAdded?.();
    flash(fail ? `${toFa(ok)} اثر ثبت شد، ${toFa(fail)} ناموفق.` : `${toFa(ok)} اثر ثبت شد ✓`);
  };

  const applyShared = () => {
    setRows((rs) => rs.map((r) => ({
      ...r,
      ...(shared.type ? { type: shared.type } : {}),
      ...(shared.axis ? { axis: shared.axis } : {}),
      ...(shared.campaign ? { campaign: shared.campaign } : {}),
      ...(shared.event_date ? { event_date: shared.event_date } : {}),
      ...(shared.keywords?.length ? { keywords: Array.from(new Set([...(r.keywords || []), ...shared.keywords])) } : {}),
    })));
    flash("مشخصات مشترک روی همهٔ کارت‌ها اعمال شد.");
  };

  const TypeChips = ({ value, onChange, allowEmpty }) => {
    const sel = String(value || "").split(",").filter(Boolean);
    return (
      <div className="type-multi">
        {types.map((t) => {
          const on = sel.includes(t.key);
          return (
            <button key={t.key} type="button" className={`type-chip ${on ? "on" : ""}`}
              onClick={() => {
                const s = new Set(sel);
                if (s.has(t.key)) s.delete(t.key); else s.add(t.key);
                const v = Array.from(s).join(",");
                if (v || allowEmpty) onChange(v);
              }}>
              {t.label}
            </button>
          );
        })}
      </div>
    );
  };

  const onDrop = (e) => {
    e.preventDefault(); e.stopPropagation(); setDragOver(false);
    addFiles(e.dataTransfer?.files);
  };

  return (
    <div className="batch">
      <div className="batch-head">
        <h3><Layers size={17} /> آپلود گروهی</h3>
        <button className="x-btn" onClick={onClose} title="بستن (فایل‌ها و اطلاعات وارد‌شده می‌مانند)"><X size={17} /></button>
      </div>

      <div className={`batch-drop ${dragOver ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        onClick={() => fileRef.current?.click()}
        role="button" tabIndex={0}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileRef.current?.click(); } }}>
        <UploadCloud size={28} />
        <b>فایل‌ها را اینجا رها کنید یا کلیک کنید</b>
        <span className="muted-sm">چند ویدئو، عکس یا فایل صوتی یکجا — هر فایل یک اثر جدا می‌شود. حداکثر ۲۰۰ مگابایت برای هر فایل.</span>
        <input ref={fileRef} type="file" hidden multiple accept="video/*,image/*,audio/*"
          onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
      </div>

      {rows.length > 0 && (
        <details className="batch-shared">
          <summary>مشخصات مشترک (برای فایل‌های جدید، یا «اعمال روی همه»)</summary>
          <div className="batch-shared-body">
            <TypeChips value={shared.type} allowEmpty onChange={(type) => setShared({ ...shared, type })} />
            <div className="af-row">
              <input placeholder="محور" value={shared.axis} list="batch-axis"
                onChange={(e) => setShared({ ...shared, axis: e.target.value })} />
              <input placeholder="نام کمپین" value={shared.campaign} list="batch-camp"
                onChange={(e) => setShared({ ...shared, campaign: e.target.value })} />
            </div>
            <div className="af-row date-opt">
              <label className="date-check">
                <input type="checkbox" checked={shared.event_date != null}
                  onChange={(e) => setShared({ ...shared, event_date: e.target.checked ? new Date().toISOString().slice(0, 10) : null })} />
                تاریخ رویداد
              </label>
              {shared.event_date != null && <JalaliInput value={shared.event_date} onChange={(d) => setShared({ ...shared, event_date: d })} />}
            </div>
            <KeywordInput value={shared.keywords} onChange={(keywords) => setShared({ ...shared, keywords })} />
            <div className="af-row">
              <button className="btn light sm" onClick={applyShared}>اعمال روی همهٔ کارت‌ها</button>
            </div>
          </div>
        </details>
      )}

      <datalist id="batch-axis">{axisList.map((v) => <option key={v} value={v} />)}</datalist>
      <datalist id="batch-camp">{campList.map((v) => <option key={v} value={v} />)}</datalist>

      <div className="batch-list">
        {rows.map((r, i) => {
          const st = statusOf(r);
          return (
            <div key={r.rid} className={`batch-card s-${st.s}`}>
              <div className="batch-media">
                {r.url && r.kind === "video" ? <VideoThumb url={r.url} className="batch-thumb" />
                  : r.url && r.kind === "image" ? <img className="batch-thumb" src={r.url} alt="" />
                  : <div className="batch-thumb ph">{r.kind === "video" ? <Film size={22} /> : r.kind === "audio" ? <Music size={22} /> : <ImageIcon size={22} />}</div>}
                <span className="batch-num">{toFa(i + 1)}</span>
                <div className="batch-st">
                  {st.s === "ready" && <span className="ok"><Check size={13} /> آپلود شد</span>}
                  {st.s === "uploading" && (
                    <>
                      <span>در حال آپلود {toFa(st.pct || 0)}٪</span>
                      <div className="uq-bar"><span style={{ width: (st.pct || 0) + "%" }} /></div>
                    </>
                  )}
                  {st.s === "queued" && <span>در صف آپلود…</span>}
                  {st.s === "error" && <span className="err"><AlertCircle size={13} /> {st.err || "آپلود ناموفق"}</span>}
                  {st.s === "lost" && <span className="err"><AlertCircle size={13} /> آپلود قطع شد؛ کارت را حذف و فایل را دوباره بیاورید</span>}
                </div>
                <span className="batch-fname" title={r.name} dir="auto">{r.name}</span>
              </div>

              <div className="batch-fields">
                <input className="batch-title" placeholder="عنوان اثر *" value={r.title}
                  onChange={(e) => patchRow(r.rid, { title: e.target.value })} />
                <TypeChips value={r.type} onChange={(type) => patchRow(r.rid, { type })} />
                <div className="af-row">
                  <input placeholder="محور" value={r.axis} list="batch-axis"
                    onChange={(e) => patchRow(r.rid, { axis: e.target.value })} />
                  <input placeholder="نام کمپین" value={r.campaign} list="batch-camp"
                    onChange={(e) => patchRow(r.rid, { campaign: e.target.value })} />
                </div>
                <div className="af-row date-opt">
                  <label className="date-check">
                    <input type="checkbox" checked={r.event_date != null}
                      onChange={(e) => patchRow(r.rid, { event_date: e.target.checked ? (shared.event_date || new Date().toISOString().slice(0, 10)) : null })} />
                    تاریخ رویداد
                  </label>
                  {r.event_date != null && <JalaliInput value={r.event_date} onChange={(d) => patchRow(r.rid, { event_date: d })} />}
                </div>
                <KeywordInput value={r.keywords || []} onChange={(keywords) => patchRow(r.rid, { keywords })} />
                <textarea placeholder="شرح اثر" value={r.descr}
                  onChange={(e) => patchRow(r.rid, { descr: e.target.value })} />
                <div className="batch-actions">
                  <button className="btn ghost sm danger" onClick={() => removeRow(r.rid)} disabled={r.saving}>
                    <Trash2 size={13} /> حذف
                  </button>
                  <button className="btn gold sm" disabled={!r.url || !r.title.trim() || r.saving || busy}
                    title={!r.url ? "صبر کنید تا آپلود تمام شود" : !r.title.trim() ? "عنوان لازم است" : undefined}
                    onClick={() => saveOne(r)}>
                    <Save size={13} /> {r.saving ? "در حال ثبت…" : !r.url ? "منتظر آپلود…" : "ثبت این اثر"}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {rows.length > 0 && (
        <div className="batch-foot">
          <span className="muted-sm">
            {toFa(rows.length)} فایل · {toFa(rows.filter((r) => r.url).length)} آپلودشده · {toFa(ready.length)} آمادهٔ ثبت
          </span>
          <button className="btn gold sm" disabled={!ready.length || busy} onClick={saveAll}>
            <Save size={14} /> {busy ? "در حال ثبت…" : `ثبت همهٔ آماده‌ها (${toFa(ready.length)})`}
          </button>
        </div>
      )}
      {msg && <div className="batch-msg">{msg}</div>}
    </div>
  );
}

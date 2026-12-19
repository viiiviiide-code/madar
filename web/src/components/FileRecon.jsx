import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UploadCloud, X, Check, Link2, Unlink, Trash2, Music, Film, Image as ImageIcon, FileSpreadsheet, AlertTriangle, Copy as CopyIcon, Search, Sparkles } from "lucide-react";
import { api } from "../api";
import { toFa } from "../jalali";
import { ThumbImg } from "./Lazy.jsx";
import { VideoCover } from "./ProjectPage.jsx";
import { enqueue, registerTarget } from "../uploads";
import { confirmDialog } from "./Dialog.jsx";

/* تطبیق اثرهای اکسل با فایل‌ها — فقط برای مدیر.
   اکسل ستون «نام فایل» دارد؛ فایل‌ها دسته‌دسته انداخته می‌شوند و سرور هرکدام را با نام اصلی‌اش به اثر
   مربوط وصل می‌کند. این صفحه نشان می‌دهد چه چیزی به چه چیزی وصل شده، چه اثری هنوز فایل ندارد و
   چه فایلی اثری ندارد. نام فایل‌ها جای دیگری از سایت نمایش داده نمی‌شود. */

const MEDIA = /\.(mp4|webm|mov|mkv|avi|m4v|ogv|mp3|wav|ogg|oga|m4a|aac|flac|opus|jpe?g|png|gif|webp|bmp|svg|avif)$/i;
const kindOf = (file) => {
  const t = file.type || "", n = file.name || "";
  if (t.startsWith("video") || /\.(mp4|webm|mov|mkv|avi|m4v|ogv)$/i.test(n)) return "video";
  if (t.startsWith("audio") || /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus)$/i.test(n)) return "audio";
  if (t.startsWith("image") || /\.(jpe?g|png|gif|webp|bmp|svg|avif)$/i.test(n)) return "image";
  return null;
};
const fmtSize = (b) => (!b ? "" : b >= 1048576 ? toFa((b / 1048576).toFixed(1)) + " مگابایت" : toFa(Math.max(1, Math.round(b / 1024))) + " کیلوبایت");
const fmtDate = (iso) => { try { return new Date(iso).toLocaleString("fa-IR", { dateStyle: "short", timeStyle: "short" }); } catch { return ""; } };
const sim = (a, b) => {                               // فقط برای مرتب‌کردن گزینه‌های انتخاب‌گر (پیشنهاد اصلی را سرور می‌دهد)
  const g = (s) => { const m = new Set(); s = String(s).toLowerCase(); for (let i = 0; i < s.length - 1; i++) m.add(s.slice(i, i + 2)); return m; };
  const x = g(a), y = g(b); if (!x.size || !y.size) return 0;
  let n = 0; x.forEach((k) => { if (y.has(k)) n++; });
  return (2 * n) / (x.size + y.size);
};
const stripExt = (s) => String(s || "").replace(MEDIA, "");

function Thumb({ url, kind }) {
  if (kind === "video") return <VideoCover url={url} className="rc-thumb" />;
  if (kind === "image") return <ThumbImg url={url} w={480} className="rc-thumb" loading="lazy" decoding="async" />;
  return <div className="rc-thumb ph">{kind === "audio" ? <Music size={20} /> : <ImageIcon size={20} />}</div>;
}
const PreviewLink = ({ url, kind, children }) => (
  <a href={url} target="_blank" rel="noreferrer" className="rc-thumb-link" title="باز کردن فایل در تب جدید">{children}</a>
);

/* انتخاب‌گر اثر: جستجو در آثارِ منتظرِ فایل؛ بدون متن، نزدیک‌ترین‌ها به نام فایل اول می‌آیند */
function WorkPicker({ pending, hint, onPick, busy }) {
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    const base = s ? pending.filter((p) => (p.title + " " + p.expect).toLowerCase().includes(s)) : pending;
    return [...base].sort((a, b) => sim(hint, stripExt(b.expect)) - sim(hint, stripExt(a.expect))).slice(0, 8);
  }, [q, pending, hint]);
  return (
    <div className="rc-picker">
      <label className="rc-search"><Search size={13} />
        <input placeholder="جستجوی اثر (عنوان یا نام فایل اکسل)…" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      <div className="rc-picker-list">
        {list.length === 0 && <span className="muted-sm">اثرِ منتظرِ فایلی پیدا نشد.</span>}
        {list.map((p, i) => (
          <button key={p.work_id + "|" + p.expect + i} type="button" className="rc-pick" disabled={busy} onClick={() => onPick(p)}>
            <b><bdi>{p.title}</bdi></b>
            <span><bdi>{p.expect}</bdi></span>
          </button>
        ))}
      </div>
    </div>
  );
}

export default function FileRecon({ projectId, onClose, onChanged, initialTab = "pending", incoming, onIncomingTaken }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState(initialTab);
  const [q, setQ] = useState("");
  const [onlyOdd, setOnlyOdd] = useState(false);
  const [limit, setLimit] = useState(40);
  const [openPick, setOpenPick] = useState(null);     // id فایل بدون اثر که انتخاب‌گرش باز است
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [drag, setDrag] = useState(false);
  const fileRef = useRef(null);
  const rowFileRef = useRef(null);
  const rowTarget = useRef(null);
  const key = `recon:${projectId}`;

  const flash = (m) => { setMsg(m); setTimeout(() => setMsg(""), 4000); };
  const load = useCallback(() => api.recon(projectId).then((d) => { setData(d); setErr(""); }).catch((e) => setErr(e.message || "خطا در دریافت گزارش")), [projectId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setLimit(40); }, [tab, q, onlyOdd]);

  // هر فایلی که از صف آپلود تمام شد (و ثبت شد) فهرست را تازه کن
  useEffect(() => registerTarget(key, () => { load(); onChanged?.(); }), [key, load]);

  const sendFiles = (fileList, forceWork) => {
    const files = Array.from(fileList || []);
    const media = files.filter((f) => kindOf(f));
    if (files.length > media.length) flash(`${toFa(files.length - media.length)} فایل غیرچندرسانه‌ای نادیده گرفته شد.`);
    if (!media.length) return;
    media.forEach((file) => {
      enqueue([file], {
        key, label: `تطبیق فایل‌ها — ${file.name}`, view: { name: "project", id: projectId },
        makeItem: (f, url) => ({ url, kind: kindOf(f), name: f.name, size: f.size }),
        deliver: async (item) => {
          const r = await api.claimFile(projectId, item).catch(() => new Promise((res) => setTimeout(res, 1500)).then(() => api.claimFile(projectId, item)));
          if (r.status === "loose" && forceWork) {                      // «فایل برای این اثر»: اگر خودکار جور نشد، دستی وصل کن
            await api.attachFile(projectId, r.loose_id, forceWork.work_id, forceWork.expect);
            return `به «${forceWork.title}» وصل شد (دستی)`;
          }
          if (r.status === "matched") return `وصل شد به «${r.title}»`;
          if (r.status === "ambiguous") return "چند اثر همین نام را دارند؛ در «فایل‌های بدون اثر» دستی وصل کنید";
          if (r.status === "duplicate") return "این فایل قبلاً ثبت شده بود";
          return "اثری با این نام پیدا نشد؛ در «فایل‌های بدون اثر» ماند";
        },
      });
    });
  };

  // فایل‌هایی که روی بخش دیگری از صفحه رها شده‌اند (نه فقط کادر خط‌چین) همین‌جا تحویل می‌گیریم
  useEffect(() => {
    if (incoming && incoming.length) { sendFiles(incoming); onIncomingTaken?.(); }
  }, [incoming]);

  const attachTo = async (l, p) => {
    setBusy(true);
    try { await api.attachFile(projectId, l.id, p.work_id, p.expect); setOpenPick(null); flash(`وصل شد به «${p.title}» ✓`); await load(); onChanged?.(); }
    catch (e) { flash(e.message || "وصل نشد."); }
    setBusy(false);
  };
  const detach = async (m) => {
    if (!(await confirmDialog(`فایل از «${m.title}» جدا شود؟ به فهرست «فایل‌های بدون اثر» برمی‌گردد و چیزی پاک نمی‌شود.`, { confirmLabel: "جدا کن" }))) return;
    try { await api.detachFile(m.work_id, m.media_id); await load(); onChanged?.(); flash("جدا شد."); } catch (e) { flash(e.message || "جدا نشد."); }
  };
  const dropLoose = async (l) => {
    if (!(await confirmDialog(`«${l.orig_name}» از فهرست حذف شود؟ (خودِ فایل از سرور پاک نمی‌شود.)`, { tone: "danger", confirmLabel: "حذف از فهرست" }))) return;
    try { await api.dropLooseFile(projectId, l.id); await load(); } catch (e) { flash(e.message || "حذف نشد."); }
  };
  const copy = (t) => { try { navigator.clipboard?.writeText(t); flash("نام فایل کپی شد."); } catch {} };

  if (!data) {
    return (
      <div className="batch recon">
        <div className="batch-head"><h3><FileSpreadsheet size={17} /> تطبیق فایل‌ها با اکسل</h3><button className="x-btn" onClick={onClose}><X size={17} /></button></div>
        <p className="muted-sm">{err || "در حال دریافت گزارش…"}</p>
      </div>
    );
  }
  const { counts, matched, pending, loose } = data;
  const needle = q.trim().toLowerCase();
  const has = (...xs) => !needle || xs.some((x) => String(x || "").toLowerCase().includes(needle));
  const odd = (m) => !m.exact;
  const mList = matched.filter((m) => has(m.title, m.expect, m.orig_name) && (!onlyOdd || odd(m)));
  const pList = pending.filter((p) => has(p.title, p.expect));
  const lList = loose.filter((l) => has(l.orig_name));
  const oddCount = matched.filter(odd).length;

  const tabs = [
    { k: "matched", label: "وصل‌شده", n: counts.matched, tone: "ok" },
    { k: "pending", label: "اثر بدون فایل", n: counts.pending, tone: counts.pending ? "warn" : "ok" },
    { k: "loose", label: "فایل بدون اثر", n: counts.loose, tone: counts.loose ? "warn" : "ok" },
  ];
  const showMore = (len) => len > limit && <button className="btn light sm rc-more" onClick={() => setLimit((x) => x + 60)}>نمایش بیشتر ({toFa(len - limit)})</button>;

  return (
    <div className="batch recon">
      <div className="batch-head">
        <h3><FileSpreadsheet size={17} /> تطبیق فایل‌ها با اکسل</h3>
        <button className="x-btn" onClick={onClose} title="بستن"><X size={17} /></button>
      </div>

      <div className={`batch-drop ${drag ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setDrag(false); sendFiles(e.dataTransfer?.files); }}
        onClick={() => fileRef.current?.click()} role="button" tabIndex={0}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileRef.current?.click(); } }}>
        <UploadCloud size={26} />
        <b>فایل‌ها را اینجا بیندازید</b>
        <span className="muted-sm">هر چند فایل که بخواهید. هرکدام با نام اصلی‌اش خودکار به اثر مربوط در اکسل وصل می‌شود؛ بقیه در «فایل بدون اثر» می‌مانند.</span>
        <input ref={fileRef} type="file" hidden multiple accept="video/*,image/*,audio/*"
          onChange={(e) => { sendFiles(e.target.files); e.target.value = ""; }} />
      </div>
      <input ref={rowFileRef} type="file" hidden accept="video/*,image/*,audio/*"
        onChange={(e) => { if (rowTarget.current) sendFiles(e.target.files, rowTarget.current); rowTarget.current = null; e.target.value = ""; }} />

      <div className="rc-tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.k} role="tab" aria-selected={tab === t.k} className={`rc-tab ${tab === t.k ? "on" : ""} t-${t.tone}`} onClick={() => setTab(t.k)}>
            <b>{toFa(t.n)}</b><span>{t.label}</span>
          </button>
        ))}
      </div>
      <div className="rc-tools">
        <label className="rc-search"><Search size={13} /><input placeholder="جستجو (عنوان یا نام فایل)…" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        {tab === "matched" && (
          <label className="date-check"><input type="checkbox" checked={onlyOdd} onChange={(e) => setOnlyOdd(e.target.checked)} />
            فقط مواردی که نامشان یکی نیست {oddCount > 0 && <span className="count-badge">{toFa(oddCount)}</span>}
          </label>
        )}
        <span className="muted-sm rc-total">{toFa(counts.works)} اثر در اکسل دارای نام فایل</span>
      </div>

      {/* ---------- وصل‌شده‌ها ---------- */}
      {tab === "matched" && (
        <div className="rc-list">
          {mList.length === 0 && <p className="muted-sm rc-empty">{matched.length ? "موردی پیدا نشد." : "هنوز فایلی به اثری وصل نشده."}</p>}
          {mList.slice(0, limit).map((m) => (
            <div key={m.media_id} className={`rc-row ${m.exact ? "" : "is-odd"}`}>
              <PreviewLink url={m.url}><Thumb url={m.url} kind={m.kind} /></PreviewLink>
              <div className="rc-main">
                <b className="rc-title"><bdi>{m.title}</bdi></b>
                <div className="rc-names">
                  <span><i>در اکسل</i><code><bdi>{m.expect}</bdi></code></span>
                  <span><i>فایل آپلودشده</i><code><bdi>{m.orig_name || "—"}</bdi></code></span>
                </div>
              </div>
              <div className="rc-side">
                {m.exact
                  ? <span className="rc-chip ok"><Check size={12} /> نام‌ها یکی است</span>
                  : <span className="rc-chip warn" title="نام فایل آپلودشده با نام اکسل فرق دارد؛ مطمئن شوید فایل درست است"><AlertTriangle size={12} /> نام‌ها فرق دارد{m.mode === "manual" ? " · دستی" : ""}</span>}
                <button className="btn ghost sm" onClick={() => detach(m)} title="جدا کردن فایل از این اثر"><Unlink size={13} /> جدا کن</button>
              </div>
            </div>
          ))}
          {showMore(mList.length)}
        </div>
      )}

      {/* ---------- آثار بدون فایل ---------- */}
      {tab === "pending" && (
        <div className="rc-list">
          {pList.length === 0 && <p className="muted-sm rc-empty">{pending.length ? "موردی پیدا نشد." : "همهٔ آثار اکسل فایل دارند ✓"}</p>}
          {pList.slice(0, limit).map((p) => (
            <div key={p.work_id + "|" + p.expect} className="rc-row">
              <div className="rc-thumb ph"><FileSpreadsheet size={20} /></div>
              <div className="rc-main">
                <b className="rc-title"><bdi>{p.title}</bdi></b>
                <div className="rc-names"><span><i>فایل مورد انتظار</i><code><bdi>{p.expect}</bdi></code>
                  <button className="rc-copy" title="کپی نام فایل" onClick={() => copy(p.expect)}><CopyIcon size={12} /></button></span></div>
              </div>
              <div className="rc-side">
                <button className="btn light sm" onClick={() => { rowTarget.current = p; rowFileRef.current?.click(); }}>
                  <UploadCloud size={13} /> انتخاب فایل
                </button>
              </div>
            </div>
          ))}
          {showMore(pList.length)}
        </div>
      )}

      {/* ---------- فایل‌های بدون اثر ---------- */}
      {tab === "loose" && (
        <div className="rc-list">
          {lList.length === 0 && <p className="muted-sm rc-empty">{loose.length ? "موردی پیدا نشد." : "فایل بدون اثری نیست ✓"}</p>}
          {lList.slice(0, limit).map((l) => (
            <div key={l.id} className="rc-row rc-loose">
              <PreviewLink url={l.url}><Thumb url={l.url} kind={l.kind} /></PreviewLink>
              <div className="rc-main">
                <b className="rc-title"><bdi>{l.orig_name || "—"}</bdi></b>
                <div className="rc-names"><span><i><bdi>{[fmtSize(l.size), fmtDate(l.created_at)].filter(Boolean).join(" · ")}</bdi></i></span></div>
                {l.suggest && (
                  <div className="rc-suggest">
                    <Sparkles size={13} />
                    <span>شبیه‌ترین: «<b><bdi>{l.suggest.title}</bdi></b>» <code><bdi>{l.suggest.expect}</bdi></code> <em>({toFa(Math.round(l.suggest.score * 100))}٪)</em></span>
                    <button className="btn gold sm" disabled={busy} onClick={() => attachTo(l, l.suggest)}><Link2 size={13} /> تأیید و وصل کن</button>
                  </div>
                )}
                {openPick === l.id && <WorkPicker pending={pending} hint={stripExt(l.orig_name)} busy={busy} onPick={(p) => attachTo(l, p)} />}
              </div>
              <div className="rc-side">
                <button className={`btn ghost sm ${openPick === l.id ? "on" : ""}`} onClick={() => setOpenPick(openPick === l.id ? null : l.id)}>
                  <Link2 size={13} /> وصل به اثر…
                </button>
                <button className="btn ghost sm danger" onClick={() => dropLoose(l)} title="حذف از این فهرست"><Trash2 size={13} /></button>
              </div>
            </div>
          ))}
          {showMore(lList.length)}
        </div>
      )}
      {msg && <div className="batch-msg">{msg}</div>}
    </div>
  );
}

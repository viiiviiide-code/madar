import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronRight, Plus, Trash2, MoveRight, MoveLeft, Search, ArrowUpDown,
  Upload, Play, Maximize2, Minimize2, LayoutGrid, List as ListIcon, Eye, EyeOff, RefreshCw, X,
  RotateCcw, Volume2, VolumeX, Film, Info, Star, Copy, Link2, Camera, Save, Edit3, FolderInput, Lock, CheckSquare,
  SearchX, FolderOpen, ListOrdered, Clapperboard, Images, FileSpreadsheet,
} from "lucide-react";
import { PageSkeleton, EmptyState } from "./States.jsx";
import { LazyMount, useChunked, heroDelayMs, ThumbImg } from "./Lazy.jsx";
import { thumbOf } from "../thumbs";
import { VodBrowser, flashCard } from "./Vod.jsx";
import { api } from "../api";
import { formatJalali, toFa, faToEn, jalaliToISO, isValidISO } from "../jalali";
import KeywordInput from "./KeywordInput.jsx";
import CopyWorkModal from "./CopyWorkModal.jsx";
import { enqueue, registerTarget, useUploads, summarize, appendToNewWorkDraft, cancelTarget } from "../uploads";
import BatchUpload, { batchCount } from "./BatchUpload.jsx";
import FileRecon from "./FileRecon.jsx";
import AlbumMergeModal from "./AlbumMergeModal.jsx";
import ActTitle from "./ActTitle.jsx";
import ReorderActivities from "./ReorderActivities.jsx";
import TeaserPicker from "./TeaserPicker.jsx";
import SmartVideo from "./SmartVideo.jsx";

/* remembers the works-list view (filters + grid/list mode) and which work was last
   opened, per activity, so coming back from a work's page restores exactly where the
   person left off instead of resetting to the top with default filters */
function loadProjectViewState(projectId) {
  try { return JSON.parse(sessionStorage.getItem(`madar_pv_${projectId}`) || "null"); } catch { return null; }
}
function saveProjectViewState(projectId, state) {
  try { sessionStorage.setItem(`madar_pv_${projectId}`, JSON.stringify(state)); } catch {}
}

/* tiny localStorage-backed draft helper so a mid-typing refresh doesn't lose form data */
function loadWorkDraft(key) {
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
}
function saveWorkDraft(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
}
function clearWorkDraft(key) {
  try { localStorage.removeItem(key); } catch {}
}
import JalaliInput from "./JalaliInput.jsx";
import * as XLSX from "xlsx";
import { confirmDialog } from "./Dialog.jsx";

const ICONS = { video: Play, poster: Maximize2, image: LayoutGrid, audio: Eye, vlog: Clapperboard, screenshot: Camera, link: Link2 };

/* ---- number field mask: digits only, Persian numerals, ٬ every 3 digits ---- */
function formatNumberInput(raw) {
  const digits = faToEn(String(raw ?? "")).replace(/[^\d]/g, "");
  if (!digits) return "";
  const noLeadingZeros = String(Number(digits));
  const grouped = noLeadingZeros.replace(/\B(?=(\d{3})+(?!\d))/g, "٬");
  return toFa(grouped);
}

/* ---- compact number: 420000 → ۴۲۰ هزار, 1200000 → ۱.۲ میلیون ---- */
function fmtNum(n) {
  const v = Number(n) || 0;
  return toFa(v.toLocaleString("en-US"));
}

export default function ProjectPage({ projectId, admin, canEditStats = false, isOwner = false, types, reloadMeta, goHome, openWork, initialQuery = "", templates = [], onProjectChanged, onProjectLoaded }) {
  const savedView = loadProjectViewState(projectId);
  const [project, setProject] = useState(null);
  const [works,   setWorks]   = useState([]);
  const [q,       setQ]       = useState(initialQuery || savedView?.q || "");   // unified search
  const [type,    setType]    = useState(savedView?.type || "all");
  // پیش‌فرض: ترتیب دستیِ مدیر (اگر ترتیبی نچیده باشد، همان «جدیدترین» است)
  const [sort,    setSort]    = useState(savedView?.sort || "manual");
  const [reorderList, setReorderList] = useState(null);   // آثار برای پنجرهٔ «ترتیب آثار»
  const [teaserPick, setTeaserPick] = useState(false);    // پنجرهٔ «انتخاب تیزر از آثار»
  const [featuredOnly, setFeaturedOnly] = useState(savedView?.featuredOnly || false);
  const [viewMode,setViewMode]= useState(savedView?.viewMode || "list");
  // «نمایش همه»ی ردیف‌ها (مثلاً همهٔ ویدئوها) هم با برگشت از صفحهٔ اثر حفظ شود
  const [seeAllView, setSeeAllView] = useState({ key: savedView?.seeAll || null, sort: savedView?.seeAllSort || "new", q: savedView?.seeAllQ || "" });
  const restoreWorkId = useRef(sessionStorage.getItem(`madar_lastwork_${projectId}`)).current;
  const [addOpen, setAddOpen] = useState(false);
  // batch upload: drop several files anywhere on the activity page (managers only)
  const [batchOpen, setBatchOpen] = useState(() => batchCount(projectId) > 0);
  const [reconOpen, setReconOpen] = useState(false);   // تطبیق اثرهای اکسل با فایل‌ها (FileRecon)
  const [dropFiles, setDropFiles] = useState(null);
  const [reconDrop, setReconDrop] = useState(null);     // فایل‌های رهاشده روی صفحه، وقتی «تطبیق فایل‌ها» باز است
  const reconOpenRef = useRef(false);
  reconOpenRef.current = reconOpen;
  const [dragActive, setDragActive] = useState(false);
  const canDrop = !!(admin && project && !(project.templateLocked && !isOwner));
  useEffect(() => {
    if (!canDrop) return;
    // The overlay lives only while files are being dragged over the page: the browser fires
    // dragover every ~50ms during a drag, so a short timer hides it once those stop (drop,
    // Esc, leaving the window). Listeners run in the capture phase, because drop zones on the
    // page (e.g. the batch panel) stop propagation — the old enter/leave counter never heard
    // their drop and the overlay stayed on screen.
    let timer = 0;
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes("Files");
    const hide = () => { clearTimeout(timer); setDragActive(false); };
    const onOver = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();   // otherwise the browser opens the file
      setDragActive(true);
      clearTimeout(timer);
      timer = setTimeout(hide, 350);
    };
    const onDropCapture = (e) => { if (hasFiles(e)) hide(); };
    // a drop that no zone handled reaches window: those files start the batch upload
    const onDropWin = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer.files || []);
      if (!files.length) return;
      // دو پنل آپلود از هم جدایند: هر فایلی که روی صفحه رها شود به همان پنلی می‌رود که باز است
      if (reconOpenRef.current) setReconDrop(files);
      else { setDropFiles(files); setBatchOpen(true); }
    };
    window.addEventListener("dragenter", onOver, true);
    window.addEventListener("dragover", onOver, true);
    window.addEventListener("drop", onDropCapture, true);
    window.addEventListener("dragend", hide, true);
    window.addEventListener("drop", onDropWin);
    return () => {
      hide();
      window.removeEventListener("dragenter", onOver, true);
      window.removeEventListener("dragover", onOver, true);
      window.removeEventListener("drop", onDropCapture, true);
      window.removeEventListener("dragend", hide, true);
      window.removeEventListener("drop", onDropWin);
    };
  }, [canDrop]);
  const [refresh, setRefresh] = useState(0);
  const [statLabels, setStatLabels] = useState([]);
  const [openStat, setOpenStat] = useState(null);
  const [copySource, setCopySource] = useState(null);
  const [copyWorkTarget, setCopyWorkTarget] = useState(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [bulkCopyOpen, setBulkCopyOpen] = useState(false);
  const [albumOpen, setAlbumOpen] = useState(false);   // ساخت آلبوم از آثار انتخاب‌شده
  const teaserRef  = useRef(null);
  const teaserSum = summarize(useUploads(`teaser:${projectId}`));
  const teaserPct = teaserSum ? teaserSum.pct : null;
  const [editActOpen, setEditActOpen] = useState(false);
  const [editAct, setEditAct] = useState(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoErr, setLogoErr] = useState("");
  const logoRef = useRef(null);
  const videoRef   = useRef(null);
  const stageRef   = useRef(null);
  const [isFs, setIsFs] = useState(false);
  const [muted, setMuted] = useState(true);
  // فهرست آثار (نمای مدیر) تکه‌تکه رندر می‌شود؛ فعالیتی با ۵۰۰ اثر نباید ۵۰۰ کارت را یک‌جا بسازد
  const chunk = useChunked(works, 40, `${type}|${q}|${sort}|${featuredOnly}|${viewMode}`);

  const typeLabel = (k) =>
    String(k || "").split(",").filter(Boolean)
      .map((x) => types.find((t) => t.key === x)?.label || x)
      .join("، ") || "—";

  const loadProject = () =>
    api.project(projectId)
      .then((p) => {
        const np = p && p.id ? {
          ...p,
          stats: Array.isArray(p.stats) ? p.stats : [],
          works: Array.isArray(p.works) ? p.works : [],
        } : null;
        setProject(np);
        if (np) onProjectLoaded?.(np);   // let the parent know which template this activity belongs to
      })
      .catch(() => setProject(null));
  // هر بار تایپ یک درخواست نفرستیم (۲۵۰ms مکث) و جواب قدیمی‌تر هرگز روی جواب جدیدتر ننشیند
  const worksReq = useRef(0);
  const loadWorks = () => {
    const my = ++worksReq.current;
    return api.works({ projectId, type, q, sort, ...(featuredOnly ? { featured: 1 } : {}) })
      .then((w) => { if (my === worksReq.current) setWorks(Array.isArray(w) ? w : []); })
      .catch(() => { if (my === worksReq.current) setWorks([]); });
  };

  useEffect(() => { loadProject(); }, [projectId, refresh]);
  // a teaser upload finished while this activity is open → show it
  useEffect(() => registerTarget(`teaser:${projectId}`, () => { loadProject(); }), [projectId]);
  useEffect(() => {
    const t = setTimeout(loadWorks, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [projectId, type, q, sort, featuredOnly, refresh]);
  useEffect(() => { if (canEditStats) api.statLabels().then((v) => setStatLabels(Array.isArray(v) ? v : [])).catch(() => {}); }, [canEditStats]);

  // remember filters + grid/list mode for this activity across navigation
  useEffect(() => {
    saveProjectViewState(projectId, { q, type, sort, featuredOnly, viewMode, seeAll: seeAllView.key, seeAllSort: seeAllView.sort, seeAllQ: seeAllView.q });
  }, [projectId, q, type, sort, featuredOnly, viewMode, seeAllView]);

  // after works load, if we're coming back from a work's page, scroll straight to it
  // instead of dumping the person back at the top of the list
  useEffect(() => {
    if (!works.length) return;
    const lastId = sessionStorage.getItem(`madar_lastwork_${projectId}`);
    if (!lastId) return;
    const el = document.getElementById(`work-${lastId}`) || document.querySelector(`[data-work-id="${lastId}"]`);
    if (el) { el.scrollIntoView({ block: "center" }); flashCard(el); sessionStorage.removeItem(`madar_lastwork_${projectId}`); }
    else if (chunk.has) chunk.showAll();            // هنوز رندر نشده → همه را نشان بده؛ این افکت دوباره اجرا می‌شود
    else sessionStorage.removeItem(`madar_lastwork_${projectId}`);
  }, [works, projectId, chunk.count]);

  // حالت صفحه (دسته‌بندی/«نمایش همه»/فیلتر) فقط برای برگشت از صفحهٔ اثر حفظ می‌شود؛
  // وقتی از فعالیت خارج می‌شویم (مثلاً «بازگشت» به صفحهٔ تمپلیت)، دفعهٔ بعد فعالیت از اول و با همهٔ ردیف‌ها باز شود
  const leavingToWork = useRef(false);
  useEffect(() => {
    leavingToWork.current = false;
    return () => {
      if (leavingToWork.current) return;
      try { sessionStorage.removeItem(`madar_pv_${projectId}`); sessionStorage.removeItem(`madar_lastwork_${projectId}`); } catch {}
    };
  }, [projectId]);
  const goToWork = (workId) => {
    leavingToWork.current = true;
    try { sessionStorage.setItem(`madar_lastwork_${projectId}`, String(workId)); } catch {}
    openWork(workId);
  };

  // multi-select for bulk "copy to another activity" — clicking a card either opens
  // it (normal mode) or toggles its checkbox (select mode); never both at once.
  const toggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const exitSelectMode = () => { setSelectMode(false); setSelectedIds(new Set()); };
  const onCardClick = (w) => { if (selectMode) toggleSelect(w.id); else goToWork(w.id); };
  const selectedWorks = works.filter((w) => selectedIds.has(w.id));

  // fullscreen change listener
  useEffect(() => {
    const h = () => setIsFs(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", h);
    return () => document.removeEventListener("fullscreenchange", h);
  }, []);

  // حالت نمایش: تیزر از بالای صفحه و زیر هدر شفاف شروع می‌شود (مثل صفحهٔ اول)؛ «بازگشت» به هدر می‌رود
  const [hdrSlot, setHdrSlot] = useState(null);
  useEffect(() => { setHdrSlot(document.getElementById("topbar-slot")); }, []);
  const heroPage = !admin && !!project;
  // ویدئوی تیزر ده‌ها مگابایت است؛ ۱٫۵ ثانیه بعد از نمایش صفحه شروع می‌شود تا کاورها و رابط پهنای باند را اول بگیرند
  const [heroVid, setHeroVid] = useState(false);
  const [heroPlaying, setHeroPlaying] = useState(false);
  const [posterOk, setPosterOk] = useState(true);   // فریم خود تیزر؛ اگر نبود پوستر نشان نمی‌دهیم (تصویر یک اثر دیگر جایش نمی‌آید)
  useEffect(() => { setPosterOk(true); setHeroPlaying(false); const t = setTimeout(() => setHeroVid(true), heroDelayMs()); return () => clearTimeout(t); }, [projectId]);
  useEffect(() => {
    const el = document.documentElement;
    if (heroPage) el.dataset.hero = "1"; else delete el.dataset.hero;
    return () => { delete el.dataset.hero; };
  }, [heroPage]);

  if (!project) return <PageSkeleton />;
  const hasFilters = !!q || type !== "all" || featuredOnly;

  // «حالت نمایش» (غیرمدیر): نمای شبیه پلتفرم ویدیو — هیرو + ردیف‌های افقی
  const vod = !admin;
  // works whose stats are hidden (by the work, this activity or its template) don't count for viewers
  const totalViews = works.filter((w) => !w.statsHiddenBy).reduce((s, w) => s + (Number(w.totalViews) || 0), 0);

  // a locked template can only be structurally changed by the archive owner —
  // everyone else (even other admins) can still browse it and copy works OUT,
  // but can't edit/delete the activity or its works. purely a UI mirror of the
  // same check the server enforces; the server is the real gate.
  const shownStats = canEditStats
    ? project.stats
    : project.stats.filter((x) => String(x?.value ?? "").trim() !== "");
  const locked = !!project.templateLocked;
  const canManage = admin && (!locked || isOwner);

  const setStats = async (stats) => {
    setProject({ ...project, stats });
    await api.saveStats(project.id, stats);
  };

  // the teaser goes through the global upload queue: it is saved on the activity
  // as soon as the upload finishes, even if the user has moved to another page
  const onTeaser = (e) => {
    const file = e.target.files?.[0];
    if (teaserRef.current) teaserRef.current.value = "";
    if (!file) return;
    const pid = project.id;
    enqueue([file], {
      key: `teaser:${pid}`,
      label: `تیزر «${project.title}»`,
      view: { name: "project", id: pid },
      deliver: async ({ url }) => {
        await api.updateProject(pid, { teaser_url: url });
        return "تیزر فعالیت ذخیره شد.";
      },
    });
  };

  const openActivityEdit = () => {
    setEditAct({
      title: project.title, sub: project.sub || "",
      start_date: project.start_date, end_date: project.end_date || "",
      template_id: project.template_id || "",
      hide_stats: project.hide_stats ? 1 : 0,
      logo_url: project.logo_url || "",
    });
    setLogoErr("");
    setEditActOpen(true);
  };
  const saveActivityEdit = async () => {
    await api.updateProject(project.id, {
      title: editAct.title, sub: editAct.sub,
      start_date: editAct.start_date, end_date: editAct.end_date || null,
      template_id: editAct.template_id || null,
      hide_stats: editAct.hide_stats ? 1 : 0,
      logo_url: editAct.logo_url || null,
    });
    setEditActOpen(false);
    await loadProject();
    onProjectChanged?.();
  };
  // activity logo: a transparent PNG shown instead of the title (saved with «ذخیره»)
  const onLogo = async (e) => {
    const file = e.target.files?.[0];
    if (logoRef.current) logoRef.current.value = "";
    if (!file) return;
    if (!(file.type === "image/png" || /\.png$/i.test(file.name))) { setLogoErr("فقط فایل PNG (بدون پس‌زمینه) قبول می‌شود."); return; }
    if (file.size > 5 * 1024 * 1024) { setLogoErr("حجم لوگو باید کمتر از ۵ مگابایت باشد."); return; }
    setLogoErr(""); setLogoBusy(true);
    try {
      const { url } = await api.uploadWithProgress(file);
      setEditAct((a) => ({ ...a, logo_url: url }));
    } catch (err) {
      setLogoErr(err?.message || "آپلود لوگو ناموفق بود.");
    } finally {
      setLogoBusy(false);
    }
  };

  const delActivity = async () => {
    if (!(await confirmDialog(`فعالیت «${project.title}» حذف شود؟`, { tone: "danger", title: "حذف فعالیت", confirmLabel: "حذف فعالیت" }))) return;
    await api.delProject(project.id);
    onProjectChanged?.();
    goHome();
  };

  const goFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen();
    else el.requestFullscreen?.();
  };

  return (
    <div className={`page ${vod ? "vod" : ""}`}>
      {vod && hdrSlot && createPortal(
        <div className="hdr-controls is-start">
          <div className="hdr-group">
            <button className="hdr-btn" onClick={goHome}><ChevronRight size={15} /> بازگشت</button>
            {locked && !isOwner && (
              <span className="hdr-btn is-static" title="این تمپلیت توسط مالک آرشیو قفل شده">
                <Lock size={13} /> قفل‌شده
              </span>
            )}
          </div>
        </div>,
        hdrSlot
      )}
      <div className="page-top">
        <button className="back" onClick={goHome}>
          <ChevronRight size={16} /> بازگشت
        </button>
        {canManage && (
          <button className="btn light sm" onClick={openActivityEdit}>
            <Edit3 size={14} /> ویرایش فعالیت
          </button>
        )}
        {locked && !isOwner && (
          <span className="lock-badge" title="این تمپلیت توسط مالک آرشیو قفل شده — فقط می‌توانی آثارش را ببینی و کپی بگیری">
            <Lock size={13} /> قفل‌شده
          </span>
        )}
      </div>

      {editActOpen && editAct && (
        <div className="modal-overlay" onClick={() => setEditActOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="tp-head">
              <h3>ویرایش فعالیت</h3>
              <button className="x-btn" onClick={() => setEditActOpen(false)}><X size={18} /></button>
            </div>
            <div className="dp-row">
              <input placeholder="عنوان فعالیت *" value={editAct.title}
                onChange={(e) => setEditAct({ ...editAct, title: e.target.value })} />
              <input placeholder="توضیح کوتاه" value={editAct.sub}
                onChange={(e) => setEditAct({ ...editAct, sub: e.target.value })} />
            </div>
            <div className="dp-row">
              <label className="dp-lbl">تاریخ شروع</label>
              <JalaliInput value={editAct.start_date} onChange={(d) => setEditAct({ ...editAct, start_date: d })} />
            </div>
            <div className="dp-row">
              <label className="dp-lbl">تاریخ پایان</label>
              <JalaliInput value={editAct.end_date || editAct.start_date} onChange={(d) => setEditAct({ ...editAct, end_date: d })} />
              {editAct.end_date && (
                <button type="button" className="mini" onClick={() => setEditAct({ ...editAct, end_date: "" })} title="پاک کردن">
                  <X size={13} />
                </button>
              )}
            </div>
            <div className="dp-row">
              <label className="dp-lbl">تمپلیت</label>
              <select className="full-select" value={editAct.template_id} onChange={(e) => setEditAct({ ...editAct, template_id: e.target.value })}>
                <option value="">— بدون تمپلیت —</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </div>
            <div className="dp-row logo-row">
              <label className="dp-lbl">لوگو</label>
              <div className={`logo-box ${editAct.logo_url ? "has" : ""}`}>
                {editAct.logo_url
                  ? <img src={editAct.logo_url} alt="لوگوی فعالیت" />
                  : <span>بدون لوگو</span>}
              </div>
              <div className="logo-actions">
                <button type="button" className="btn light sm" disabled={logoBusy} onClick={() => logoRef.current?.click()}>
                  <Upload size={13} /> {logoBusy ? "در حال آپلود…" : editAct.logo_url ? "تعویض لوگو" : "انتخاب لوگو"}
                </button>
                {editAct.logo_url && (
                  <button type="button" className="btn ghost sm danger" disabled={logoBusy}
                    onClick={() => setEditAct({ ...editAct, logo_url: "" })}>
                    <Trash2 size={13} /> حذف لوگو
                  </button>
                )}
                <input ref={logoRef} type="file" hidden accept="image/png,.png" onChange={onLogo} />
              </div>
              <small className="logo-hint">PNG بدون پس‌زمینه — در بالای صفحهٔ فعالیت و کارت‌های صفحهٔ اول به‌جای اسم فعالیت نمایش داده می‌شود.</small>
              {logoErr && <small className="logo-err">{logoErr}</small>}
            </div>
            <label className="dp-row check-row">
              <input type="checkbox" checked={!!editAct.hide_stats}
                onChange={(e) => setEditAct({ ...editAct, hide_stats: e.target.checked ? 1 : 0 })} />
              <span>
                مخفی کردن آمار همهٔ آثار این فعالیت
                <small>بازدید، لایک و کامنت آثار برای بازدیدکننده‌ها نمایش داده نمی‌شود.
                  {project.statsHiddenBy === "template" && " (آمار این تمپلیت از قبل کامل مخفی است.)"}</small>
              </span>
            </label>
            <div className="dp-actions ne-actions">
              <button className="btn ghost sm danger" onClick={delActivity}><Trash2 size={14} /> حذف فعالیت</button>
              <button className="btn gold sm" disabled={!editAct.title.trim() || logoBusy} onClick={saveActivityEdit}><Save size={14} /> ذخیره</button>
            </div>
          </div>
        </div>
      )}

      {/* ---- cinematic teaser with overlaid meta ---- */}
      <section className="studio">
        <div className="studio-frame cinematic" ref={stageRef}>
          {project.teaser_url ? (
            <>
              <SmartVideo
                ref={videoRef}
                className="studio-video cover"
                src={heroVid || admin ? project.teaser_url : undefined}
                onPlaying={() => setHeroPlaying(true)}
                autoPlay muted loop playsInline preload="auto"
              />
              {posterOk && (
                <ThumbImg className={`studio-poster ${heroPlaying ? "hide" : ""}`} url={project.teaser_url} w={1280} alt=""
                  decoding="async" onFail={() => setPosterOk(false)} />
              )}
            </>
          ) : (
            <div className="studio-empty" style={{ background: gradFor(project.id) }}>
              <Film size={46} strokeWidth={1.2} />
              {admin && teaserPct === null && (
                <div className="studio-empty-actions">
                  <button className="btn light sm" onClick={() => teaserRef.current?.click()}>
                    <Upload size={15} /> بارگذاری تیزر
                  </button>
                  <button className="btn light sm" onClick={() => setTeaserPick(true)}>
                    <Clapperboard size={15} /> انتخاب از آثار
                  </button>
                </div>
              )}
              {admin && teaserPct !== null && (
                <div className="teaser-upload-progress">
                  <div className="upload-progress-bar" style={{ width: teaserPct + "%" }} />
                  <span className="upload-progress-t">{toFa(teaserPct)}٪</span>
                </div>
              )}
            </div>
          )}

          {/* gradient + meta overlay */}
          <div className="studio-scrim" />
          <div className="studio-meta">
            <span className="sm-eyebrow">
              {project.start_date ? formatJalali(project.start_date) : "بدون تاریخ"}
              {project.end_date ? ` تا ${formatJalali(project.end_date)}` : ""}
            </span>
            <ActTitle p={project} as="h1" />
            {project.sub && <p>{project.sub}</p>}
            {vod && (
              <>
                <div className="vod-chips">
                  <span>{toFa(works.length)} اثر</span>
                  {totalViews > 0 && <span><Eye size={13} /> {fmtNum(totalViews)} بازدید</span>}
                </div>
              </>
            )}
          </div>

          {/* controls bottom-left */}
          {project.teaser_url && (
            <div className="studio-controls floating">
              <button className="ic-btn" title="پخش از ابتدا"
                onClick={() => { if (videoRef.current) { videoRef.current.currentTime = 0; videoRef.current.play(); } }}>
                <RotateCcw size={17} />
              </button>
              <button className="ic-btn" title={muted ? "صدا" : "بی‌صدا"}
                onClick={() => { const v = videoRef.current; if (v) { v.muted = !v.muted; setMuted(v.muted); } }}>
                {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
              </button>
              {admin && (
                <button className="ic-btn" title="تغییر تیزر (بارگذاری فایل)" onClick={() => teaserRef.current?.click()}>
                  {teaserPct !== null ? <span className="teaser-pct-badge">{toFa(teaserPct)}٪</span> : <RefreshCw size={16} />}
                </button>
              )}
              {admin && (
                <button className="ic-btn" title="انتخاب تیزر از آثار همین فعالیت" onClick={() => setTeaserPick(true)}>
                  <Clapperboard size={16} />
                </button>
              )}
              <button className="ic-btn" title={isFs ? "خروج از تمام‌صفحه" : "تمام‌صفحه"} onClick={goFullscreen}>
                {isFs ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
              </button>
            </div>
          )}
        </div>
        <input ref={teaserRef} type="file" accept="video/*" hidden onChange={onTeaser} />
      </section>
      {teaserPick && (
        <TeaserPicker projectId={project.id} current={project.teaser_url}
          onPicked={(url) => { setTeaserPick(false); setProject((p) => ({ ...p, teaser_url: url })); loadProject(); }}
          onClose={() => setTeaserPick(false)} />
      )}

      {/* ---- stats — centered ----
           people who can't edit them only see stats that have a value; with none,
           the whole section (heading included) is left out */}
      {(canEditStats || shownStats.length > 0) && (
      <section className="stats-section">
        <div className="row-head">
          <h2>آمار پروژه</h2>
          {canEditStats && (
            <button className="btn ghost sm"
              onClick={() => setStats([...project.stats, { label: "", value: "", descr: "" }])}>
              <Plus size={14} /> افزودن فیلد
            </button>
          )}
        </div>
        <datalist id="stat-label-options">
          {statLabels.map((v) => <option key={v} value={v} />)}
        </datalist>
        <div className="stats-row centered">
          {shownStats.map((s, i) => (
            <div className="stat-card" key={i}>
              {canEditStats ? (
                <>
                  <input className="stat-val-in" value={s.value} placeholder="۰"
                    onChange={(e) => setStats(project.stats.map((x, j) => j === i ? { ...x, value: formatNumberInput(e.target.value) } : x))} />
                  <input className="stat-lbl-in" value={s.label} list="stat-label-options" placeholder="عنوان آمار"
                    onChange={(e) => setStats(project.stats.map((x, j) => j === i ? { ...x, label: e.target.value } : x))} />
                  <textarea className="stat-descr-in" placeholder="توضیح (اختیاری)" value={s.descr || ""} rows={1}
                    ref={(el) => { if (el) { el.style.height = "auto"; el.style.height = el.scrollHeight + "px"; } }}
                    onChange={(e) => setStats(project.stats.map((x, j) => j === i ? { ...x, descr: e.target.value } : x))} />
                  <div className="stat-tools">
                    <button disabled={i === 0}
                      onClick={() => { const a=[...project.stats];[a[i-1],a[i]]=[a[i],a[i-1]];setStats(a); }}>
                      <MoveRight size={13} />
                    </button>
                    <button disabled={i === project.stats.length - 1}
                      onClick={() => { const a=[...project.stats];[a[i+1],a[i]]=[a[i],a[i+1]];setStats(a); }}>
                      <MoveLeft size={13} />
                    </button>
                    <button onClick={() => setStats(project.stats.filter((_, j) => j !== i))}>
                      <Trash2 size={13} />
                    </button>
                  </div>
                </>
              ) : (
                <button type="button" className="stat-card-view"
                  disabled={!s.descr}
                  title={s.descr || ""}
                  onClick={() => s.descr && setOpenStat(openStat === i ? null : i)}>
                  <span className="stat-val">{s.value}</span>
                  <span className="stat-lbl">{s.label}</span>
                  {s.descr && (
                    <>
                      <Info size={12} className="stat-info-ic" />
                      {openStat === i && <span className="stat-descr-pop">{s.descr}</span>}
                    </>
                  )}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
      )}

      {/* ---- works ---- */}
      <section className="works-section">
        {!vod && (
          <div className="row-head">
            <h2>آثار منتخب <span className="count-badge">{toFa(works.length)}</span></h2>
            {admin && (
              <div className="row-head-actions">
                {canDrop && (
                  <button className={`btn ghost sm ${batchOpen ? "on" : ""}`} onClick={() => { setBatchOpen((v) => !v); setReconOpen(false); }}
                    title="چند فایل را یکجا آپلود کنید (یا فایل‌ها را روی صفحه بکشید و رها کنید)">
                    <Upload size={14} /> آپلود گروهی
                    {!batchOpen && batchCount(project.id) > 0 && <span className="count-badge">{toFa(batchCount(project.id))}</span>}
                  </button>
                )}
                {canDrop && (
                  <button className={`btn ghost sm ${reconOpen ? "on" : ""}`} onClick={() => { setReconOpen((v) => !v); setBatchOpen(false); }}
                    title="آثاری که از اکسل آمده‌اند را با فایل‌هایشان تطبیق بده و وضعیت را ببین">
                    <FileSpreadsheet size={14} /> تطبیق فایل‌ها
                    {!reconOpen && works.filter((w) => w.needsFile).length > 0 && <span className="count-badge warn">{toFa(works.filter((w) => w.needsFile).length)}</span>}
                  </button>
                )}
                {canManage && works.length > 1 && (
                  <button className="btn ghost sm" title="چیدن ترتیب آثار این فعالیت با کشیدن و رها کردن"
                    onClick={() => api.works({ projectId: project.id, sort: "manual" })
                      .then((w) => setReorderList(Array.isArray(w) ? w : [])).catch(() => {})}>
                    <ListOrdered size={14} /> ترتیب آثار
                  </button>
                )}
                <button className="btn ghost sm" onClick={() => setAddOpen((v) => !v)}>
                  <Plus size={14} /> افزودن اثر
                </button>
              </div>
            )}
          </div>
        )}

        {reorderList && (
          <ReorderActivities
            items={reorderList}
            heading={`ترتیب آثار «${project.title}»`}
            hint="آثار را از دستگیره بکشید و جابه‌جا کنید (یا با دکمه‌های بالا/پایین)، بعد «ذخیره» بزنید. صفحهٔ نمایش و «اثر بعدی/قبلی» همین ترتیب را دنبال می‌کنند."
            saveOrder={(ids) => api.reorderWorks(project.id, ids)}
            thumbOf={(w) => (w.url ? thumbOf(w.url, 480) || (mediaKind(w.url, w.type) === "image" ? w.url : null) : null)}
            subOf={(w) => [String(w.type || "").split(",").filter(Boolean).map((k) => types.find((t) => t.key === k)?.label || k).join("، "), w.event_date ? formatJalali(w.event_date) : ""].filter(Boolean).join(" · ") || "—"}
            onSaved={() => { setReorderList(null); setSort("manual"); setRefresh((x) => x + 1); }}
            onClose={() => setReorderList(null)}
          />
        )}

        {reconOpen && canDrop && (
          <FileRecon projectId={project.id} onClose={() => setReconOpen(false)} onChanged={() => setRefresh((x) => x + 1)}
            incoming={reconDrop} onIncomingTaken={() => setReconDrop(null)} />
        )}
        {batchOpen && canDrop && (
          <BatchUpload
            projectId={project.id} types={types}
            incoming={dropFiles} onIncomingTaken={() => setDropFiles(null)}
            onAdded={() => setRefresh((x) => x + 1)}
            onClose={() => setBatchOpen(false)}
          />
        )}
        {dragActive && (
          <div className="drop-overlay" aria-hidden="true">
            {reconOpen
              ? <div><FileSpreadsheet size={34} /><b>رها کنید تا به اثرهای اکسل وصل شود</b><span>هر فایل با نام اصلی‌اش به اثر مربوط می‌رود (پنل «تطبیق فایل‌ها»)</span></div>
              : <div><Upload size={34} /><b>رها کنید تا آپلود گروهی شروع شود</b><span>هر فایل یک اثر جدا در همین فعالیت می‌شود</span></div>}
          </div>
        )}

        {addOpen && admin && (
          <AddWork
            projectId={project.id} types={types} reloadMeta={reloadMeta}
            copyFrom={copySource}
            onImported={() => { setReconOpen(true); setBatchOpen(false); }}
            onAdded={() => {
              setAddOpen(false);
              setCopySource(null);
              setQ(""); setType("all"); setSort("new"); setViewMode("list"); setFeaturedOnly(false);
              setRefresh((x) => x + 1);   // force refetch even if filters unchanged
            }}
            onClose={() => { setAddOpen(false); setCopySource(null); }}
          />
        )}

        {copyWorkTarget && (
          <CopyWorkModal
            work={copyWorkTarget}
            currentProjectId={project.id}
            canMove={!locked || isOwner}
            onClose={() => setCopyWorkTarget(null)}
            onDone={() => { setCopyWorkTarget(null); setRefresh((x) => x + 1); }}
          />
        )}

        {albumOpen && selectedWorks.length > 1 && (
          <AlbumMergeModal
            projectId={project.id} works={selectedWorks}
            onClose={() => setAlbumOpen(false)}
            onDone={() => { setAlbumOpen(false); exitSelectMode(); setRefresh((x) => x + 1); }}
          />
        )}
        {bulkCopyOpen && selectedWorks.length > 0 && (
          <CopyWorkModal
            works={selectedWorks}
            currentProjectId={project.id}
            canMove={!locked || isOwner}
            onClose={() => setBulkCopyOpen(false)}
            onDone={() => { setBulkCopyOpen(false); exitSelectMode(); setRefresh((x) => x + 1); }}
          />
        )}

        {vod ? (
          <VodBrowser
            works={works} types={types} typeLabel={typeLabel} onOpen={(w) => goToWork(w.id)}
            q={q} setQ={setQ} type={type} setType={setType}
            featuredOnly={featuredOnly} setFeaturedOnly={setFeaturedOnly}
            initialSeeAll={seeAllView.key} initialSort={seeAllView.sort} initialSeeAllQ={seeAllView.q} restoreWorkId={restoreWorkId}
            onSeeAllChange={(key, sort, sq) => setSeeAllView((v) => (v.key === key && v.sort === sort && v.q === sq ? v : { key, sort, q: sq }))}
          />
        ) : (
          <>
        {/* unified toolbar */}
        <div className="works-toolbar">
          <div className="search-box small flex-1">
            <Search size={16} className="muted" />
            <input value={q} onChange={(e) => setQ(e.target.value)}
              placeholder={admin ? "جستجو در عنوان، شرح، محور، کمپین، کلیدواژه، نام فایل…" : "جستجو در عنوان، شرح، محور، کمپین، کلیدواژه…"} />
            {q && <button className="x-btn" onClick={() => setQ("")}><X size={14} /></button>}
          </div>
          <div className="sort">
            <span className="muted-sm">نوع</span>
            <select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="all">همه</option>
              {types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
          </div>
          <div className="sort">
            <ArrowUpDown size={15} className="muted" />
            <select value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="manual">ترتیب دستی</option>
              <option value="new">جدیدترین</option>
              <option value="old">قدیمی‌ترین</option>
              <option value="views">پربازدیدترین</option>
              <option value="title">عنوان</option>
            </select>
          </div>
          <button className={`sort featured-filter ${featuredOnly ? "on" : ""}`}
            onClick={() => setFeaturedOnly((v) => !v)} title="فقط آثار شاخص">
            <Star size={15} fill={featuredOnly ? "currentColor" : "none"} /> شاخص
          </button>
          <div className="vmode">
            <button className={viewMode === "grid" ? "on" : ""} onClick={() => setViewMode("grid")}>
              <LayoutGrid size={16} />
            </button>
            <button className={viewMode === "list" ? "on" : ""} onClick={() => setViewMode("list")}>
              <ListIcon size={16} />
            </button>
          </div>
          {admin && works.length > 0 && (
            <button className={`sort ${selectMode ? "on" : ""}`}
              onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}>
              <CheckSquare size={15} /> {selectMode ? "لغو انتخاب" : "انتخاب چندتایی"}
            </button>
          )}
        </div>

        {selectMode && (
          <div className="bulk-bar">
            <span className="muted-sm">{toFa(selectedIds.size)} اثر انتخاب شده</span>
            <div className="bulk-bar-actions">
              <button className="btn ghost sm" onClick={() => setSelectedIds(new Set(works.map((w) => w.id)))}>
                انتخاب همه ({toFa(works.length)})
              </button>
              {canManage && (
                <button className="btn gold sm" disabled={selectedIds.size < 2} onClick={() => setAlbumOpen(true)}
                  title={selectedIds.size < 2 ? "حداقل دو اثر انتخاب کن" : "فایل‌های آثار انتخاب‌شده را در یک اثر (آلبوم) جمع کن"}>
                  <Images size={14} /> ساخت آلبوم
                </button>
              )}
              <button className="btn gold sm" disabled={selectedIds.size === 0} onClick={() => setBulkCopyOpen(true)}>
                <FolderInput size={14} /> کپی به فعالیت دیگر
              </button>
            </div>
          </div>
        )}

        {viewMode === "grid" ? (
          <div className="works-grid">
            {chunk.shown.map((w) => (
              <div key={w.id} id={`work-${w.id}`} className={`work-card ${w.featured ? "is-featured" : ""} ${selectMode && selectedIds.has(w.id) ? "is-selected" : ""}`} onClick={() => onCardClick(w)} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onCardClick(w); } }} role="button" tabIndex={0}>
                {selectMode && (
                  <label className="card-select-check" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={selectedIds.has(w.id)} onChange={() => toggleSelect(w.id)} />
                  </label>
                )}
                {admin && !selectMode && (
                  <div className="card-admin-tools">
                    <button className={`card-star ${w.featured ? "on" : ""}`} title={w.featured ? "حذف از آثار شاخص" : "علامت‌گذاری به‌عنوان اثر شاخص"}
                      onClick={async (e) => { e.stopPropagation(); await api.updateWork(w.id, { featured: w.featured ? 0 : 1 }); setRefresh((x) => x + 1); }}>
                      <Star size={14} fill={w.featured ? "currentColor" : "none"} />
                    </button>
                    <button className="card-copy" title="کپی اطلاعات این اثر"
                      onClick={(e) => { e.stopPropagation(); setCopySource(w); setAddOpen(true); }}>
                      <Copy size={14} />
                    </button>
                    <button className="card-copy" title="کپی به فعالیت دیگر"
                      onClick={(e) => { e.stopPropagation(); setCopyWorkTarget(w); }}>
                      <FolderInput size={14} />
                    </button>
                    <button className="card-del" title="حذف اثر"
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (await confirmDialog(`«${w.title}» حذف شود؟`, { tone: "danger", confirmLabel: "حذف" })) { await api.delWork(w.id); setRefresh((x) => x + 1); }
                      }}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                )}
                <LazyMedia work={w} />
                <AlbumBadge work={w} />
                {admin && w.needsFile && <NeedsFileBadge />}
                <div className="work-meta">
                  <div className="work-top">
                    <span className="chip">{typeLabel(w.type)}</span>
                    {w.statsHiddenBy && !admin ? null : (
                      <span className="views" title={w.statsHiddenBy ? "آمار برای بازدیدکننده‌ها مخفی است" : undefined}>
                        {w.statsHiddenBy ? <EyeOff size={13} /> : <Eye size={13} />} {fmtNum(w.totalViews)}
                      </span>
                    )}
                  </div>
                  <h3>{!!w.featured && <Star size={13} className="title-star" fill="currentColor" />} {w.title}</h3>
                  <p className="muted-sm">{w.axis}{w.axis && w.campaign ? " · " : ""}{w.campaign}</p>
                  {admin && w.fileName && <p className="wr-fname" title="نام فایل در اکسل (فقط برای مدیر)"><FileSpreadsheet size={12} /> <bdi>{w.fileName}</bdi></p>}
                </div>
              </div>
            ))}
            {chunk.sentinel}
            {works.length === 0 && (
              hasFilters
                ? <EmptyState icon={SearchX} title="اثری پیدا نشد" text="فیلترها یا عبارت جستجو را تغییر بده تا آثار بیشتری ببینی."
                    action={<button className="btn ghost sm" onClick={() => { setQ(""); setType("all"); setFeaturedOnly(false); }}>پاک‌کردن فیلترها</button>} />
                : <EmptyState icon={FolderOpen} title="هنوز اثری ثبت نشده" text="اولین اثر این فعالیت را اضافه کن تا اینجا نمایش داده شود."
                    action={admin ? <button className="btn gold sm" onClick={() => setAddOpen(true)}><Plus size={14} /> افزودن اثر</button> : null} />
            )}
          </div>
        ) : (
          <div className="works-list">
            {chunk.shown.map((w) => (
              <div key={w.id} id={`work-${w.id}`} className={`work-row ${w.featured ? "is-featured" : ""} ${selectMode && selectedIds.has(w.id) ? "is-selected" : ""}`} onClick={() => onCardClick(w)} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onCardClick(w); } }} role="button" tabIndex={0}>
                {selectMode && (
                  <label className="card-select-check row-select-check" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={selectedIds.has(w.id)} onChange={() => toggleSelect(w.id)} />
                  </label>
                )}
                <div className="wr-thumb"><LazyMedia work={w} small /><AlbumBadge work={w} />{admin && w.needsFile && <NeedsFileBadge />}</div>
                <div className="wr-body">
                  <div className="wr-line1">
                    <span className="chip">{typeLabel(w.type)}</span>
                    <h3>{!!w.featured && <Star size={13} className="title-star" fill="currentColor" />} {w.title}</h3>
                    {admin && !selectMode && (
                      <div className="row-admin-tools">
                        <button className={`card-star ${w.featured ? "on" : ""}`} title={w.featured ? "حذف از آثار شاخص" : "اثر شاخص"}
                          onClick={async (e) => { e.stopPropagation(); await api.updateWork(w.id, { featured: w.featured ? 0 : 1 }); setRefresh((x) => x + 1); }}>
                          <Star size={14} fill={w.featured ? "currentColor" : "none"} />
                        </button>
                        <button className="row-copy" title="کپی اطلاعات این اثر"
                          onClick={(e) => { e.stopPropagation(); setCopySource(w); setAddOpen(true); }}>
                          <Copy size={14} />
                        </button>
                        <button className="row-copy" title="کپی به فعالیت دیگر"
                          onClick={(e) => { e.stopPropagation(); setCopyWorkTarget(w); }}>
                          <FolderInput size={14} />
                        </button>
                        <button className="row-del" title="حذف اثر"
                          onClick={async (e) => {
                            e.stopPropagation();
                            if (await confirmDialog(`«${w.title}» حذف شود؟`, { tone: "danger", confirmLabel: "حذف" })) { await api.delWork(w.id); setRefresh((x) => x + 1); }
                          }}>
                          <Trash2 size={14} />
                        </button>
                      </div>
                    )}
                  </div>
                  <p className="muted-sm">{w.descr}</p>
                  <div className="wr-meta">
                    <span>محور: {w.axis || "—"}</span>
                    <span>کمپین: {w.campaign || "—"}</span>
                    {w.event_date && <span>تاریخ: {formatJalali(w.event_date)}</span>}
                    {admin && w.fileName && <span className="wr-fname" title="نام فایل در اکسل (فقط برای مدیر)"><FileSpreadsheet size={12} /> <bdi>{w.fileName}</bdi></span>}
                    {w.statsHiddenBy && !admin ? null : (
                      <span title={w.statsHiddenBy ? "آمار برای بازدیدکننده‌ها مخفی است" : undefined}>
                        {w.statsHiddenBy ? <EyeOff size={12} /> : <Eye size={12} />} {fmtNum(w.totalViews)}
                      </span>
                    )}
                  </div>
                  {w.keywords?.length > 0 && (
                    <div className="wr-kws">
                      {w.keywords.map((k) => (
                        <span key={k} className="kw-tag sm">{k}</span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {chunk.sentinel}
            {works.length === 0 && (
              hasFilters
                ? <EmptyState icon={SearchX} title="اثری پیدا نشد" text="فیلترها یا عبارت جستجو را تغییر بده تا آثار بیشتری ببینی."
                    action={<button className="btn ghost sm" onClick={() => { setQ(""); setType("all"); setFeaturedOnly(false); }}>پاک‌کردن فیلترها</button>} />
                : <EmptyState icon={FolderOpen} title="هنوز اثری ثبت نشده" text="اولین اثر این فعالیت را اضافه کن تا اینجا نمایش داده شود."
                    action={admin ? <button className="btn gold sm" onClick={() => setAddOpen(true)}><Plus size={14} /> افزودن اثر</button> : null} />
            )}
          </div>
        )}
          </>
        )}
      </section>
    </div>
  );
}

/* ---- media block — handles vertical videos ---- */
/* captures a representative (non-black) frame for video thumbnails.
   many videos fade in from black, so a single fixed seek point often lands on
   a black frame — this tries a few points further into the clip until it
   finds one that isn't near-black, instead of settling for the first try. */

// module-level cache: once a poster is computed for a URL, reuse it — this avoids
// re-decoding the same video (and any brief flash while the real frame loads)
// every time the works list remounts, e.g. after navigating back from a work's page.
const posterCache = new Map();

/* کش پایدار (IndexedDB): فریم هر ویدئو در هر مرورگر فقط یک‌بار گرفته می‌شود، نه در هر بازدید */
let idbPromise = null;
function idb() {
  if (!idbPromise) {
    idbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open("madar-thumbs", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("t");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  return idbPromise;
}
async function idbGet(key) {
  const db = await idb();
  if (!db) return null;
  return new Promise((res) => {
    try { const r = db.transaction("t").objectStore("t").get(key); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null); }
    catch { res(null); }
  });
}
async function idbSet(key, val) {
  const db = await idb();
  if (!db) return;
  try { db.transaction("t", "readwrite").objectStore("t").put(val, key); } catch {}
}

/* صف گرفتن فریم: حداکثر دو ویدئو هم‌زمان باز می‌شوند. قبلاً صفحه‌ای پر از کارت ویدئو
   ده‌ها دانلود هم‌زمان از فایل‌های ده‌ها مگابایتی راه می‌انداخت. */
const capQueue = [];
let capRunning = 0;
const CAP_MAX = 2;
function capPump() {
  while (capRunning < CAP_MAX && capQueue.length) {
    const t = capQueue.shift();
    if (t.cancelled) continue;
    capRunning++;
    t.run().then(t.resolve, () => t.resolve(null)).finally(() => { capRunning--; capPump(); });
  }
}
function capEnqueue(run) {
  const t = { cancelled: false, run };
  t.promise = new Promise((resolve) => { t.resolve = resolve; });
  capQueue.push(t);
  capPump();
  return t;
}

/* یک فریم نمایندهٔ ویدئو: فقط metadata می‌خواند، یک‌بار seek می‌کند (جایی نزدیک ابتدا که معمولاً
   فقط چند صد کیلوبایت داده می‌خواهد)، و فقط اگر فریم سیاه بود یک‌بار دیگر تلاش می‌کند. */
function captureFrame(url) {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "metadata";
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true; clearTimeout(timer);
      v.removeAttribute("src"); try { v.load(); } catch {}
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 20000);
    const grab = () => {
      try {
        const w = v.videoWidth || 320, h = v.videoHeight || 180, sc = Math.min(1, 480 / w);
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(w * sc)); c.height = Math.max(1, Math.round(h * sc));
        const g = c.getContext("2d");
        g.drawImage(v, 0, 0, c.width, c.height);
        return { c, g };
      } catch { return null; }
    };
    const dark = (g, w, h) => {
      try {
        const { data } = g.getImageData(0, 0, w, h);
        let sum = 0, n = 0;
        for (let i = 0; i < data.length; i += 4 * 37) { sum += data[i] + data[i + 1] + data[i + 2]; n++; }
        return n > 0 && sum / (n * 3) < 12;
      } catch { return false; }
    };
    v.addEventListener("error", () => finish(null), { once: true });
    v.addEventListener("loadedmetadata", () => {
      const dur = isFinite(v.duration) && v.duration > 0 ? v.duration : 2;
      const tries = [Math.min(1, dur * 0.1), dur * 0.35];
      let i = 0;
      const onSeeked = () => {
        const f = grab();
        if (!f) return finish(null);
        if (dark(f.g, f.c.width, f.c.height) && i < tries.length - 1) { i++; return seek(); }
        try { finish(f.c.toDataURL("image/jpeg", 0.72)); } catch { finish(null); }
      };
      const seek = () => {
        v.addEventListener("seeked", onSeeked, { once: true });
        try { v.currentTime = Math.max(0.05, tries[i]); } catch { finish(null); }
      };
      seek();
    }, { once: true });
    v.src = url;
  });
}

/* کاور ویدئو: بندانگشتی سرور (۱۱ کیلوبایت) به‌جای باز کردن خود ویدئو؛ فقط اگر نبود، فریم‌گیری مرورگر */
export function VideoCover({ url, className }) {
  const [clientCapture, setClientCapture] = useState(!thumbOf(url, 480));
  if (clientCapture) return <VideoThumb url={url} className={className} />;
  return <ThumbImg url={url} w={480} className={className} onFail={() => setClientCapture(true)} loading="lazy" decoding="async" />;
}

export function VideoThumb({ url, className }) {
  const [poster, setPoster] = useState(() => posterCache.get(url) || null);
  useEffect(() => {
    if (poster) return;
    let off = false, task = null;
    (async () => {
      const cached = await idbGet(url);
      if (off) return;
      if (cached) { posterCache.set(url, cached); setPoster(cached); return; }
      task = capEnqueue(() => (off ? Promise.resolve(null) : captureFrame(url)));
      const data = await task.promise;
      if (data) { posterCache.set(url, data); idbSet(url, data); }
      if (!off && data) setPoster(data);
    })();
    return () => { off = true; if (task) task.cancelled = true; };
  }, [url]);

  if (poster) return <img className={className} src={poster} alt="" />;
  // تا گرفته‌شدن فریم (یا اگر نشد) گرادیان نشان می‌دهیم، نه یک <video> سیاه
  return (
    <div className={`${className} vt-placeholder`} style={{ background: gradFor(url) }}>
      <Play size={18} strokeWidth={1.6} />
    </div>
  );
}

export function mediaKind(url, fallback) {
  if (fallback === "link") return "link"; // explicit link kind is never re-guessed from the URL
  const ext = String(url || "").toLowerCase().split(/[?#]/)[0].split(".").pop();
  if (["mp4", "webm", "mov", "mkv", "avi", "m4v", "ogv"].includes(ext)) return "video";
  if (["mp3", "wav", "ogg", "oga", "m4a", "aac", "flac", "opus"].includes(ext)) return "audio";
  if (["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif"].includes(ext)) return "image";
  return fallback || "image";
}

export function linkHost(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); }
  catch { return String(url || "").slice(0, 30); }
}

export function Media({ work, small, big }) {
  const Icon = ICONS[work.type] || Play;
  // trust the file's actual extension over the work's declared type
  const kind = work.url ? mediaKind(work.url, work.type) : work.type;
  if (kind === "link" && work.url) {
    return (
      <a className="media media-ph media-link" href={work.url} target="_blank" rel="noreferrer"
        style={{ background: gradFor(work.id) }} onClick={(e) => e.stopPropagation()}>
        <Link2 size={big ? 40 : small ? 18 : 26} strokeWidth={1.4} />
        <span className="media-link-t">{linkHost(work.url)}</span>
      </a>
    );
  }
  if (work.url && kind === "video") {
    if (big) {
      return (
        <div className="media-wrap media-wrap-big">
          <SmartVideo className="media media-contain" src={work.url}
            controls autoPlay playsInline qualityMenu menuClassName="stage-quality" />
        </div>
      );
    }
    // grid/list thumbnail: بندانگشتی ساخته‌شده در سرور؛ اگر نشد، یک فریم در مرورگر گرفته می‌شود
    return (
      <div className="media-wrap">
        <VideoCover url={work.url} className="media media-contain" />
      </div>
    );
  }
  if (work.url && kind === "audio") {
    return (
      <div className="media media-ph" style={{ background: gradFor(work.id) }}>
        <audio src={work.url} controls preload="metadata" style={{ width: "86%" }} />
      </div>
    );
  }
  if (work.url) {
    return (
      <div className={`media-wrap ${big ? "media-wrap-big" : ""}`}>
        {big || !thumbOf(work.url, 480)
          ? <img className="media media-contain" src={work.url} alt={work.title}
              loading={big ? undefined : "lazy"} decoding="async" />
          : <ThumbImg className="media media-contain" url={work.url} w={480} alt={work.title} loading="lazy" decoding="async" />}
      </div>
    );
  }
  return (
    <div className="media media-ph" style={{ background: gradFor(work.id) }}>
      <Icon size={big ? 54 : small ? 22 : 30} strokeWidth={1.4} />
      {big && <span className="media-ph-t">{work.title}</span>}
    </div>
  );
}

/* Media که فقط وقتی کارت نزدیک صفحه است ساخته می‌شود؛ قبل از آن گرادیان هم‌ارتفاع نشان می‌دهد */
/* شمار فایل‌های آلبوم روی کارت اثر (فقط تصویر/ویدئو؛ لینک و موسیقی جزو آلبوم نیستند).
   کوچک و کم‌رنگ — فقط برای اینکه پیش از ورود معلوم باشد اثر چند فایل دارد. */
export function albumCount(w) {
  return (w && Array.isArray(w.media) ? w.media : [])
    .filter((m) => { const k = mediaKind(m.url, m.kind); return k === "image" || k === "video"; }).length;
}
/* نشانهٔ مدیر: اثر از اکسل آمده و فایلش هنوز وصل نشده (جزئیات در «تطبیق فایل‌ها») */
function NeedsFileBadge() {
  return <span className="needs-file-badge" title="این اثر از اکسل آمده و هنوز فایلش وصل نشده">بدون فایل</span>;
}

export function AlbumBadge({ work }) {
  const n = albumCount(work);
  if (n < 2) return null;
  return (
    <span className="album-badge" title={`آلبوم: ${toFa(n)} فایل`} aria-label={`آلبوم با ${toFa(n)} فایل`}>
      <Images size={11} strokeWidth={2.2} aria-hidden="true" />{toFa(n)}
    </span>
  );
}

export function LazyMedia({ work, small, fill }) {
  const style = fill ? { position: "absolute", inset: 0 } : { height: small ? 80 : 160 };
  return (
    <LazyMount className="lazy-media" style={style}
      placeholder={<div className="media media-ph" style={{ background: gradFor(work.id), height: "100%", minHeight: 0 }} />}>
      <Media work={work} small={small} />
    </LazyMount>
  );
}

// زمینهٔ جایگزین تا وقتی تصویر/ویدئو بارگذاری نشده (یا فایلی ندارد): یک خاکستری سادهٔ هم‌رنگ تم.
// (قبلاً برای هر اثر یک گرادیان رنگی تصادفی بود؛ امضای تابع برای سازگاری با همهٔ استفاده‌ها مانده است)
export function gradFor() {
  return "var(--ph-bg)";
}

/* ---- add work + Excel import ---- */
function AddWork({ projectId, types, reloadMeta, onAdded, onImported, copyFrom, onClose }) {
  const DRAFT_KEY = `madar_draft_work_${projectId}`;
  const savedDraft = !copyFrom ? loadWorkDraft(DRAFT_KEY) : null;
  const [tab, setTab] = useState("manual"); // "manual" | "excel"
  const [f, setF] = useState(() => copyFrom ? {
    type: copyFrom.type, title: copyFrom.title, axis: copyFrom.axis || "",
    campaign: copyFrom.campaign || "", descr: copyFrom.descr || "",
    event_date: copyFrom.event_date || null, keywords: copyFrom.keywords || [],
    url: null, featured: 0,
  } : (savedDraft?.f || {
    type: types[0]?.key || "video", title: "", axis: "", campaign: "",
    descr: "", event_date: null, keywords: [], url: null, featured: 0,
  }));
  const [fileName,  setFileName]  = useState("");
  const [mediaList, setMediaList] = useState(() => (!copyFrom && savedDraft?.mediaList) || []);   // [{url, kind, name}]
  // copy-flow forms keep no draft, so give each its own queue target
  const uploadKey = useRef(copyFrom ? `newwork-copy:${projectId}:${Date.now()}` : `newwork:${projectId}`).current;
  const uploadSum = summarize(useUploads(uploadKey));
  const uploading = !!uploadSum;
  const [addType,   setAddType]   = useState(false);
  const [newType,   setNewType]   = useState({ key: "", label: "" });
  const [importing, setImporting] = useState(false);
  const [importLog, setImportLog] = useState("");
  const [axisList, setAxisList] = useState([]);
  const [campList, setCampList] = useState([]);
  const [linkUrl, setLinkUrl] = useState("");
  const fileRef    = useRef(null);
  const excelRef   = useRef(null);

  // persist as a draft on every change (skipped entirely for the "copy" flow)
  useEffect(() => {
    if (copyFrom) return;
    saveWorkDraft(DRAFT_KEY, { f, mediaList });
  }, [f, mediaList, copyFrom]);

  useEffect(() => {
    api.fieldValues("axis").then((v) => setAxisList(Array.isArray(v) ? v : [])).catch(() => {});
    api.fieldValues("campaign").then((v) => setCampList(Array.isArray(v) ? v : [])).catch(() => {});
  }, []);

  const kindOf = (file) => {
    const t = file.type || "";
    if (t.startsWith("video")) return "video";
    if (t.startsWith("audio")) return "audio";
    if (t.startsWith("image")) return "image";
    return mediaKind(file.name, "image"); // MIME missing → detect by extension
  };

  // finished uploads land in this form while it's open; when it's closed they
  // go into the saved draft (normal form) — see uploads.js
  useLayoutEffect(() => registerTarget(uploadKey, (item) => {
    setMediaList((prev) => [...prev, item]);
  }), [uploadKey]);

  // files go to the global upload queue, so they keep uploading even if the
  // form is closed or the user moves to another page
  const pick = (e) => {
    const files = Array.from(e.target.files || []);
    if (fileRef.current) fileRef.current.value = "";
    if (!files.length) return;
    enqueue(files, {
      key: uploadKey,
      label: copyFrom ? `کپی «${copyFrom.title}»` : "اثر جدید (پیش‌نویس)",
      view: { name: "project", id: projectId },
      makeItem: (file, url) => ({ url, kind: kindOf(file), name: file.name }),
      mountedNote: "به فرم ثبت اثر اضافه شد.",
      fallback: copyFrom
        ? () => "فرم کپی بسته شده بود؛ فایل بارگذاری شد ولی به اثری وصل نشد."
        : (item) => {
            appendToNewWorkDraft(projectId, item);
            return "به پیش‌نویس اثر جدید اضافه شد؛ «افزودن اثر» را باز کنید.";
          },
    });
  };

  const addLink = () => {
    const u = linkUrl.trim();
    if (!u) return;
    setMediaList((prev) => [...prev, { url: u, kind: "link", name: u }]);
    setLinkUrl("");
  };

  const removeMedia = (i) => setMediaList((prev) => prev.filter((_, j) => j !== i));

  const submit = async () => {
    const media = mediaList.map(({ url, kind }) => ({ url, kind }));
    await api.addWork({ ...f, project_id: projectId, media, url: media[0]?.url || f.url || null });
    clearWorkDraft(DRAFT_KEY);
    onAdded();
  };

  const createType = async () => {
    if (!newType.key || !newType.label) return;
    await api.addType(newType);
    await reloadMeta();
    setF((s) => ({ ...s, type: newType.key }));
    setAddType(false); setNewType({ key: "", label: "" });
  };

  const downloadTemplate = () => {
    const sample = [
      { "عنوان": "نمونه تیزر", "نوع": "ویدئو", "محور": "خانواده", "کمپین": "نوروز ۱۴۰۴",
        "کلیدواژه": "نوروز، خانواده", "شرح": "توضیح نمونه", "تاریخ رویداد": "2025-03-21", "نام فایل": "teaser-nowruz.mp4" },
      { "عنوان": "نمونه پوستر", "نوع": "پوستر", "محور": "", "کمپین": "",
        "کلیدواژه": "پوستر", "شرح": "", "تاریخ رویداد": "", "نام فایل": "poster-1.jpg" },
    ];
    const ws = XLSX.utils.json_to_sheet(sample);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "آثار");
    XLSX.writeFile(wb, "madar-template.xlsx");
  };

  // Excel import via SheetJS (loaded from CDN inside effect, or using dynamic import)
  const handleExcel = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true); setImportLog("در حال پردازش فایل…");
    try {
      const buf  = await file.arrayBuffer();
      const wb   = XLSX.read(new Uint8Array(buf), { type: "array" });
      const ws   = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(ws, { defval: "" });
      if (!rows.length) { setImportLog("فایل خالی است یا ستون‌ها شناسایی نشد."); setImporting(false); return; }

      // map a type cell (key OR Persian label) to a valid type key
      const resolveType = (val) => {
        const v = String(val || "").trim();
        if (!v) return types[0]?.key || "video";
        const byKey   = types.find((t) => t.key === v);
        const byLabel = types.find((t) => t.label === v);
        return byKey?.key || byLabel?.key || (types[0]?.key || "video");
      };

      // ردیف‌ها یکجا به سرور می‌روند: آثار قبلاً-ایمپورت‌شده (بدون فایل) با عنوان به ردیف اکسل وصل می‌شوند
      // و دوباره ساخته نمی‌شوند؛ نام فایل‌ها (ستون «نام فایل») فقط برای تطبیق ذخیره می‌شود
      const payload = rows.map((row) => {
        const rawDate = String(row["تاریخ رویداد"] || row["event_date"] || "").trim();
        return {
          title:      String(row["عنوان"] || row["title"] || "").trim(),
          type:       resolveType(row["نوع"] || row["type"]),
          axis:       String(row["محور"]   || row["axis"]     || "").trim(),
          campaign:   String(row["کمپین"]  || row["campaign"] || "").trim(),
          descr:      String(row["شرح"]    || row["descr"]    || "").trim(),
          event_date: isValidISO(rawDate) ? rawDate : null,
          keywords:   String(row["کلیدواژه"] || row["keywords"] || "").split(/[,،]/).map((k) => k.trim()).filter(Boolean),
          file_name:  String(row["نام فایل"] || row["file_name"] || row["file"] || "").trim(),
        };
      });
      // پیش‌نمایش (چیزی ذخیره نمی‌شود): چند اثر به آثار موجود وصل می‌شود و چندتا تازه ساخته می‌شود؛ بعد تأیید
      const pre = await api.importRows(projectId, payload, true);
      if (payload.some((p) => p.file_name)) {
        const msg = `از ${toFa(pre.total)} ردیف: ${toFa(pre.linked)} ردیف به آثار موجود (بدون فایل) وصل می‌شود، ${toFa(pre.created)} اثر تازه ساخته می‌شود`
          + `${pre.skipped?.length ? `، ${toFa(pre.skipped.length)} ردیف با نام فایل تکراری رد می‌شود` : ""}${pre.noTitle ? `، ${toFa(pre.noTitle)} ردیف بدون عنوان نادیده گرفته می‌شود` : ""}. ادامه بدهم؟`;
        if (!(await confirmDialog(msg, { confirmLabel: "ادامه و ایمپورت" }))) { setImportLog("ایمپورت لغو شد؛ چیزی ذخیره نشد."); setImporting(false); e.target.value = ""; return; }
      }
      const rep = await api.importRows(projectId, payload);
      const parts = [];
      if (rep.created) parts.push(`${toFa(rep.created)} اثر جدید`);
      if (rep.linked) parts.push(`${toFa(rep.linked)} اثر از قبل موجود به نام فایل وصل شد`);
      if (rep.claimed) parts.push(`${toFa(rep.claimed)} فایل از قبل آپلودشده خودکار وصل شد`);
      const warns = [];
      if (rep.noTitle) warns.push(`${toFa(rep.noTitle)} ردیف بدون عنوان نادیده گرفته شد`);
      if (rep.skipped?.length) warns.push(`${toFa(rep.skipped.length)} ردیف با نام فایل تکراری رد شد (${rep.skipped.slice(0, 3).map((x) => x.file_name).join("، ")}${rep.skipped.length > 3 ? "…" : ""})`);
      if (rep.created + rep.linked > 0) {
        setImportLog(`✓ ${parts.join("، ") || "انجام شد"}${warns.length ? " — " + warns.join("؛ ") : ""}.`);
        const hasFiles = payload.some((p) => p.file_name);
        onAdded();                       // closes form, resets filters, refetches
        if (hasFiles) onImported?.();    // → صفحهٔ «تطبیق فایل‌ها» باز می‌شود تا فایل‌ها را بیندازند
      } else {
        setImportLog(warns.length ? "چیزی وارد نشد: " + warns.join("؛ ") + "." : "هیچ ردیفی عنوان نداشت؛ چیزی وارد نشد. ستون «عنوان» را بررسی کنید.");
      }
    } catch (err) {
      setImportLog("خطا در خواندن فایل: " + err.message);
    }
    setImporting(false);
  };

  return (
    <div className="add-form">
      {copyFrom && (
        <div className="copy-banner">
          <Copy size={13} /> اطلاعات از «{copyFrom.title}» کپی شد — فقط فایل جدید اضافه کن.
          {onClose && <button className="x-btn" onClick={onClose}><X size={13} /></button>}
        </div>
      )}
      {!copyFrom && savedDraft?.f?.title && (
        <div className="copy-banner draft-banner">
          <Save size={13} /> پیش‌نویس قبلی بازیابی شد.
          <button className="x-btn draft-discard" onClick={() => {
            clearWorkDraft(DRAFT_KEY);
            setF({ type: types[0]?.key || "video", title: "", axis: "", campaign: "", descr: "", event_date: null, keywords: [], url: null, featured: 0 });
            setMediaList([]);
          }}>شروع از نو</button>
        </div>
      )}
      <div className="af-tabs">
        <button className={tab === "manual" ? "af-tab on" : "af-tab"} onClick={() => setTab("manual")}>ثبت دستی</button>
        <button className={tab === "excel"  ? "af-tab on" : "af-tab"} onClick={() => setTab("excel")}>وارد کردن از اکسل</button>
      </div>

      {tab === "manual" && (
        <>
          <div className="af-row">
            <div className="type-multi">
              {types.map((t) => {
                const selectedTypes = (f.type || "").split(",").filter(Boolean);
                const on = selectedTypes.includes(t.key);
                return (
                  <button key={t.key} type="button" className={`type-chip ${on ? "on" : ""}`}
                    onClick={() => {
                      const set = new Set(selectedTypes);
                      if (set.has(t.key)) set.delete(t.key); else set.add(t.key);
                      setF({ ...f, type: Array.from(set).join(",") });
                    }}>
                    {t.label}
                  </button>
                );
              })}
              <button className="mini" onClick={() => setAddType((v) => !v)} title="افزودن/حذف نوع">
                <Plus size={14} />
              </button>
            </div>
            <input placeholder="عنوان اثر" value={f.title}
              onChange={(e) => setF({ ...f, title: e.target.value })} />
          </div>
          <span className="muted-sm type-multi-hint">می‌تونی چند نوع هم‌زمان انتخاب کنی (مثلاً هم ویدئو هم پوستر).</span>
          {addType && (
            <div className="af-row newtype-manage">
              <div className="newtype-list">
                {types.map((t) => (
                  <span key={t.key} className="newtype-row">
                    {t.label}
                    <button className="mini danger" title="حذف این نوع"
                      onClick={async () => {
                        if (await confirmDialog(`نوع «${t.label}» حذف شود؟ آثار ثبت‌شده با این نوع دست‌نخورده می‌مانند.`, { tone: "danger", confirmLabel: "حذف" })) {
                          await api.delType(t.id);
                          setF((prev) => ({ ...prev, type: (prev.type || "").split(",").filter((k) => k !== t.key).join(",") }));
                          await reloadMeta();
                        }
                      }}>
                      <Trash2 size={11} />
                    </button>
                  </span>
                ))}
              </div>
              <div className="af-row">
                <input placeholder="شناسه لاتین (مثل infographic)" value={newType.key}
                  onChange={(e) => setNewType({ ...newType, key: e.target.value })} />
                <input placeholder="عنوان فارسی (مثل اینفوگرافیک)" value={newType.label}
                  onChange={(e) => setNewType({ ...newType, label: e.target.value })} />
                <button className="btn gold sm" onClick={createType}>ثبت نوع</button>
              </div>
            </div>
          )}
          <div className="af-row">
            <input placeholder="محور" value={f.axis} list="axis-options"
              onChange={(e) => setF({ ...f, axis: e.target.value })} />
            <input placeholder="نام کمپین" value={f.campaign} list="campaign-options"
              onChange={(e) => setF({ ...f, campaign: e.target.value })} />
            <datalist id="axis-options">
              {axisList.map((v) => <option key={v} value={v} />)}
            </datalist>
            <datalist id="campaign-options">
              {campList.map((v) => <option key={v} value={v} />)}
            </datalist>
          </div>
          <div className="af-row date-opt">
            <label className="date-check">
              <input type="checkbox" checked={f.event_date != null}
                onChange={(e) => setF({ ...f, event_date: e.target.checked ? jalaliToISO(1404, 1, 1) : null })} />
              تاریخ رویداد دارد
            </label>
            {f.event_date != null && (
              <JalaliInput value={f.event_date} onChange={(d) => setF({ ...f, event_date: d })} />
            )}
          </div>
          <KeywordInput value={f.keywords} onChange={(keywords) => setF({ ...f, keywords })} />
          <textarea placeholder="شرح اثر" value={f.descr}
            onChange={(e) => setF({ ...f, descr: e.target.value })} />

          <label className="date-check">
            <input type="checkbox" checked={!!f.featured}
              onChange={(e) => setF({ ...f, featured: e.target.checked ? 1 : 0 })} />
            <Star size={13} /> علامت‌گذاری به‌عنوان اثر شاخص
          </label>

          {/* multi-file gallery upload */}
          <div className="media-upload">
            <div className="media-upload-row">
              <button className="btn light sm" onClick={() => fileRef.current?.click()}>
                <Upload size={14} /> افزودن فایل‌ها (چند فایل مجاز است)
              </button>
              <input ref={fileRef} type="file" hidden multiple onChange={pick}
                accept="image/*,video/*,audio/*" />
              <div className="link-add">
                <input placeholder="آدرس لینک (اسکرین‌شات/لینک خارجی)" value={linkUrl}
                  onChange={(e) => setLinkUrl(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && addLink()}
                  onBlur={addLink} />
                <button className="mini" onClick={addLink} title="افزودن لینک"><Link2 size={14} /></button>
              </div>
            </div>
            {uploadSum && (
              <div className="upload-progress">
                <div className="upload-progress-bar" style={{ width: uploadSum.pct + "%" }} />
                <span className="upload-progress-t">
                  {uploadSum.uploading ? `${uploadSum.name} — ${toFa(uploadSum.pct)}٪` : "در صف بارگذاری…"}
                  {uploadSum.n > 1 ? ` · ${toFa(uploadSum.n)} فایل در صف` : ""}
                </span>
              </div>
            )}
            {mediaList.length > 0 && (
              <div className="media-thumbs">
                {mediaList.map((m, i) => (
                  <div key={i} className="mt-item">
                    {m.kind === "image"
                      ? <img src={m.url} alt="" />
                      : m.kind === "link"
                        ? <div className="mt-icon link"><Link2 size={16} /></div>
                        : <div className="mt-icon">{m.kind === "video" ? "🎬" : "🎵"}</div>}
                    <button className="mt-del" onClick={() => removeMedia(i)} title="حذف"><X size={12} /></button>
                  </div>
                ))}
              </div>
            )}
            {mediaList.length > 0 && <span className="muted-sm">{toFa(mediaList.length)} فایل انتخاب شد</span>}
          </div>

          <div className="af-row">
            <button className="btn ghost sm" onClick={() => { cancelTarget(uploadKey); clearWorkDraft(DRAFT_KEY); onClose?.(); }}>انصراف</button>
            <button className="btn gold sm" disabled={!f.title || uploading} onClick={submit}
              title={uploading ? "صبر کنید تا بارگذاری فایل‌ها تمام شود" : undefined}>
              {uploading ? "در انتظار بارگذاری…" : "ثبت اثر"}
            </button>
          </div>
        </>
      )}

      {tab === "excel" && (
        <div className="excel-import">
          <p className="muted-sm">
            فایل اکسل باید ستون‌های زیر را داشته باشد:<br />
            <b>عنوان</b> (اجباری) · نوع · محور · کمپین · کلیدواژه (با ویرگول) · شرح · تاریخ رویداد · <b>نام فایل</b><br />
            «نوع» می‌تواند کلید لاتین یا عنوان فارسی باشد (مثل video یا ویدئو). تاریخ به‌صورت میلادی YYYY-MM-DD و اختیاری است.<br />
            «نام فایل» نام فایل همین اثر است (مثل teaser-1.mp4) و جایی نمایش داده نمی‌شود؛ بعد از ایمپورت، فایل‌ها را در «تطبیق فایل‌ها» می‌اندازید و هرکدام با همین نام به اثرش وصل می‌شود. اگر اثری چند فایل دارد، نام‌ها را با | جدا کنید. اگر این آثار قبلاً بدون فایل ایمپورت شده‌اند، دوباره ساخته نمی‌شوند؛ با عنوان به همان‌ها وصل می‌شوند.
          </p>
          <div className="af-row">
            <button className="btn light sm" onClick={downloadTemplate}>
              دانلود قالب نمونه
            </button>
            <button className="btn gold sm" onClick={() => excelRef.current?.click()} disabled={importing}>
              <Upload size={14} /> {importing ? "در حال وارد کردن…" : "انتخاب فایل اکسل"}
            </button>
          </div>
          <input ref={excelRef} type="file" hidden accept=".xlsx,.xls,.csv" onChange={handleExcel} />
          {importLog && <p className="import-log">{importLog}</p>}
        </div>
      )}
    </div>
  );
}

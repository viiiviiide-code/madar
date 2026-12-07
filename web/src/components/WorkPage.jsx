import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Clapperboard, ChevronRight, ChevronLeft, ChevronDown, Maximize2, Eye, EyeOff, Plus, X, Save, Check, Trash2, Star, Link2, Music, Camera, Heart, MessageCircle, Edit3, FolderInput, Share2, Download, Lock } from "lucide-react";
import { api } from "../api";
import { formatJalali, toFa, jalaliToISO } from "../jalali";
import JalaliInput from "./JalaliInput.jsx";
import TimeInput from "./TimeInput.jsx";
import KeywordInput from "./KeywordInput.jsx";
import CopyWorkModal from "./CopyWorkModal.jsx";
import { Media, gradFor, VideoThumb, mediaKind, linkHost } from "./ProjectPage.jsx";
import { confirmDialog, alertDialog } from "./Dialog.jsx";
import { PageSkeleton } from "./States.jsx";
import { VodRow, orderWorks } from "./Vod.jsx";
import { thumbOf } from "../thumbs";
import WorkInsights from "./Insights.jsx";
import VideoAmbient from "./VideoAmbient.jsx";
import SmartVideo from "./SmartVideo.jsx";
import { enqueue, registerTarget, useUploads, summarize, appendToWorkEditDraft } from "../uploads";

/* حافظهٔ کوتاه‌مدت برای جابه‌جایی سریع بین آثار یک فعالیت (فقط حالت نمایش):
   فهرست آثار فعالیت (برای «اثر بعدی/قبلی») و جزئیات آثارِ همسایه که از قبل گرفته شده‌اند */
const CACHE_MS = 60 * 1000;
const sibCache = new Map();    // projectId → { t, list }
const workCache = new Map();   // workId → { t, w }
const fresh = (e) => e && Date.now() - e.t < CACHE_MS;
const firstMediaOf = (w) => {
  const m = (w.media && w.media[0]) || (w.url ? { url: w.url, kind: w.type } : null);
  return m ? { url: m.url, kind: mediaKind(m.url, m.kind) } : null;
};

/* کارت کوچک پیش‌نمایش اثر بعدی/قبلی، روی دستگیرهٔ کنار قاب */
function WorkPeek({ w, label, n, total }) {
  const m = firstMediaOf(w);
  const th = m && m.kind !== "link" && m.kind !== "audio" ? (thumbOf(m.url, 480) || (m.kind === "image" ? m.url : null)) : null;
  return (
    <span className="gal-peek" aria-hidden="true">
      <span className="gal-peek-thumb" style={{ background: gradFor(w.id) }}>
        {th && <img src={th} alt="" loading="lazy" decoding="async" onError={(e) => { e.currentTarget.style.display = "none"; }} />}
      </span>
      <span className="gal-peek-t">
        <small>{label}{total > 1 ? ` — ${toFa(n)} از ${toFa(total)}` : ""}</small>
        <b>{w.title}</b>
      </span>
    </span>
  );
}

/* compact number display */
function fmtNum(n) {
  const v = Number(n) || 0;
  return toFa(v.toLocaleString("en-US"));
}

export default function WorkPage({ workId, projectId, admin, canEditEngagement = false, isOwner = false, platforms, reloadMeta, types: typesProp = [], goBack, openWork, openSibling, openProjectWithQuery }) {
  // fetch our own copy of the work-types list — self-contained, so this never
  // depends on whether/when the parent happened to pass a populated `types` prop
  const [ownTypes, setOwnTypes] = useState(typesProp);
  useEffect(() => {
    api.types().then((t) => { if (Array.isArray(t) && t.length) setOwnTypes(t); }).catch(() => {});
  }, []);
  useEffect(() => {
    if (Array.isArray(typesProp) && typesProp.length) setOwnTypes(typesProp);
  }, [typesProp]);
  const types = ownTypes;
  // کلید نوع (video) → برچسب فارسی (ویدئو)؛ اگر برچسبی نبود همان کلید
  const typeNames = (k) =>
    String(k || "").split(",").filter(Boolean).map((x) => types.find((t) => t.key === x)?.label || x).join("، ") || "—";
  const [work,        setWork]        = useState(null);
  const [similar,     setSimilar]     = useState([]);
  const [ratios,      setRatios]      = useState({});     // نسبت واقعی هر فایل: { [url]: عرض/ارتفاع }
  const noteRatio = (u, v) => setRatios((r) => (r[u] && Math.abs(r[u] - v) < 0.002 ? r : { ...r, [u]: v }));
  const [draft,       setDraft]       = useState(null);
  const [newPlatform, setNewPlatform] = useState("");
  const [renamingId, setRenamingId] = useState(null);
  const [copyTarget, setCopyTarget] = useState(false);
  const [renameVal, setRenameVal] = useState("");
  const [newPlatformLogo, setNewPlatformLogo] = useState(null);
  const [newPlatformType, setNewPlatformType] = useState("social");
  const [tvFormOpenId, setTvFormOpenId] = useState(null);
  const [tvFormDate, setTvFormDate] = useState("");
  const [tvFormTime, setTvFormTime] = useState("");
  const platformLogoRef = useRef(null);
  const [saved,       setSaved]       = useState(false); // visual feedback
  const [shareOpen,   setShareOpen]   = useState(false);
  const [shareBusy,   setShareBusy]   = useState(false);
  const [shareMsg,    setShareMsg]    = useState("");
  const [notFound,    setNotFound]    = useState(false);
  const [axisList,    setAxisList]    = useState([]);
  const [campList,    setCampList]    = useState([]);
  const [activeIdx,   setActiveIdx]   = useState(0);
  const [linkUrl,     setLinkUrl]     = useState("");
  const [playing,     setPlaying]     = useState(false);  // ویدئوی قاب در حال پخش است (عنوانِ روی قاب محو می‌شود)
  const [introTitle,  setIntroTitle]  = useState(true);   // چند ثانیهٔ اول عنوان حتی حین پخش دیده شود
  const [leftSlot,    setLeftSlot]    = useState(null);   // جای «بازگشت به آثار» در هدر (حالت نمایش)
  const infoRef = useRef(null);
  useEffect(() => { setLeftSlot(document.getElementById("topbar-left-slot")); }, []);
  const stageRef = useRef(null);
  const stripRef = useRef(null);
  const swipeX = useRef(null);
  const mediaFileRef = useRef(null);
  // the edit draft as soon as load() has it, so a finished background upload
  // knows whether to append into state (page ready) or into the stored draft
  const draftReady = useRef(null);
  const uploadKey = `workedit:${workId}`;
  const uploadSum = summarize(useUploads(uploadKey));

  useEffect(() => {
    if (!admin) return;
    api.fieldValues("axis").then((v) => setAxisList(Array.isArray(v) ? v : [])).catch(() => {});
    api.fieldValues("campaign").then((v) => setCampList(Array.isArray(v) ? v : [])).catch(() => {});
  }, [admin]);

  // ensure arrays always exist so the UI never crashes on partial data
  const normalize = (w) => ({
    ...w,
    keywords: Array.isArray(w?.keywords) ? w.keywords : [],
    platformViews: Array.isArray(w?.platformViews) ? w.platformViews : [],
    totalViews: Number(w?.totalViews) || 0,
    tv: Array.isArray(w?.tv) ? w.tv : [],
  });

  const editDraftKey = (id) => `madar_draft_workedit_${id}`;

  const load = async () => {
    try {
      // حالت نمایش: اگر این اثر همین الان (به‌عنوان همسایه) گرفته شده، بدون انتظار نمایش داده شود
      const pre = !admin && workCache.get(String(workId));
      const w = fresh(pre) ? pre.w : await api.work(workId);
      if (!w || w.error || !w.id) { setNotFound(true); return; }
      const nw = normalize(w);
      setWork(nw);
      let initialDraft = JSON.parse(JSON.stringify(nw));
      try {
        const saved = JSON.parse(localStorage.getItem(editDraftKey(workId)) || "null");
        if (saved) initialDraft = saved;
      } catch {}
      draftReady.current = initialDraft;
      setDraft(initialDraft);
      const sim = await api.similar(workId);
      setSimilar(Array.isArray(sim) ? sim.map(normalize) : []);
    } catch (e) {
      setNotFound(true);
    }
  };
  useEffect(() => { load(); setActiveIdx(0); }, [workId]);

  // uploads finishing while this page is open land straight in the draft;
  // otherwise the queue appends them to the stored draft (see uploads.js)
  useLayoutEffect(() => registerTarget(uploadKey, (item) => {
    if (!draftReady.current) return false;
    setDraft((d) => {
      const base = d || draftReady.current;
      return { ...base, media: [...(base.media || []), item] };
    });
  }), [uploadKey]);

  // persist edits to localStorage so navigating away or a refresh mid-edit doesn't lose them
  useEffect(() => {
    if (!admin || !draft) return;
    try { localStorage.setItem(editDraftKey(workId), JSON.stringify(draft)); } catch {}
  }, [draft, admin, workId]);

  // فایل‌های دیداریِ آلبوم (تصویر/ویدئو). موسیقی و لینک جدا نمایش داده می‌شوند، نه داخل قاب.
  const visual = (work?.media || [])
    .map((m) => ({ url: m.url, kind: mediaKind(m.url, m.kind) }))
    .filter((m) => m.kind !== "link" && m.kind !== "audio");
  const galLen = visual.length;
  const visIdx = galLen ? Math.min(activeIdx, galLen - 1) : 0;
  const visKey = visual.map((m) => `${m.kind}:${m.url}`).join("\n");

  // با عوض‌شدن فایل/اثر: عنوانِ روی قاب دوباره چند ثانیه کامل دیده شود
  useEffect(() => {
    setPlaying(false);
    setIntroTitle(true);
    const t = setTimeout(() => setIntroTitle(false), 4000);
    return () => clearTimeout(t);
  }, [visIdx, workId]);

  // آثار همین فعالیت به همان ترتیبِ صفحهٔ فعالیت — برای «اثر بعدی/قبلی» (حالت نمایش)
  const [siblings, setSiblings] = useState(() => (!admin && sibCache.get(String(projectId))?.list) || []);
  useEffect(() => {
    if (admin) return;
    const c = sibCache.get(String(projectId));
    if (fresh(c)) { setSiblings(c.list); return; }
    let dead = false;
    api.works({ projectId }).then((w) => {
      if (dead || !Array.isArray(w)) return;
      const list = orderWorks(w);
      sibCache.set(String(projectId), { t: Date.now(), list });
      setSiblings(list);
    }).catch(() => {});
    return () => { dead = true; };
  }, [projectId, admin]);
  // «اثر بعدی/قبلی» فقط بین آثارِ هم‌دسته است: وقتی در یک ویدئو هستیم فقط ویدئوها، در پوستر فقط پوسترها (و همین‌طور بقیه)
  const typesOf = (w) => String((w && w.type) || "").split(",").map((x) => x.trim()).filter(Boolean);
  const myTypes = typesOf(work);
  const siblingsAll = siblings;
  const sibList = myTypes.length
    ? siblingsAll.filter((w) => String(w.id) === String(workId) || typesOf(w).some((t) => myTypes.includes(t)))
    : siblingsAll;
  const sibIdx = sibList.findIndex((w) => String(w.id) === String(workId));
  const prevWork = sibIdx > 0 ? sibList[sibIdx - 1] : null;
  const nextWork = sibIdx >= 0 && sibIdx < sibList.length - 1 ? sibList[sibIdx + 1] : null;
  // اثرهای همسایه از قبل گرفته شوند تا رفتن به بعدی/قبلی فوری باشد
  useEffect(() => {
    if (admin) return;
    [nextWork, prevWork].forEach((s) => {
      if (!s || fresh(workCache.get(String(s.id)))) return;
      api.work(s.id).then((r) => { if (r && r.id) workCache.set(String(s.id), { t: Date.now(), w: r }); }).catch(() => {});
      const m = firstMediaOf(s);
      if (m && m.kind === "image") { const im = new Image(); im.src = m.url; }
    });
  }, [admin, nextWork?.id, prevWork?.id]);

  // حالت نمایش: فلش‌های صفحه‌کلید فایل‌های آلبوم را ورق می‌زنند و در دو سرِ آلبوم (یا برای اثر تک‌فایلی)
  // به اثر قبلی/بعدی می‌روند. RTL: چپ = بعدی، راست = قبلی.
  const stepRef = useRef(null);
  useEffect(() => {
    if (admin) return;
    const onKey = (e) => {
      const t = e.target && e.target.tagName;
      if (t === "INPUT" || t === "TEXTAREA" || t === "SELECT" || t === "AUDIO" || t === "VIDEO") return;
      if (e.key === "ArrowLeft") { e.preventDefault(); stepRef.current?.(1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); stepRef.current?.(-1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [admin]);

  // keyboard arrows navigate the gallery (declared before any conditional return
  // so hook order stays stable). RTL-friendly: Left = next, Right = previous.
  // (فقط حالت مدیریت؛ حالت نمایش با stepRef بالا)
  useEffect(() => {
    if (galLen < 2 || !admin) return;
    const onKey = (e) => {
      const t = e.target && e.target.tagName;
      if (t === "INPUT" || t === "TEXTAREA" || t === "SELECT" || t === "AUDIO" || t === "VIDEO") return;
      if (e.key === "ArrowLeft") { e.preventDefault(); setActiveIdx((i) => (i + 1) % galLen); }
      else if (e.key === "ArrowRight") { e.preventDefault(); setActiveIdx((i) => (i - 1 + galLen) % galLen); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [galLen]);

  // نسبت همهٔ فایل‌های آلبوم را از روی بندانگشتی سبک یاد می‌گیریم تا قاب بپرد نکند.
  useEffect(() => {
    if (!visKey) return;
    let dead = false;
    visKey.split("\n").forEach((row) => {
      const i = row.indexOf(":");
      const kind = row.slice(0, i), u = row.slice(i + 1);
      const probe = (src, fallback) => {
        const im = new Image();
        im.onload = () => { if (!dead && im.naturalWidth && im.naturalHeight) noteRatio(u, im.naturalWidth / im.naturalHeight); };
        im.onerror = () => { if (fallback && !dead) probe(fallback); };
        im.src = src;
      };
      const th = thumbOf(u, 480);
      if (th) probe(th, kind === "video" ? null : u);
      else if (kind !== "video") probe(u);
    });
    return () => { dead = true; };
  }, [visKey]);

  // همسایه‌های فایل فعلی را از قبل بارگیری می‌کنیم تا ورق‌زدن بدون چشمک باشد.
  useEffect(() => {
    if (galLen < 2) return;
    [1, -1].forEach((d) => {
      const m = visual[(visIdx + d + galLen) % galLen];
      if (m && m.kind !== "video") { const im = new Image(); im.src = m.url; }
    });
  }, [visKey, visIdx]);

  // نوار بندانگشتی: فایل فعال وسط نوار بیاید (فقط خودِ نوار اسکرول شود، نه صفحه)
  useEffect(() => {
    const strip = stripRef.current;
    const b = strip && strip.children[visIdx];
    if (!b) return;
    const sr = strip.getBoundingClientRect(), br = b.getBoundingClientRect();
    strip.scrollBy({ left: br.left + br.width / 2 - (sr.left + sr.width / 2), behavior: "smooth" });
  }, [visIdx, visKey]);

  if (notFound) return (
    <div className="page">
      <button className="back" onClick={goBack}><ChevronRight size={16} /> بازگشت</button>
      <div className="no-res">این اثر پیدا نشد یا حذف شده است.</div>
    </div>
  );
  if (!work || !draft) return <PageSkeleton cards={3} />;

  // same logic as ProjectPage: a locked template can only be structurally edited
  // or deleted by the archive owner. copying it out (below) stays available to
  // everyone regardless — that's the one action the lock is designed to allow.
  const locked = !!work.templateLocked;
  const canManage = admin && (!locked || isOwner);
  // engagement (platform views / TV schedule) follows the same lock rule as
  // everything else: the "editor" role or a plain admin can fill it in, but not
  // on a locked template unless they're the owner — copy it out and enter it
  // there instead, and it'll sync back automatically (see propagateEngagementToSource).
  const canTouchEngagement = (admin || canEditEngagement) && (!locked || isOwner);
  // stats hidden by the activity/template win over the work's own switch; the work's
  // switch follows the unsaved draft so the badge updates as soon as it's toggled
  const inheritedHide = work && (work.statsHiddenBy === "template" || work.statsHiddenBy === "project") ? work.statsHiddenBy : null;
  const statsHiddenNow = inheritedHide || ((draft ? draft.hide_stats : work?.hide_stats) ? "work" : null);
  const seesHiddenStats = admin || canEditEngagement;

  const goFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen();
    else el.requestFullscreen?.();
  };

  /* gallery (multi-file) — kind resolved by file extension for reliable playback.
     Links are shown separately (a standalone button), never mixed into the image/video album. */
  const rawGallery = (work.media && work.media.length)
    ? work.media
    : (work.url ? [{ url: work.url, kind: work.type }] : []);
  const fullGallery = rawGallery.map((m) => ({ ...m, kind: mediaKind(m.url, m.kind) }));
  const links = fullGallery.filter((m) => m.kind === "link");
  const gallery = fullGallery.filter((m) => m.kind !== "link" && m.kind !== "audio");
  const audios = fullGallery.filter((m) => m.kind === "audio");
  const isAlbum = gallery.length > 1;
  const curIdx = gallery.length ? Math.min(activeIdx, gallery.length - 1) : 0;
  const item = gallery[curIdx] || null;
  const isImg = item && item.kind !== "video" && item.kind !== "audio";
  // حالت نمایش: عنوان اثر مثل تیزر هدر، روی خودِ قاب می‌نشیند
  const titleOnStage = !admin && !!item;
  // قاب خودش را با نسبت واقعی رسانه تنظیم می‌کند (بدون نوار اضافی): افقی / مربع / عمودی
  // آلبوم: قابِ ثابت برای همهٔ فایل‌ها (نسبت فایل اول) تا با ورق‌زدن اندازه عوض نشود؛ تکی: نسبت خودِ فایل
  const rawAr = item ? (isAlbum ? ratios[gallery[0].url] : ratios[item.url]) : null;
  const arNow = rawAr ? (isAlbum ? Math.min(1.78, Math.max(0.8, rawAr)) : rawAr) : null;
  const orient = arNow == null ? "pending" : arNow < 0.92 ? "portrait" : arNow < 1.15 ? "square" : "landscape";
  const ambient = item ? (thumbOf(item.url, 480) || (isImg ? item.url : null)) : null;   // درخشش محو پشت قاب
  const audioOnly = !item && audios.length > 0;
  const onlyOnePlays = (e) => {
    document.querySelectorAll(".audio-card audio").forEach((a) => { if (a !== e.currentTarget) a.pause(); });
  };
  const onSwipeEnd = (e) => {
    const x0 = swipeX.current; swipeX.current = null;
    if (x0 == null || (e.target && e.target.tagName === "VIDEO")) return;
    const dx = e.changedTouches[0].clientX - x0;
    if (Math.abs(dx) > 50) {                           // RTL: کشیدن به چپ = بعدی
      if (!admin) step(dx < 0 ? 1 : -1);
      else if (isAlbum) goRel(dx < 0 ? 1 : -1);
    }
  };
  // حالت نمایش: یک قدم جلو/عقب — اول داخل آلبوم، در دو سرِ آن به اثر بعدی/قبلی همین فعالیت
  const step = (d) => {
    if (isAlbum) {
      const ni = curIdx + d;
      if (ni >= 0 && ni < gallery.length) { setActiveIdx(ni); return; }
    }
    const w = d > 0 ? nextWork : prevWork;
    if (w && openSibling) openSibling(w.id);
  };
  stepRef.current = step;
  const prevInAlbum = isAlbum && curIdx > 0;
  const nextInAlbum = isAlbum && curIdx < gallery.length - 1;
  const canPrev = prevInAlbum || !!prevWork;
  const canNext = nextInAlbum || !!nextWork;
  const showNav = !admin && (isAlbum || !!prevWork || !!nextWork);
  const goRel = (delta) => {
    if (gallery.length < 2) return;
    setActiveIdx((i) => {
      const cur = Math.min(i, gallery.length - 1);
      return (cur + delta + gallery.length) % gallery.length;
    });
  };

  /* platform views */
  const pvMap = {};
  draft.platformViews.forEach((pv) => (pvMap[pv.platform_id] = pv));
  const draftTotal = Object.values(pvMap).reduce((a, pv) => a + (Number(pv.views) || 0), 0);
  const draftTotalLikes = Object.values(pvMap).reduce((a, pv) => a + (Number(pv.likes) || 0), 0);
  const draftTotalComments = Object.values(pvMap).reduce((a, pv) => a + (Number(pv.comments) || 0), 0);

  const togglePlatform = (pid, checked) => {
    let list = draft.platformViews.filter((pv) => pv.platform_id !== pid);
    if (checked) list = [...list, { platform_id: pid, label: platforms.find(p=>p.id===pid)?.label, views: 0, likes: 0, comments: 0 }];
    setDraft({ ...draft, platformViews: list });
  };
  const setPVField = (pid, field, value) =>
    setDraft({
      ...draft,
      platformViews: draft.platformViews.map((pv) =>
        pv.platform_id === pid ? { ...pv, [field]: Number(value) || 0 } : pv),
    });

  /* TV broadcast schedule: flat rows of {platform_id, date, time}, grouped by date for display */
  const tvRows = (pid) => (draft.tv || []).filter((t) => t.platform_id === pid);
  const tvGrouped = (pid) => {
    const byDate = {};
    tvRows(pid).forEach((r) => { (byDate[r.date] ||= []).push(r.time); });
    return Object.entries(byDate).sort(([a], [b]) => a.localeCompare(b));
  };
  const addTvEntry = (pid) => {
    if (!tvFormDate || !tvFormTime) return;
    const already = (draft.tv || []).some((t) => t.platform_id === pid && t.date === tvFormDate && t.time === tvFormTime);
    if (!already) setDraft({ ...draft, tv: [...(draft.tv || []), { platform_id: pid, date: tvFormDate, time: tvFormTime }] });
    setTvFormTime("");
  };
  const removeTvEntry = (pid, date, time) =>
    setDraft({ ...draft, tv: (draft.tv || []).filter((t) => !(t.platform_id === pid && t.date === date && t.time === time)) });
  const removeTvDate = (pid, date) =>
    setDraft({ ...draft, tv: (draft.tv || []).filter((t) => !(t.platform_id === pid && t.date === date)) });

  const save = async () => {
    try {
      // full admin edit touches everything; the restricted "editor" role can only
      // ever reach this button when canEditEngagement is true without admin, in
      // which case only the social/TV numbers are sent — nothing else changes.
      const res = admin
        ? await api.updateWork(work.id, {
            title:      draft.title,
            descr:      draft.descr,
            axis:       draft.axis,
            campaign:   draft.campaign,
            event_date: draft.event_date,
            type:       draft.type,
            keywords:   draft.keywords,
            featured:   draft.featured ? 1 : 0,
            hide_stats: draft.hide_stats ? 1 : 0,
            platformViews: draft.platformViews,
            tv:         draft.tv || [],
            media:      draft.media || [],
          })
        : await api.updateWorkEngagement(work.id, {
            platformViews: draft.platformViews,
            tv:         draft.tv || [],
          });
      const nw = normalize(res);
      setWork(nw);
      setDraft(JSON.parse(JSON.stringify(nw)));
      try { localStorage.removeItem(editDraftKey(work.id)); } catch {}
      const sim = await api.similar(work.id);
      setSimilar(Array.isArray(sim) ? sim.map(normalize) : []);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      await alertDialog("اتصال به سرور را بررسی کن و دوباره تلاش کن.", { title: "ذخیره ناموفق بود" });
    }
  };

  /* ---- sharing: (1) the raw video link, (2) download the file to share manually,
     (3) a no-login public page showing just this one work ---- */
  const flashShare = (msg) => { setShareMsg(msg); setTimeout(() => setShareMsg(""), 2500); };

  const primaryVideoUrl = () => {
    const list = (work.media && work.media.length ? work.media : (work.url ? [{ url: work.url, kind: work.type }] : []))
      .map((m) => ({ ...m, kind: mediaKind(m.url, m.kind) }))
      .filter((m) => m.kind === "video");
    return list[0]?.url || null;
  };

  const shareVideoLink = async () => {
    const url = primaryVideoUrl();
    if (!url) { flashShare("این اثر فایل ویدئویی ندارد."); return; }
    const fullUrl = url.startsWith("http") ? url : window.location.origin + url;
    try {
      if (navigator.share) await navigator.share({ title: work.title, url: fullUrl });
      else { await navigator.clipboard.writeText(fullUrl); flashShare("لینک ویدئو کپی شد ✓"); }
    } catch (e) { /* کاربر از پنجرهٔ اشتراک‌گذاری انصراف داده — نیازی به خطا نیست */ }
  };

  const downloadVideo = async () => {
    const url = primaryVideoUrl();
    if (!url) { flashShare("این اثر فایل ویدئویی ندارد."); return; }
    flashShare("در حال آماده‌سازی دانلود…");
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const ext = url.match(/\.\w+$/)?.[0] || ".mp4";
      const a = document.createElement("a");
      a.href = objUrl; a.download = (work.title || "video") + ext;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
      flashShare("دانلود شروع شد ✓");
    } catch (e) { flashShare("دانلود ناموفق بود."); }
  };

  // مدیریت: ویدئوی همین اثر تیزر هدر فعالیت شود (فایل فعلی آلبوم اگر ویدئوست، وگرنه اولین ویدئو)
  const teaserUrl = () => {
    if (item && item.kind === "video") return item.url;
    return primaryVideoUrl();
  };
  const makeTeaser = async () => {
    const url = teaserUrl();
    if (!url) return;
    try {
      await api.updateProject(projectId, { teaser_url: url });
      flashShare("تیزر فعالیت شد ✓");
    } catch (e) {
      flashShare("ذخیره نشد؛ دوباره امتحان کنید.");
    }
  };

  const sharePageLink = async () => {
    setShareBusy(true);
    try {
      const { token } = await api.getShareLink(work.id);
      const fullUrl = `${window.location.origin}${window.location.pathname}?v=public&token=${token}`;
      if (navigator.share) await navigator.share({ title: work.title, url: fullUrl });
      else { await navigator.clipboard.writeText(fullUrl); flashShare("لینک صفحهٔ اثر کپی شد ✓"); }
    } catch (e) {
      flashShare("ساخت لینک ناموفق بود.");
    } finally {
      setShareBusy(false);
    }
  };

  const addPlatform = async () => {
    if (!newPlatform.trim()) return;
    let logo_url = null;
    if (newPlatformLogo) {
      try { const r = await api.uploadWithProgress(newPlatformLogo); logo_url = r.url; } catch (e) {}
    }
    await api.addPlatform(newPlatform.trim(), logo_url, newPlatformType);
    await reloadMeta();
    setNewPlatform("");
    setNewPlatformLogo(null);
    if (platformLogoRef.current) platformLogoRef.current.value = "";
  };
  const uploadPlatformLogo = async (pid, file) => {
    if (!file) return;
    try {
      const r = await api.uploadWithProgress(file);
      await api.updatePlatform(pid, { logo_url: r.url });
      await reloadMeta();
    } catch (e) {}
  };
  const commitRename = async (pid) => {
    const v = renameVal.trim();
    setRenamingId(null);
    if (!v) return;
    const cur = platforms.find((p) => p.id === pid);
    if (cur && v === cur.label) return;
    await api.updatePlatform(pid, { label: v });
    await reloadMeta();
  };

  const kindOf = (file) => {
    const t = file.type || "";
    if (t.startsWith("video")) return "video";
    if (t.startsWith("audio")) return "audio";
    if (t.startsWith("image")) return "image";
    return mediaKind(file.name, "image");
  };
  // files go to the global upload queue, so leaving this page doesn't stop them
  const onAddFiles = (e) => {
    const files = Array.from(e.target.files || []);
    if (mediaFileRef.current) mediaFileRef.current.value = "";
    if (!files.length) return;
    const wid = workId;
    enqueue(files, {
      key: uploadKey,
      label: `اثر «${work?.title || ""}»`,
      view: { name: "work", id: projectId, workId: wid },
      makeItem: (file, url) => ({ url, kind: kindOf(file) }),
      mountedNote: "به فهرست فایل‌های اثر اضافه شد؛ «ذخیرهٔ تغییرات» را بزنید.",
      fallback: async (item) => {
        await appendToWorkEditDraft(wid, item);
        return "به پیش‌نویس اثر اضافه شد؛ صفحهٔ اثر را باز کنید و «ذخیرهٔ تغییرات» را بزنید.";
      },
    });
  };
  const addDraftLink = () => {
    const u = linkUrl.trim();
    if (!u) return;
    setDraft((d) => ({ ...d, media: [...(d.media || []), { url: u, kind: "link" }] }));
    setLinkUrl("");
  };
  const removeDraftMedia = (i) =>
    setDraft((d) => ({ ...d, media: (d.media || []).filter((_, j) => j !== i) }));

  return (
    <div className={`page ${!admin ? "work-vod" : ""}`}>
      {/* حالت نمایش: «بازگشت» در هدر بالا (سمت چپ) تا قاب دقیقاً وسط صفحه بنشیند */}
      {admin ? (
        <button className="back" onClick={goBack}>
          <ChevronRight size={16} /> بازگشت به آثار
        </button>
      ) : leftSlot && createPortal(
        <button className="hdr-back" onClick={goBack} title="بازگشت به آثار">
          <ChevronRight size={16} /> <span>بازگشت به آثار</span>
        </button>,
        leftSlot
      )}

      <div className={`work-view ${orient} ${audioOnly ? "audio-only" : ""}`} style={{ "--ar": arNow || 1.7778 }}>
        {/* media stage (gallery-aware) */}
        <div className="work-media-col">
          {/* حالت نمایش: قاب در یک ناحیهٔ هم‌قدِ صفحه (زیر هدر)، دقیقاً وسط؛ با اسکرول توضیحات می‌آید */}
          {!audioOnly && (
          <div className="stage-hero">
          <div className={`stage-box ${showNav ? "has-nav" : ""}`}>
          {ambient && <div className="work-ambient" aria-hidden="true" style={{ backgroundImage: `url("${ambient}")` }} />}
          {/* حالت نمایش + ویدئو: رنگ و حرکتِ دور قاب از خودِ فریم‌های در حال پخش */}
          {!admin && item?.kind === "video" && <VideoAmbient stageRef={stageRef} src={item.url} />}
          <div className={`work-stage ${isImg ? "is-image" : ""} ${isAlbum ? "is-album" : ""} ${item?.kind === "video" ? "has-video" : ""} ${playing ? "playing" : ""} ${introTitle ? "intro" : ""}`} ref={stageRef}
            onTouchStart={(e) => { swipeX.current = (isAlbum || showNav) ? e.touches[0].clientX : null; }} onTouchEnd={onSwipeEnd}>
            {isAlbum && ambient && <div className="stage-backdrop" aria-hidden="true" style={{ backgroundImage: `url("${ambient}")` }} />}
            {!item && links.length > 0 && (
              <a className="media media-ph media-link" href={links[0].url} target="_blank" rel="noreferrer"
                style={{ background: gradFor(work.id) }}>
                <Link2 size={40} strokeWidth={1.4} />
                <span className="media-link-t">{linkHost(links[0].url)}</span>
              </a>
            )}
            {!item && links.length === 0 && <Media work={work} big />}
            {item && item.kind === "video" && (
              <div className="media-wrap media-wrap-big">
                <SmartVideo key={item.url} className="media media-contain" src={item.url} controls autoPlay playsInline
                  qualityMenu menuClassName="stage-quality"
                  onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
                  onLoadedMetadata={(e) => { const v = e.currentTarget; if (v.videoWidth && v.videoHeight) noteRatio(item.url, v.videoWidth / v.videoHeight); }} />
              </div>
            )}
            {item && isImg && (
              <div className="media-wrap media-wrap-big">
                <img key={item.url} className={`media media-contain ${isAlbum ? "gal-fade" : ""}`} src={item.url} alt={work.title}
                  onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth && i.naturalHeight) noteRatio(item.url, i.naturalWidth / i.naturalHeight); }} />
              </div>
            )}

            {titleOnStage && (
              <div className="stage-title">
                <h1>{work.title}</h1>
              </div>
            )}

            {/* nav arrows (when more than one file) */}
            {/* حالت نمایش (آلبوم): داخل قاب فقط در تمام‌صفحه؛ در حالت عادی راهنماها بیرون قاب‌اند (پایین‌تر) */}
            {gallery.length > 1 && !admin && (
              <>
                <button className="gal-zone gal-zone-prev" onClick={(e) => { e.stopPropagation(); goRel(-1); }}
                  aria-label="فایل قبلی" title="قبلی">
                  <span className="gal-handle"><ChevronRight size={26} strokeWidth={2.2} /></span>
                </button>
                <button className="gal-zone gal-zone-next" onClick={(e) => { e.stopPropagation(); goRel(1); }}
                  aria-label="فایل بعدی" title="بعدی">
                  <span className="gal-handle"><ChevronLeft size={26} strokeWidth={2.2} /></span>
                </button>
              </>
            )}
            {gallery.length > 1 && admin && (
              <>
                <button className="gal-nav gal-prev" onClick={(e) => { e.stopPropagation(); goRel(-1); }} title="قبلی">
                  <ChevronRight size={22} />
                </button>
                <button className="gal-nav gal-next" onClick={(e) => { e.stopPropagation(); goRel(1); }} title="بعدی">
                  <ChevronLeft size={22} />
                </button>
                <span className="gal-counter" dir="ltr">{toFa(curIdx + 1)} / {toFa(gallery.length)}</span>
              </>
            )}

            {item && (
              <button className="ic-btn stage-fs" onClick={goFullscreen} title="تمام‌صفحه">
                <Maximize2 size={17} />
              </button>
            )}
          </div>
          {/* راهنماهای بیرون از قاب: دستگیره‌های کناری (فایل بعدی/قبلی آلبوم، و در دو سرِ آن اثر بعدی/قبلی
              همین فعالیت با کارت پیش‌نمایش) + نقطه‌ها و شمارنده زیر قاب */}
          {showNav && (
            <>
              {canPrev && (
                <button className={`gal-side gal-side-prev ${prevInAlbum ? "" : "is-work"}`} onClick={() => step(-1)}
                  aria-label={prevInAlbum ? "فایل قبلی" : `اثر قبلی: ${prevWork.title}`}>
                  <ChevronRight size={18} strokeWidth={2.2} />
                  {!prevInAlbum && <WorkPeek w={prevWork} label="اثر قبلی" n={sibIdx} total={sibList.length} />}
                </button>
              )}
              {canNext && (
                <button className={`gal-side gal-side-next ${nextInAlbum ? "" : "is-work"}`} onClick={() => step(1)}
                  aria-label={nextInAlbum ? "فایل بعدی" : `اثر بعدی: ${nextWork.title}`}>
                  <ChevronLeft size={18} strokeWidth={2.2} />
                  {!nextInAlbum && <WorkPeek w={nextWork} label="اثر بعدی" n={sibIdx + 2} total={sibList.length} />}
                </button>
              )}
              <div className={`gal-pager ${isAlbum ? "" : "works-only"}`}>
                <button className="gal-pager-arrow" onClick={() => step(-1)} disabled={!canPrev}
                  aria-label={prevInAlbum ? "فایل قبلی" : "اثر قبلی"}><ChevronRight size={18} /></button>
                {isAlbum && gallery.length <= 12 && (
                  <span className="gal-dots">
                    {gallery.map((m, i) => (
                      <button key={i} className={i === curIdx ? "on" : ""} onClick={() => setActiveIdx(i)}
                        aria-label={`فایل ${toFa(i + 1)}`} aria-current={i === curIdx ? "true" : undefined} />
                    ))}
                  </span>
                )}
                {isAlbum
                  ? <span className="gal-count" dir="ltr">{toFa(curIdx + 1)} / {toFa(gallery.length)}</span>
                  : sibIdx >= 0 && <span className="gal-count">اثر {toFa(sibIdx + 1)} از {toFa(sibList.length)}</span>}
                <button className="gal-pager-arrow" onClick={() => step(1)} disabled={!canNext}
                  aria-label={nextInAlbum ? "فایل بعدی" : "اثر بعدی"}><ChevronLeft size={18} /></button>
              </div>
            </>
          )}
          </div>
          {!admin && !isAlbum && (
            <button className="hero-scroll" aria-label="توضیحات اثر" title="توضیحات اثر"
              onClick={() => infoRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
              <ChevronDown size={20} />
            </button>
          )}
          </div>
          )}

          {/* thumbnails strip when more than one file */}
          {gallery.length > 1 && (
            <div className="gallery-strip" ref={stripRef}>
              {gallery.map((m, i) => (
                <button key={i} className={`gs-thumb ${i === curIdx ? "active" : ""}`}
                  onClick={() => setActiveIdx(i)} title={`فایل ${toFa(i + 1)}`}>
                  {m.kind === "video"
                    ? <VideoThumb url={m.url} className="gs-img" />
                    : <img className="gs-img" src={thumbOf(m.url, 480) || m.url} alt="" loading="lazy" decoding="async"
                        onError={(e) => { if (e.currentTarget.src.indexOf("/_thumbs/") > -1) e.currentTarget.src = m.url; }} />}
                  {m.kind === "video" && <span className="gs-play">▶</span>}
                </button>
              ))}
            </div>
          )}

          {/* موسیقی: پخش‌کنندهٔ جمع‌وجور خودش، نه داخل قاب بزرگ */}
          {audios.length > 0 && (
            <div className="audio-list">
              {audios.map((a, i) => (
                <div key={a.url} className="audio-card">
                  <div className="audio-cover" style={{ background: gradFor(work.id) }}><Music size={24} strokeWidth={1.6} /></div>
                  <div className="audio-body">
                    <div className="audio-t">{audios.length > 1 ? `موسیقی ${toFa(i + 1)}` : "موسیقی"}</div>
                    <audio src={a.url} controls preload="metadata" onPlay={onlyOnePlays} />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* standalone link buttons — shown separately from the media album, never mixed into it */}
          {gallery.length > 0 && links.length > 0 && (
            <div className="work-links-row">
              {links.map((l, i) => (
                <a key={i} className="work-link-btn" href={l.url} target="_blank" rel="noreferrer">
                  <Link2 size={14} /> {linkHost(l.url)}
                </a>
              ))}
            </div>
          )}

          {/* admin: manage gallery files */}
          {canManage && (
            <div className="gallery-admin">
              <div className="ga-head">
                <span className="info-k">فایل‌های اثر (گالری)</span>
                <button className="btn light sm" onClick={() => mediaFileRef.current?.click()}>
                  <Plus size={13} /> افزودن فایل
                </button>
                <input ref={mediaFileRef} type="file" hidden multiple
                  accept="image/*,video/*,audio/*" onChange={onAddFiles} />
                <div className="link-add">
                  <input placeholder="آدرس لینک (اسکرین‌شات/لینک خارجی)" value={linkUrl}
                    onChange={(e) => setLinkUrl(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && addDraftLink()}
                    onBlur={addDraftLink} />
                  <button className="mini" onClick={addDraftLink} title="افزودن لینک"><Link2 size={14} /></button>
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
              <div className="ga-list">
                {(draft.media || []).map((m, i) => (
                  <div key={i} className="ga-item">
                    {m.kind === "image"
                      ? <img src={m.url} alt="" />
                      : m.kind === "link"
                        ? <span className="ga-icon"><Link2 size={16} /></span>
                        : <span className="ga-icon">{m.kind === "video" ? "🎬" : "🎵"}</span>}
                    <button className="mt-del" onClick={() => removeDraftMedia(i)} title="حذف"><X size={12} /></button>
                  </div>
                ))}
                {(!draft.media || draft.media.length === 0) && (
                  <span className="muted-sm">فایلی نیست؛ با «افزودن فایل» چند عکس/ویدئو اضافه کن.</span>
                )}
              </div>
              <span className="muted-sm">پس از تغییر فایل‌ها، «ذخیرهٔ تغییرات» را بزن.</span>
            </div>
          )}
        </div>

        {/* info aside */}
        <aside className="work-info" ref={infoRef}>
          {/* باکس اصلی اطلاعات (در حالت نمایش یک کارت مرتب؛ در حالت مدیریت مثل قبل) */}
          <div className="wi-card">
          <div className="wi-top">
            {!canManage && !titleOnStage && <span className="chip">{typeNames(work.type)}</span>}
            {canManage && (
              <button className={`card-star ${draft.featured ? "on" : ""}`}
                title={draft.featured ? "حذف از آثار شاخص" : "علامت‌گذاری به‌عنوان اثر شاخص"}
                onClick={() => setDraft({ ...draft, featured: draft.featured ? 0 : 1 })}>
                <Star size={15} fill={draft.featured ? "currentColor" : "none"} /> اثر شاخص
              </button>
            )}
            {canManage && (
              <button className={`card-star stats-toggle ${draft.hide_stats ? "on" : ""}`}
                title={draft.hide_stats ? "آمار این اثر دوباره نمایش داده شود" : "آمار (بازدید/لایک/کامنت) این اثر برای بازدیدکننده‌ها مخفی شود"}
                onClick={() => setDraft({ ...draft, hide_stats: draft.hide_stats ? 0 : 1 })}>
                <EyeOff size={15} /> {draft.hide_stats ? "آمار مخفی است" : "مخفی کردن آمار"}
              </button>
            )}
            {canManage && primaryVideoUrl() && (
              <button className="card-star teaser-pick" onClick={makeTeaser}
                title="همین ویدئو تیزر بالای صفحهٔ فعالیت شود">
                <Clapperboard size={15} /> تیزر فعالیت شود
              </button>
            )}
            {!canManage && work.featured ? <span className="featured-badge"><Star size={13} fill="currentColor" /> اثر شاخص</span> : null}
            {locked && !isOwner && (
              <span className="lock-badge" title="این تمپلیت توسط مالک آرشیو قفل شده — فقط می‌توانی کپی بگیری">
                <Lock size={13} /> قفل‌شده
              </span>
            )}

            <div className="share-menu">
              <button className="btn light sm" onClick={() => setShareOpen((v) => !v)}>
                <Share2 size={14} /> اشتراک‌گذاری
              </button>
              {shareOpen && (
                <div className="share-dropdown" onMouseLeave={() => setShareOpen(false)}>
                  <button onClick={() => { shareVideoLink(); setShareOpen(false); }}>
                    <Link2 size={13} /> اشتراک لینک ویدئو
                  </button>
                  <button onClick={() => { downloadVideo(); setShareOpen(false); }}>
                    <Download size={13} /> دانلود ویدئو
                  </button>
                  <button disabled={shareBusy} onClick={() => { sharePageLink(); setShareOpen(false); }}>
                    <Share2 size={13} /> اشتراک صفحهٔ اثر (بدون نیاز به ورود)
                  </button>
                </div>
              )}
              {shareMsg && <span className="share-toast">{shareMsg}</span>}
            </div>
          </div>

          {canManage && (
            <div className="wi-type-edit">
              <span className="info-k">نوع اثر</span>
              <div className="type-multi">
                {types.length === 0 && (
                  <span className="muted-sm">نوعی تعریف نشده — از فرم «ثبت اثر» یک نوع اضافه کن.</span>
                )}
                {types.map((t) => {
                  const selectedTypes = String(draft.type || "").split(",").filter(Boolean);
                  const on = selectedTypes.includes(t.key);
                  return (
                    <button key={t.key} type="button" className={`type-chip ${on ? "on" : ""}`}
                      onClick={() => {
                        const set = new Set(selectedTypes);
                        if (set.has(t.key)) set.delete(t.key); else set.add(t.key);
                        setDraft({ ...draft, type: Array.from(set).join(",") });
                      }}>
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {canManage
            ? <input className="ed h1-ed" value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            : (!titleOnStage && <h1>{work.title}</h1>)}

          {canManage ? (
            <>
              <Field label="شرح اثر">
                <textarea className="ed" value={draft.descr || ""}
                  onChange={(e) => setDraft({ ...draft, descr: e.target.value })} />
              </Field>

              <div className="info-grid">
                <Field label="محور">
                  <input className="ed" value={draft.axis || ""} list="axis-options-w"
                    onChange={(e) => setDraft({ ...draft, axis: e.target.value })} />
                </Field>
                <Field label="کمپین">
                  <input className="ed" value={draft.campaign || ""} list="campaign-options-w"
                    onChange={(e) => setDraft({ ...draft, campaign: e.target.value })} />
                </Field>
              </div>
              <datalist id="axis-options-w">{axisList.map((v) => <option key={v} value={v} />)}</datalist>
              <datalist id="campaign-options-w">{campList.map((v) => <option key={v} value={v} />)}</datalist>

              <Field label="تاریخ رویداد">
                <label className="date-check">
                  <input type="checkbox" checked={draft.event_date != null}
                    onChange={(e) => setDraft({ ...draft, event_date: e.target.checked ? jalaliToISO(1404, 1, 1) : null })} />
                  تاریخ رویداد دارد
                </label>
                {draft.event_date != null && (
                  <div style={{ marginTop: 8 }}>
                    <JalaliInput value={draft.event_date}
                      onChange={(d) => setDraft({ ...draft, event_date: d })} />
                  </div>
                )}
              </Field>

              <Field label="کلیدواژه‌ها">
                <KeywordInput value={draft.keywords}
                  onChange={(keywords) => setDraft({ ...draft, keywords })} />
              </Field>
            </>
          ) : (() => {
            // حالت نمایش: فقط فیلدهایی که مقدار دارند — بدون «—» های پراکنده
            const meta = [
              ["محور", work.axis],
              ["کمپین", work.campaign],
              ["تاریخ رویداد", work.event_date ? formatJalali(work.event_date) : ""],
            ].filter(([, v]) => v && String(v).trim());
            return (
              <>
                {work.descr && String(work.descr).trim() && <p className="wi-desc">{work.descr}</p>}
                {meta.length > 0 && (
                  <dl className="wi-meta">
                    {meta.map(([k, v]) => (
                      <div key={k} className="wi-meta-item"><dt>{k}</dt><dd>{v}</dd></div>
                    ))}
                  </dl>
                )}
                {work.keywords.length > 0 && (
                  <div className="wi-kws">
                    <span className="info-k">کلیدواژه‌ها</span>
                    <div className="wr-kws">
                      {work.keywords.map((k) => <span key={k} className="kw-tag sm">{k}</span>)}
                    </div>
                  </div>
                )}
              </>
            );
          })()}
          </div>

          {/* ستون کناری: آمار و پخش تلویزیونی */}
          <div className="wi-side">

          {/* platform views — social networks only; TV networks have their own section below */}
          {(!statsHiddenNow || seesHiddenStats) && (
          <div className={`pv-block ${canTouchEngagement ? "" : "insight"}`}>
            {statsHiddenNow && (
              <span className="stats-hidden-note">
                <EyeOff size={13} />
                {statsHiddenNow === "template" ? "آمار این تمپلیت برای بازدیدکننده‌ها مخفی است"
                  : statsHiddenNow === "project" ? "آمار این فعالیت برای بازدیدکننده‌ها مخفی است"
                  : "آمار این اثر برای بازدیدکننده‌ها مخفی است"}
              </span>
            )}
            <span className="info-k">{canTouchEngagement ? "بازدید / لایک / کامنت — شبکه‌های اجتماعی" : "آمار اثر · شبکه‌های اجتماعی"}</span>
            {canTouchEngagement ? (
              <>
                <div className="pv-list">
                  {platforms.filter((p) => p.type !== "tv").map((p) => {
                    const on = p.id in pvMap;
                    const pv = pvMap[p.id] || {};
                    return (
                      <div key={p.id} className={`pv-card ${on ? "on" : ""}`}>
                        <label className="pv-card-head">
                          <input type="checkbox" className="pv-check" checked={on}
                            onChange={(e) => togglePlatform(p.id, e.target.checked)} />
                          <span className="plat-logo-wrap">
                            {p.logo_url
                              ? <img className="plat-logo" src={p.logo_url} alt="" />
                              : <span className="plat-logo ph">{p.label?.[0] || "?"}</span>}
                            {canManage && (
                              <label className="plat-logo-edit" title="تغییر لوگو" onClick={(e) => e.stopPropagation()}>
                                <Camera size={11} />
                                <input type="file" hidden accept="image/*"
                                  onChange={(e) => uploadPlatformLogo(p.id, e.target.files?.[0])} />
                              </label>
                            )}
                          </span>
                          {renamingId === p.id ? (
                            <input className="pv-rename-in" autoFocus value={renameVal}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setRenameVal(e.target.value)}
                              onKeyDown={(e) => e.key === "Enter" && commitRename(p.id)}
                              onBlur={() => commitRename(p.id)} />
                          ) : (
                            <span className="pv-plabel-t">{p.label}</span>
                          )}
                        </label>
                        {on && (
                          <div className="pv-nums">
                            <label className="pv-num-lbl"><Eye size={13} />
                              <input className="pv-num" type="number" value={pv.views || 0}
                                onChange={(e) => setPVField(p.id, "views", e.target.value)} />
                            </label>
                            <label className="pv-num-lbl"><Heart size={13} />
                              <input className="pv-num" type="number" value={pv.likes || 0}
                                onChange={(e) => setPVField(p.id, "likes", e.target.value)} />
                            </label>
                            <label className="pv-num-lbl"><MessageCircle size={13} />
                              <input className="pv-num" type="number" value={pv.comments || 0}
                                onChange={(e) => setPVField(p.id, "comments", e.target.value)} />
                            </label>
                          </div>
                        )}
                        {canManage && (
                          <div className="pv-card-tools">
                            <button className="mini" title="تغییر نام" onClick={(e) => { e.stopPropagation(); setRenamingId(p.id); setRenameVal(p.label); }}>
                              <Edit3 size={12} /> تغییر نام
                            </button>
                            <button className="mini danger" title="حذف پلتفرم"
                              onClick={async (e) => {
                                e.stopPropagation();
                                if (await confirmDialog(`پلتفرم «${p.label}» حذف شود؟ آمار ثبت‌شده برایش هم پاک می‌شود.`, { tone: "danger", confirmLabel: "حذف" })) {
                                  await api.delPlatform(p.id);
                                  await reloadMeta();
                                }
                              }}>
                              <Trash2 size={12} /> حذف
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                {canManage && (
                  <div className="pv-add">
                    <input placeholder="افزودن پلتفرم…" value={newPlatform}
                      onChange={(e) => setNewPlatform(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && addPlatform()} />
                    <div className="pv-type-pick">
                      <label className={newPlatformType === "social" ? "on" : ""}>
                        <input type="radio" name="newPlatformType" checked={newPlatformType === "social"}
                          onChange={() => setNewPlatformType("social")} /> شبکهٔ اجتماعی
                      </label>
                      <label className={newPlatformType === "tv" ? "on" : ""}>
                        <input type="radio" name="newPlatformType" checked={newPlatformType === "tv"}
                          onChange={() => setNewPlatformType("tv")} /> تلویزیونی
                      </label>
                    </div>
                    <button className="mini" title="لوگوی پلتفرم جدید" onClick={() => platformLogoRef.current?.click()}>
                      <Camera size={14} />
                    </button>
                    <input ref={platformLogoRef} type="file" hidden accept="image/*"
                      onChange={(e) => setNewPlatformLogo(e.target.files?.[0] || null)} />
                    <button className="mini" onClick={addPlatform}><Plus size={14} /></button>
                  </div>
                )}
                {canManage && newPlatformLogo && <span className="muted-sm">لوگو انتخاب شد: {newPlatformLogo.name}</span>}
                <div className="pv-totals">
                  <div className="pv-total-item">
                    <Eye size={16} className="cyan" />
                    <div><span className="info-k">جمع بازدید</span><div className="info-v">{fmtNum(draftTotal)}</div></div>
                  </div>
                  <div className="pv-total-item">
                    <Heart size={16} className="cyan" />
                    <div><span className="info-k">جمع لایک</span><div className="info-v">{fmtNum(draftTotalLikes)}</div></div>
                  </div>
                  <div className="pv-total-item">
                    <MessageCircle size={16} className="cyan" />
                    <div><span className="info-k">جمع کامنت</span><div className="info-v">{fmtNum(draftTotalComments)}</div></div>
                  </div>
                </div>
              </>
            ) : (
              <WorkInsights work={work} />
            )}
          </div>
          )}

          {/* TV broadcast conductor — networks have no views/likes/comments, only a schedule */}
          {(canTouchEngagement || work.tv.length > 0) && (
            <div className="pv-block tv-block">
              <span className="info-k">کنداکتور پخش — شبکه‌های تلویزیونی</span>
              {canTouchEngagement ? (
                <div className="pv-list">
                  {platforms.filter((p) => p.type === "tv").length === 0 && (
                    <p className="muted-sm">هنوز شبکه‌ای تعریف نشده — از فرم «افزودن پلتفرم» بالا با گزینهٔ «تلویزیونی» اضافه کن.</p>
                  )}
                  {platforms.filter((p) => p.type === "tv").map((p) => {
                    const grouped = tvGrouped(p.id);
                    const formOpen = tvFormOpenId === p.id;
                    return (
                      <div key={p.id} className={`pv-card ${grouped.length ? "on" : ""}`}>
                        <div className="pv-card-head">
                          <span className="plat-logo-wrap">
                            {p.logo_url
                              ? <img className="plat-logo" src={p.logo_url} alt="" />
                              : <span className="plat-logo ph">{p.label?.[0] || "?"}</span>}
                            {canManage && (
                              <label className="plat-logo-edit" title="تغییر لوگو" onClick={(e) => e.stopPropagation()}>
                                <Camera size={11} />
                                <input type="file" hidden accept="image/*"
                                  onChange={(e) => uploadPlatformLogo(p.id, e.target.files?.[0])} />
                              </label>
                            )}
                          </span>
                          {renamingId === p.id ? (
                            <input className="pv-rename-in" autoFocus value={renameVal}
                              onChange={(e) => setRenameVal(e.target.value)}
                              onKeyDown={(e) => e.key === "Enter" && commitRename(p.id)}
                              onBlur={() => commitRename(p.id)} />
                          ) : (
                            <span className="pv-plabel-t">{p.label}</span>
                          )}
                        </div>

                        {grouped.length > 0 && (
                          <div className="tv-dates">
                            {grouped.map(([date, times]) => (
                              <div key={date} className="tv-date-block">
                                <span className="tv-date-t">{formatJalali(date)}</span>
                                <div className="tv-times">
                                  {times.map((t) => (
                                    <span key={t} className="tv-time-chip">
                                      {t}
                                      <button onClick={() => removeTvEntry(p.id, date, t)}><X size={10} /></button>
                                    </span>
                                  ))}
                                </div>
                                <button className="mini" title="حذف این تاریخ" onClick={() => removeTvDate(p.id, date)}>
                                  <Trash2 size={11} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        {formOpen ? (
                          <div className="tv-add-form">
                            <JalaliInput value={tvFormDate || jalaliToISO(1404, 1, 1)} onChange={setTvFormDate} />
                            <TimeInput value={tvFormTime} onChange={setTvFormTime} />
                            <button className="mini" disabled={!tvFormDate || !tvFormTime} onClick={() => addTvEntry(p.id)}><Plus size={13} /></button>
                            <button className="mini" onClick={() => { setTvFormOpenId(null); setTvFormDate(""); setTvFormTime(""); }}><X size={13} /></button>
                          </div>
                        ) : (
                          <button className="btn light sm tv-add-btn" onClick={() => { setTvFormOpenId(p.id); setTvFormDate(""); setTvFormTime(""); }}>
                            <Plus size={13} /> افزودن تاریخ/ساعت پخش
                          </button>
                        )}

                        {canManage && (
                          <div className="pv-card-tools">
                            <button className="mini" title="تغییر نام" onClick={() => { setRenamingId(p.id); setRenameVal(p.label); }}>
                              <Edit3 size={12} /> تغییر نام
                            </button>
                            <button className="mini danger" title="حذف شبکه"
                              onClick={async () => {
                                if (await confirmDialog(`شبکهٔ «${p.label}» حذف شود؟`, { tone: "danger", confirmLabel: "حذف" })) { await api.delPlatform(p.id); await reloadMeta(); }
                              }}>
                              <Trash2 size={12} /> حذف
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="pv-view">
                  {work.tv.length === 0 && <span className="muted-sm">پخش تلویزیونی ثبت نشده</span>}
                  {Object.values(
                    work.tv.reduce((acc, t) => {
                      (acc[t.platform_id] ||= { label: t.label, logo_url: t.logo_url, dates: {} });
                      (acc[t.platform_id].dates[t.date] ||= []).push(t.time);
                      return acc;
                    }, {})
                  ).map((net, i) => (
                    <div key={i} className="tv-view-card">
                      <div className="pv-line-name-row">
                        <span className="plat-logo-wrap sm">
                          {net.logo_url
                            ? <img className="plat-logo" src={net.logo_url} alt="" />
                            : <span className="plat-logo ph">{net.label?.[0] || "?"}</span>}
                        </span>
                        <span className="pv-line-name">{net.label}</span>
                      </div>
                      <div className="tv-dates">
                        {Object.entries(net.dates).sort(([a], [b]) => a.localeCompare(b)).map(([date, times]) => (
                          <div key={date} className="tv-date-block view">
                            <span className="tv-date-t">{formatJalali(date)}</span>
                            <div className="tv-times">
                              {times.map((t) => <span key={t} className="tv-time-chip view">{t}</span>)}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {(admin || canTouchEngagement) && (
            <div className="work-admin-actions">
              {canTouchEngagement && (
                <button className={`btn ${saved ? "saved" : "gold"}`} onClick={save}>
                  {saved ? <><Check size={15} /> ذخیره شد!</> : <><Save size={15} /> ذخیرهٔ تغییرات</>}
                </button>
              )}
              {admin && (
                <button className="btn light" onClick={() => setCopyTarget(true)}>
                  <FolderInput size={15} /> کپی به فعالیت دیگر
                </button>
              )}
              {canManage && (
                <button className="btn ghost danger" onClick={async () => {
                  if (await confirmDialog("این اثر برای همیشه حذف می‌شود و برگشتی ندارد.", { tone: "danger", title: "حذف اثر", confirmLabel: "حذف اثر" })) {
                    await api.delWork(work.id);
                    goBack();
                  }
                }}>
                  <Trash2 size={15} /> حذف اثر
                </button>
              )}
            </div>
          )}
          </div>
        </aside>
      </div>

      {copyTarget && (
        <CopyWorkModal
          work={work}
          currentProjectId={projectId}
          canMove={!locked || isOwner}
          onClose={() => setCopyTarget(false)}
          onDone={(result) => { setCopyTarget(false); if (result?.moved) goBack(); }}
        />
      )}

      {/* similar works */}
      {similar.length > 0 && !admin && (
        <VodRow title="آثار مشابه" hint="بر اساس اشتراک کلیدواژه‌ها" items={similar}
          typeLabel={typeNames} onOpen={(w) => openWork(w.id)} />
      )}
      {similar.length > 0 && admin && (
        <section className="similar">
          <h2>آثار مشابه</h2>
          <p className="muted-sm">بر اساس اشتراک کلیدواژه‌ها</p>
          <div className="works-grid">
            {similar.map((w) => (
              <button key={w.id} className="work-card" onClick={() => openWork(w.id)}>
                <Media work={w} />
                <div className="work-meta">
                  <div className="work-top">
                    <span className="chip">{w.type}</span>
                    {(!w.statsHiddenBy || admin) && <span className="views"><Eye size={13} /> {fmtNum(w.totalViews)}</span>}
                  </div>
                  <h3>{w.title}</h3>
                  <p className="muted-sm">{w.keywords.slice(0, 3).join("، ")}</p>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function Field({ label, children }) {
  return (
    <div className="info-block">
      <span className="info-k">{label}</span>
      <div className="info-v">{children}</div>
    </div>
  );
}

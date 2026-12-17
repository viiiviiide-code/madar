import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Settings2, Check } from "lucide-react";
import { toFa } from "../jalali";

/* پخش ویدئو با HLS (تکه‌تکه، چند کیفیت) — مثل یوتیوب.
   - اگر نسخهٔ HLS ساخته شده باشد: با کیفیت پایین سریع شروع می‌کند و بسته به سرعت اینترنت بالا/پایین می‌رود
   - اگر هنوز ساخته نشده (یا هر خطایی): بی‌صدا همان فایل اصلی پخش می‌شود — هیچ‌چیز خراب نمی‌شود
   - qualityMenu: منوی «کیفیت» (خودکار / اصلی / ۱۰۸۰ / ۷۲۰ / ۴۸۰) روی پخش‌کننده
   - فایل اصلی همیشه می‌ماند و در منو «اصلی» است؛ اگر کیفیتش از بالاترین پلهٔ HLS (۱۰۸۰) بیشتر باشد (مثلاً ۴K)،
     پیش‌فرض همان پخش می‌شود تا کیفیت بالا از دست نرود. ابعاد اصلی را سرور در master.m3u8 می‌گذارد (EXT-X-SESSION-DATA).
   hls.js فقط وقتی لازم است بارگذاری می‌شود (بخش جدای bundle)؛ Safari خودش HLS پخش می‌کند. */

const VID_RE = /^\/uploads\/([A-Za-z0-9][A-Za-z0-9._-]*\.(mp4|webm|mov|mkv|m4v|avi))$/i;
// آدرس نسخهٔ HLS یک آپلود (ممکن است هنوز ساخته نشده باشد — پخش‌کننده خودش برمی‌گردد سراغ فایل اصلی)
// ?o=2: شمارهٔ نسخهٔ master (بعد از اضافه شدن ابعاد فایل اصلی)؛ مرورگر/CDN نسخهٔ قدیمی را که ۳۰ روز نگه می‌داشتند نمی‌دهند
export const hlsUrlOf = (src) => {
  const m = VID_RE.exec(String(src || ""));
  return m ? `/uploads/_hls/${m[1]}/master.m3u8?o=2` : null;
};

/* شروع سریع‌تر: هم‌زمان با بارگذاری hls.js، فهرست اصلی ← فهرست کم‌کیفیت‌ترین پله ← اولین تکه را از قبل می‌گیریم
   (به‌جای اینکه پشت سر هم و بعد از آماده شدن پخش‌کننده درخواست شوند). پاسخ‌ها قابل کش‌اند و hls.js از کش مرورگر برمی‌دارد. */
const warmed = new Set();
const warmHls = (url) => {
  if (!url || warmed.has(url) || typeof fetch !== "function") return;
  warmed.add(url);
  const dir = (u) => u.slice(0, u.lastIndexOf("/") + 1);
  const get = (u) => fetch(u).then((r) => (r.ok ? r : Promise.reject(new Error("x"))));
  get(url).then((r) => r.text()).then((t) => {
    const L = t.split(/\r?\n/); let best = null, bw = Infinity;
    for (let i = 0; i < L.length; i++) {
      const m = L[i].startsWith("#EXT-X-STREAM-INF") && /[:,]BANDWIDTH=(\d+)/.exec(L[i]);
      if (m && +m[1] < bw && L[i + 1]) { bw = +m[1]; best = L[i + 1].trim(); }
    }
    if (!best || /^[a-z]+:|^\//i.test(best)) return;
    const lvl = dir(url) + best;
    return get(lvl).then((r) => r.text()).then((p) => {
      const seg = p.split(/\r?\n/).find((l) => l && !l.startsWith("#"));
      if (seg && !/^[a-z]+:|^\//i.test(seg.trim())) return get(dir(lvl) + seg.trim()).then((r) => r.arrayBuffer());
    });
  }).catch(() => {});
};

// آدرس‌هایی که معلوم شده نسخهٔ HLS ندارند (تا پایان این بازدید دوباره امتحان نمی‌شوند)
const missing = new Set();
let hlsLib = null;
const loadHls = () => (hlsLib ||= import("hls.js/light").then((m) => m.default));

// جست‌وجوی نسخهٔ HLS (کیفیت‌های تبدیل‌شده) روی سایت. اگر تبدیل روی سرور خاموش و نسخه‌ها پاک شده باشند،
// false کنید تا هر ویدئو اول یک درخواست ۴۰۴ نزند. اپ ویندوز همیشه جست‌وجو می‌کند.
const SITE_HLS_PROBE = true;
const ORIGINAL_DATA_ID = "com.vivide.original";   // همان شناسه‌ای که server/hls.js در master می‌نویسد
// «۳۸۴۰x۲۱۶۰» → { w, h, short }
const parseDims = (v) => { const m = /^(\d{2,5})x(\d{2,5})$/.exec(String(v || "")); return m ? { w: +m[1], h: +m[2], short: Math.min(+m[1], +m[2]) } : null; };
const isDesktopApp = () => { try { return localStorage.getItem("rahavard_desktop") === "1"; } catch { return false; } };

// ویدئوی تیزر برای پیش‌نمایش صفحهٔ تمپلیت: نسخهٔ سبک (اگر ساخته شده)، وگرنه فایل اصلی. اپ ویندوز همیشه فایل اصلیِ روی دیسک را می‌خواند.
export const teaserSrc = (p) => (!isDesktopApp() && p && p.teaser_preview) || (p && p.teaser_url) || undefined;

const SmartVideo = forwardRef(function SmartVideo({ src, hls: hlsProp, qualityMenu = false, className, menuClassName = "", ...rest }, ref) {
  const vref = useRef(null);
  useImperativeHandle(ref, () => vref.current);
  const hlsSrc = hlsProp === undefined ? (SITE_HLS_PROBE || isDesktopApp() ? hlsUrlOf(src) : null) : hlsProp;
  const [meta, setMeta] = useState({ src: null, levels: [], orig: null });   // پله‌های HLS و ابعاد فایل اصلی (برای همین src)
  const [pickedRaw, setPicked] = useState({ src: null, v: null });             // انتخاب کاربر: "orig" | "hls" (خالی = پیش‌فرض)
  const [level, setLevel] = useState(-1);          // -1 = خودکار
  const [playing, setPlaying] = useState(null);    // کیفیتی که الان پخش می‌شود (در حالت خودکار)
  const [asOrig, setAsOrig] = useState(false);     // الان فایل اصلی پخش می‌شود (به‌جای HLS)؟
  const [open, setOpen] = useState(false);
  const inst = useRef(null);
  const resume = useRef(null);                      // هنگام عوض کردن کیفیت: { t, play, level }
  const levels = meta.src === src ? meta.levels : [];
  const orig = meta.src === src ? meta.orig : null;
  const picked = pickedRaw.src === src ? pickedRaw.v : null;

  useEffect(() => {
    const v = vref.current;
    if (!v) return;
    let dead = false;
    const r = resume.current; resume.current = null;
    setPlaying(null); setOpen(false); setAsOrig(false);
    if (!r) setLevel(-1);
    if (!src) {   // lazy players pass no src until they're needed
      if (v.getAttribute("src")) { v.removeAttribute("src"); v.load?.(); }
      return () => { dead = true; };
    }
    // بعد از عوض کردن کیفیت: همان نقطه و همان حالت پخش
    const afterLoad = () => { if (r) { try { v.currentTime = r.t; } catch {} if (r.play) v.play?.().catch(() => {}); } else if (rest.autoPlay) v.play?.().catch(() => {}); };
    const useOriginal = (chosen = false) => {
      if (dead) return;
      if (inst.current) { inst.current.destroy(); inst.current = null; }
      setAsOrig(chosen);
      if (v.getAttribute("src") !== src) { v.src = src; v.addEventListener("loadedmetadata", afterLoad, { once: true }); }
    };
    if (!hlsSrc || missing.has(hlsSrc)) { useOriginal(); return () => { dead = true; }; }
    if (picked === "orig" && orig) { useOriginal(true); return () => { dead = true; v.removeEventListener("loadedmetadata", afterLoad); }; }

    // Safari / iOS: HLS بومی
    if (v.canPlayType("application/vnd.apple.mpegurl") && !window.MediaSource) {
      const onErr = () => { missing.add(hlsSrc); useOriginal(); };
      v.addEventListener("error", onErr, { once: true });
      v.src = hlsSrc;
      return () => { dead = true; v.removeEventListener("error", onErr); };
    }

    if (!isDesktopApp()) warmHls(hlsSrc);
    loadHls().then((Hls) => {
      if (dead) return;
      if (!Hls.isSupported()) { useOriginal(); return; }
      // اپ ویندوز: فایل‌ها روی دیسک خودِ دستگاه‌اند؛ جلوتر بافر کنیم تا روی سیستم‌های کند هنگام دیکد گیر نکند
      const local = (() => { try { return localStorage.getItem("rahavard_desktop") === "1"; } catch { return false; } })();
      const h = new Hls({
        capLevelToPlayerSize: !qualityMenu, enableWorker: true,
        // hls.js خودش از «اولین پلهٔ فهرست» (۱۰۸۰، سنگین‌ترین) شروع می‌کرد؛ روی سایت از سبک‌ترین پله شروع می‌کنیم (۰ = کم‌بیت‌ریت‌ترین)
        // و بعد از اولین تکه، خودکار بالا می‌رود. اپ ویندوز فایل را از دیسک می‌خواند و همان رفتار قبلی را دارد.
        startLevel: local ? -1 : 0,
        startPosition: r ? r.t : -1,
        maxBufferLength: local ? 60 : 30, maxMaxBufferLength: local ? 120 : 600, backBufferLength: local ? 20 : Infinity,
      });
      inst.current = h;
      h.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        const ls = (data.levels || []).map((l, i) => ({ i, h: Math.min(l.height || 0, l.width || 0) || l.height || 0 }))
          .sort((a, b) => b.h - a.h);
        const sd = data.sessionData && data.sessionData[ORIGINAL_DATA_ID];
        const o = isDesktopApp() ? null : parseDims(sd && (sd.VALUE ?? sd.value));
        setMeta({ src, levels: ls, orig: o });
        // فایل اصلی از بالاترین پلهٔ HLS باکیفیت‌تر است (مثلاً ۴K) → پیش‌فرض خودِ اصلی؛ مگر کاربر HLS را انتخاب کرده باشد
        if (o && picked !== "hls" && !r && o.short > (ls[0]?.h || 0)) { useOriginal(true); return; }
        if (r && r.level != null && r.level >= 0) h.currentLevel = r.level;
        afterLoad();
      });
      h.on(Hls.Events.LEVEL_SWITCHED, (_e, d) => {
        const l = h.levels?.[d.level];
        if (l) setPlaying(Math.min(l.height || 0, l.width || 0) || l.height);
      });
      h.on(Hls.Events.ERROR, (_e, d) => {
        if (!d.fatal) return;
        // هنوز ساخته نشده (۴۰۴ فهرست) یا خطای جدی دیگر → فایل اصلی
        if (d.type === Hls.ErrorTypes.NETWORK_ERROR && /manifest/i.test(d.details || "")) missing.add(hlsSrc);
        else if (d.type === Hls.ErrorTypes.MEDIA_ERROR && !h._recovered) { h._recovered = true; h.recoverMediaError(); return; }
        useOriginal();
      });
      h.loadSource(hlsSrc);
      h.attachMedia(v);
    }).catch(() => useOriginal());

    return () => {
      dead = true;
      v.removeEventListener("loadedmetadata", afterLoad);
      if (inst.current) { inst.current.destroy(); inst.current = null; }
    };
  }, [src, hlsSrc, picked]);

  const keepPlace = (lvl) => { const v = vref.current; resume.current = v ? { t: v.currentTime || 0, play: !v.paused && !v.ended, level: lvl } : null; };
  const pick = (i) => {
    const h = inst.current;
    setLevel(i); setOpen(false);
    if (asOrig || !h) {   // الان فایل اصلی است → برگرد به HLS روی همان کیفیت و همان نقطه
      keepPlace(i); setPicked({ src, v: "hls" }); return;
    }
    if (i === -1) { h.currentLevel = -1; h.nextLevel = -1; }   // خودکار
    else h.currentLevel = i;                                    // ثابت روی همین کیفیت
  };
  const pickOriginal = () => {
    setOpen(false);
    if (asOrig) return;
    keepPlace(-1); setLevel(-1); setPicked({ src, v: "orig" });
  };

  // close the menu on outside click
  useEffect(() => {
    if (!open) return;
    const off = (e) => { if (!e.target.closest?.(".sv-quality")) setOpen(false); };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [open]);

  const cur = asOrig || level === -1 ? null : levels.find((l) => l.i === level);
  const nowH = asOrig ? orig?.short : cur ? cur.h : playing;       // کیفیتی که روی صفحه است
  const nowText = nowH ? `${toFa(nowH)}p` : "";
  const label = `کیفیت پخش: ${asOrig ? `اصلی${nowText ? ` (${nowText})` : ""}` : cur ? nowText : `خودکار${nowText ? ` (${nowText})` : ""}`}`;
  const showMenu = qualityMenu && levels.length > 0 && (levels.length > 1 || (orig && orig.short > levels[0].h));
  return (
    <>
      {/* src is set by the effect (HLS or the original), never as an attribute, so the original isn't fetched twice */}
      <video ref={vref} className={className} {...rest} />
      {showMenu && (
        <div className={`sv-quality ${menuClassName}`}>
          {/* همان دکمهٔ مربعی تمام‌صفحه؛ کیفیت فعلی فقط یک نشان کوچک روی گوشه است */}
          <button className={`ic-btn sv-q-btn ${open ? "open" : ""}`} onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
            aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label}>
            <Settings2 size={17} />
            {nowH ? <span className="sv-q-tag" aria-hidden="true">{nowH >= 720 ? "HD" : toFa(nowH)}</span> : null}
          </button>
          {open && (
            <div className="sv-q-menu" role="menu" onClick={(e) => e.stopPropagation()}>
              <div className="sv-q-head">کیفیت پخش</div>
              <button role="menuitemradio" aria-checked={!asOrig && level === -1} className={!asOrig && level === -1 ? "on" : ""} onClick={() => pick(-1)}>
                <span>خودکار</span>
                {!asOrig && level === -1 && playing ? <bdi dir="ltr" className="sv-q-now">{toFa(playing)}p</bdi> : null}
                {!asOrig && level === -1 && <Check size={15} className="sv-q-check" />}
              </button>
              {orig && (
                <button role="menuitemradio" aria-checked={asOrig} className={asOrig ? "on" : ""} onClick={pickOriginal}>
                  <span>اصلی</span>
                  <bdi dir="ltr" className="sv-q-now">{toFa(orig.short)}p</bdi>
                  {orig.short >= 1080 ? <span className="sv-q-hd">{orig.short >= 2160 ? "4K" : "HD"}</span> : null}
                  {asOrig && <Check size={15} className="sv-q-check" />}
                </button>
              )}
              {levels.map((l) => (
                <button key={l.i} role="menuitemradio" aria-checked={!asOrig && level === l.i} className={!asOrig && level === l.i ? "on" : ""} onClick={() => pick(l.i)}>
                  <bdi dir="ltr">{toFa(l.h)}p</bdi>
                  {l.h >= 1080 ? <span className="sv-q-hd">HD</span> : null}
                  {!asOrig && level === l.i && <Check size={15} className="sv-q-check" />}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
});

export default SmartVideo;

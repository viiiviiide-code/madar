import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Settings2, Check } from "lucide-react";
import { toFa } from "../jalali";

/* پخش ویدئو با HLS (تکه‌تکه، چند کیفیت) — مثل یوتیوب.
   - اگر نسخهٔ HLS ساخته شده باشد: با کیفیت پایین سریع شروع می‌کند و بسته به سرعت اینترنت بالا/پایین می‌رود
   - اگر هنوز ساخته نشده (یا هر خطایی): بی‌صدا همان فایل اصلی پخش می‌شود — هیچ‌چیز خراب نمی‌شود
   - qualityMenu: منوی «کیفیت» (خودکار / ۱۰۸۰ / ۷۲۰ / ۴۸۰) روی پخش‌کننده
   hls.js فقط وقتی لازم است بارگذاری می‌شود (بخش جدای bundle)؛ Safari خودش HLS پخش می‌کند. */

const VID_RE = /^\/uploads\/([A-Za-z0-9][A-Za-z0-9._-]*\.(mp4|webm|mov|mkv|m4v|avi))$/i;
// آدرس نسخهٔ HLS یک آپلود (ممکن است هنوز ساخته نشده باشد — پخش‌کننده خودش برمی‌گردد سراغ فایل اصلی)
export const hlsUrlOf = (src) => {
  const m = VID_RE.exec(String(src || ""));
  return m ? `/uploads/_hls/${m[1]}/master.m3u8` : null;
};

// آدرس‌هایی که معلوم شده نسخهٔ HLS ندارند (تا پایان این بازدید دوباره امتحان نمی‌شوند)
const missing = new Set();
let hlsLib = null;
const loadHls = () => (hlsLib ||= import("hls.js/light").then((m) => m.default));

// جست‌وجوی نسخهٔ HLS (کیفیت‌های تبدیل‌شده): فعلاً در سایت غیرفعال است چون نسخه‌های HLS سرور پاک شده و تبدیل خاموش است؛
// هر ویدئو اول یک درخواست ۴۰۴ می‌زد و بعد سراغ فایل اصلی می‌رفت. برای برگرداندن، SITE_HLS_PROBE را true کنید.
// اپ ویندوز همیشه جست‌وجو می‌کند (فایل‌های HLS روی دیسک خود دستگاه‌اند).
const SITE_HLS_PROBE = false;
const isDesktopApp = () => { try { return localStorage.getItem("rahavard_desktop") === "1"; } catch { return false; } };

// ویدئوی تیزر برای پیش‌نمایش صفحهٔ تمپلیت: نسخهٔ سبک (اگر ساخته شده)، وگرنه فایل اصلی. اپ ویندوز همیشه فایل اصلیِ روی دیسک را می‌خواند.
export const teaserSrc = (p) => (!isDesktopApp() && p && p.teaser_preview) || (p && p.teaser_url) || undefined;

const SmartVideo = forwardRef(function SmartVideo({ src, hls: hlsProp, qualityMenu = false, className, menuClassName = "", ...rest }, ref) {
  const vref = useRef(null);
  useImperativeHandle(ref, () => vref.current);
  const hlsSrc = hlsProp === undefined ? (SITE_HLS_PROBE || isDesktopApp() ? hlsUrlOf(src) : null) : hlsProp;
  const [levels, setLevels] = useState([]);       // [{ i, h }]
  const [level, setLevel] = useState(-1);          // -1 = خودکار
  const [playing, setPlaying] = useState(null);    // کیفیتی که الان پخش می‌شود (در حالت خودکار)
  const [open, setOpen] = useState(false);
  const inst = useRef(null);

  useEffect(() => {
    const v = vref.current;
    if (!v) return;
    let dead = false;
    setLevels([]); setLevel(-1); setPlaying(null); setOpen(false);
    if (!src) {   // lazy players pass no src until they're needed
      if (v.getAttribute("src")) { v.removeAttribute("src"); v.load?.(); }
      return () => { dead = true; };
    }
    const useOriginal = () => {
      if (dead) return;
      if (inst.current) { inst.current.destroy(); inst.current = null; }
      if (v.getAttribute("src") !== src) { v.src = src; if (rest.autoPlay) v.play?.().catch(() => {}); }
    };
    if (!hlsSrc || missing.has(hlsSrc)) { useOriginal(); return () => { dead = true; }; }

    // Safari / iOS: HLS بومی
    if (v.canPlayType("application/vnd.apple.mpegurl") && !window.MediaSource) {
      const onErr = () => { missing.add(hlsSrc); useOriginal(); };
      v.addEventListener("error", onErr, { once: true });
      v.src = hlsSrc;
      return () => { dead = true; v.removeEventListener("error", onErr); };
    }

    loadHls().then((Hls) => {
      if (dead) return;
      if (!Hls.isSupported()) { useOriginal(); return; }
      // اپ ویندوز: فایل‌ها روی دیسک خودِ دستگاه‌اند؛ جلوتر بافر کنیم تا روی سیستم‌های کند هنگام دیکد گیر نکند
      const local = (() => { try { return localStorage.getItem("rahavard_desktop") === "1"; } catch { return false; } })();
      const h = new Hls({
        capLevelToPlayerSize: !qualityMenu, startLevel: -1, enableWorker: true,
        maxBufferLength: local ? 60 : 30, maxMaxBufferLength: local ? 120 : 600, backBufferLength: local ? 20 : Infinity,
      });
      inst.current = h;
      h.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        const ls = (data.levels || []).map((l, i) => ({ i, h: Math.min(l.height || 0, l.width || 0) || l.height || 0 }))
          .sort((a, b) => b.h - a.h);
        setLevels(ls);
        if (rest.autoPlay) v.play?.().catch(() => {});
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
    }).catch(useOriginal);

    return () => {
      dead = true;
      if (inst.current) { inst.current.destroy(); inst.current = null; }
    };
  }, [src, hlsSrc]);

  const pick = (i) => {
    const h = inst.current;
    setLevel(i); setOpen(false);
    if (!h) return;
    if (i === -1) { h.currentLevel = -1; h.nextLevel = -1; }   // خودکار
    else h.currentLevel = i;                                    // ثابت روی همین کیفیت
  };

  // close the menu on outside click
  useEffect(() => {
    if (!open) return;
    const off = (e) => { if (!e.target.closest?.(".sv-quality")) setOpen(false); };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [open]);

  const cur = level === -1 ? null : levels.find((l) => l.i === level);
  const nowH = cur ? cur.h : playing;                              // کیفیتی که روی صفحه است
  const nowText = nowH ? `${toFa(nowH)}p` : "";
  const label = `کیفیت پخش: ${cur ? nowText : `خودکار${nowText ? ` (${nowText})` : ""}`}`;
  return (
    <>
      {/* src is set by the effect (HLS or the original), never as an attribute, so the original isn't fetched twice */}
      <video ref={vref} className={className} {...rest} />
      {qualityMenu && levels.length > 1 && (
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
              <button role="menuitemradio" aria-checked={level === -1} className={level === -1 ? "on" : ""} onClick={() => pick(-1)}>
                <span>خودکار</span>
                {level === -1 && playing ? <bdi dir="ltr" className="sv-q-now">{toFa(playing)}p</bdi> : null}
                {level === -1 && <Check size={15} className="sv-q-check" />}
              </button>
              {levels.map((l) => (
                <button key={l.i} role="menuitemradio" aria-checked={level === l.i} className={level === l.i ? "on" : ""} onClick={() => pick(l.i)}>
                  <bdi dir="ltr">{toFa(l.h)}p</bdi>
                  {l.h >= 1080 ? <span className="sv-q-hd">HD</span> : null}
                  {level === l.i && <Check size={15} className="sv-q-check" />}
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

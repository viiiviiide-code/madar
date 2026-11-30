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

const SmartVideo = forwardRef(function SmartVideo({ src, hls: hlsProp, qualityMenu = false, className, menuClassName = "", ...rest }, ref) {
  const vref = useRef(null);
  useImperativeHandle(ref, () => vref.current);
  const hlsSrc = hlsProp === undefined ? hlsUrlOf(src) : hlsProp;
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
      const h = new Hls({ capLevelToPlayerSize: !qualityMenu, startLevel: -1, maxBufferLength: 30, enableWorker: true });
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
  return (
    <>
      {/* src is set by the effect (HLS or the original), never as an attribute, so the original isn't fetched twice */}
      <video ref={vref} className={className} {...rest} />
      {qualityMenu && levels.length > 1 && (
        <div className={`sv-quality ${menuClassName}`}>
          <button className="sv-q-btn" onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
            aria-haspopup="menu" aria-expanded={open} title="کیفیت پخش">
            <Settings2 size={15} />
            {cur
              ? <bdi dir="ltr">{toFa(cur.h)}p</bdi>
              : <span>خودکار{playing ? <bdi dir="ltr" className="sv-q-now">{toFa(playing)}p</bdi> : null}</span>}
          </button>
          {open && (
            <div className="sv-q-menu" role="menu" onClick={(e) => e.stopPropagation()}>
              <button role="menuitemradio" aria-checked={level === -1} className={level === -1 ? "on" : ""} onClick={() => pick(-1)}>
                {level === -1 && <Check size={14} />} خودکار
              </button>
              {levels.map((l) => (
                <button key={l.i} role="menuitemradio" aria-checked={level === l.i} className={level === l.i ? "on" : ""} onClick={() => pick(l.i)}>
                  {level === l.i && <Check size={14} />} <bdi dir="ltr">{toFa(l.h)}p</bdi>{l.h >= 1080 ? <span className="sv-q-hd">HD</span> : null}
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

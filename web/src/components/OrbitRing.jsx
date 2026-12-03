import React, { useRef } from "react";
import { Pause, Play, Volume2, VolumeX } from "lucide-react";
import { wrap } from "./useRing.js";
import { STEP_MS } from "./useOrbit.js";

/* مدار و قاب‌ها. محتوای هر قاب را صفحه‌ای که از حلقه استفاده می‌کند می‌دهد.
   onOpen: اگر داده شود، یک کلیک روی هر قاب (جلو یا کنار) واردش می‌شود؛
   وگرنه کلیک روی قاب کناری آن را جلو می‌آورد و قابِ جلو فقط نمایش است. */
export function OrbitRing({ orbit, items, slots, labelOf, onOpen, children }) {
  const n = items.length;
  if (!orbit.geo || !n) return null;
  return (
    <div ref={orbit.ringEl} className="lp-ring">
      <div ref={orbit.floorEl} className="lp-floor" aria-hidden="true"><i /><i /><i /><i /></div>
      {Array.from({ length: slots }, (_, i) => {
        const item = items[i % n], isFront = i === orbit.front;
        const near = Math.abs(wrap(orbit.front - i, slots)) <= 1;
        const clickable = !isFront || !!onOpen;
        const act = () => (onOpen ? onOpen(item) : orbit.userPick(i));
        return (
          <div key={i} ref={(el) => { orbit.cards.current[i] = el; }} className={`lp-card ${isFront ? "front" : ""}`}
            role={clickable ? "button" : "group"} tabIndex={near && clickable ? 0 : -1}
            aria-label={onOpen ? `ورود به ${labelOf(item)}` : labelOf(item)} aria-hidden={!near}
            onClick={clickable ? act : undefined}
            onKeyDown={(e) => { if (clickable && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) act(); } }}>
            {children(item, i, { isFront, near })}
          </div>
        );
      })}
    </div>
  );
}

/* نشانگرها، توقف و صدا */
export function OrbitControls({ orbit, items, slots, labelOf, auto, paused, setPaused, muted, setMuted }) {
  const n = items.length;
  if (!n) return null;
  const at = orbit.front % n;
  return (
    <>
      {n > 1 && n <= 14 && (
        <div className="lp-ticks">
          {items.map((it, i) => (
            <button key={i} type="button" className={`lp-tick ${at === i ? "on" : ""}`}
              aria-label={labelOf(it)} aria-current={at === i} onClick={() => orbit.userPick(i + Math.floor(orbit.front / n) * n)}>
              <i />
              {at === i && <span key={orbit.front} className={auto ? "run" : ""} style={{ animationDuration: `${STEP_MS}ms` }} />}
            </button>
          ))}
        </div>
      )}
      {n > 14 && <span className="lp-count">{(at + 1).toLocaleString("fa-IR")} از {n.toLocaleString("fa-IR")}</span>}
      <button type="button" className="lp-ic" onClick={() => setPaused((p) => !p)}
        aria-label={paused ? "پخش و چرخش" : "توقف پخش و چرخش"} title={paused ? "پخش و چرخش" : "توقف پخش و چرخش"}>
        {paused ? <Play size={15} /> : <Pause size={15} />}
      </button>
      <button type="button" className="lp-ic" onClick={() => setMuted((m) => !m)}
        aria-label={muted ? "پخش با صدا" : "بستن صدا"} title={muted ? "پخش با صدا" : "بستن صدا"}>
        {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
      </button>
    </>
  );
}

/* زمینه‌ای که رنگش با قاب جلو عوض می‌شود (دو لایه که نرم روی هم می‌نشینند) */
export function OrbitBackdrop({ src }) {
  const back = useRef({ a: "", b: "", top: "a" });
  if (src && back.current[back.current.top] !== src) {
    const next = back.current.top === "a" ? "b" : "a";
    back.current = { ...back.current, [next]: src, top: next };
  }
  return (
    <>
      {["a", "b"].map((k) => (
        <div key={k} aria-hidden="true" className={`lp-ambient ${back.current.top === k && src ? "on" : ""}`}
          style={back.current[k] ? { backgroundImage: `url("${back.current[k]}")` } : undefined} />
      ))}
      <div className="lp-shade" aria-hidden="true" />
    </>
  );
}

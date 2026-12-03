import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRing, wrap } from "./useRing.js";

/* رفتار مشترک حلقهٔ سه‌بعدی (لندینگ و نمای «مدار» صفحهٔ تمپلیت):
   اندازه‌ها، جای هر قاب، کشیدن، کج شدن با موس، چرخش خودکار و بار کردن ویدئوی قاب جلو. */
export const STEP_MS = 8000;
export const STEP_DEG = 34;                // زاویهٔ هر قاب روی مدار؛ قاب‌های پشتی پنهان‌اند
export const calmNow = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
export const useCalm = () => useMemo(calmNow, []);

/* اندازهٔ قاب‌ها و شعاع حلقه از اندازهٔ واقعی صحنه */
function useGeometry(ref, fit) {
  const [g, setG] = useState(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const W = el.clientWidth, H = el.clientHeight, tall = W / H < 0.95;
      const w = Math.round(tall ? Math.min(W * 0.7, H * 0.66) : Math.min(W * fit, H * 0.76 * (16 / 9)));
      const h = Math.round(tall ? w * 1.18 : w * 0.5625);
      const R = Math.round((w / 2 / Math.tan((STEP_DEG / 2) * Math.PI / 180)) * 1.07);   // قاب‌ها هم را قطع نکنند
      setG({ W, H, w, h, R, tall, step: STEP_DEG });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return g;
}

export function useOrbit({ n, slots, leaving = false, fit = 0.42, start = 0 }) {
  const calm = useCalm();
  const stage = useRef(null), ringEl = useRef(null), floorEl = useRef(null), cards = useRef([]);
  const geo = useGeometry(stage, fit);
  const geoRef = useRef(geo); geoRef.current = geo;
  const slotsRef = useRef(slots); slotsRef.current = slots;
  const byUser = useRef(false);
  const [keyFocus, setKeyFocus] = useState(false);       // کسی با صفحه‌کلید روی حلقه است

  const draw = (st) => {
    const g = geoRef.current, m = slotsRef.current;
    if (!g || !ringEl.current) return;
    ringEl.current.style.transform = `rotateX(${(-st.ty * 3.5).toFixed(3)}deg) rotateY(${(st.tx * 5).toFixed(3)}deg)`;
    if (floorEl.current) {
      floorEl.current.style.transform = `translate(-50%,-50%) translate3d(0,${g.h / 2 + 14}px,${-g.R}px) rotateX(90deg) rotate(${(st.pos * g.step).toFixed(2)}deg)`;
    }
    cards.current.forEach((el, i) => {
      if (!el) return;
      const d = wrap(st.pos - i, m), a = Math.abs(d);
      const o = a <= 1 ? 1 - 0.1 * a : a <= 2 ? 0.9 - 0.32 * (a - 1) : a <= 3.2 ? 0.58 * (1 - (a - 2) / 1.2) : 0;
      el.style.transform = `translate(-50%,-50%) translateZ(${-g.R}px) rotateY(${(d * g.step).toFixed(3)}deg) translateZ(${g.R}px)`;
      el.style.opacity = o.toFixed(3);
      el.style.visibility = o < 0.01 ? "hidden" : "visible";
      el.style.setProperty("--dim", Math.min(0.62, a * 0.36).toFixed(3));
    });
  };
  const [rawFront, ring] = useRing({ slots, calm, draw });
  const front = slots ? rawFront % slots : 0;

  // ورود حلقه: از پشت می‌چرخد و جا می‌افتد
  const spun = useRef(false);
  useLayoutEffect(() => {
    if (!geo || !slots) return;
    if (!spun.current) { spun.current = true; ring.current.spinIn(start - Math.min(5, slots / 2), start); }
    else ring.current.wake();
  }, [geo, slots]);

  const userStep = (k) => { byUser.current = true; ring.current.step(k); };
  const userPick = (i) => { byUser.current = true; ring.current.toSlot(i); };
  const autoStep = () => { byUser.current = false; ring.current.step(1); };
  const rush = (k) => { byUser.current = false; ring.current.step(k); };

  // فوکوس صفحه‌کلید با قاب جلو می‌ماند
  useEffect(() => {
    if (byUser.current && stage.current?.contains(document.activeElement)) cards.current[front]?.focus({ preventScroll: true });
  }, [front]);

  // کج شدن ملایم حلقه با موس
  useEffect(() => {
    const move = (e) => { if (e.pointerType === "mouse") ring.current.look(e.clientX / window.innerWidth * 2 - 1, e.clientY / window.innerHeight * 2 - 1); };
    window.addEventListener("pointermove", move);
    return () => window.removeEventListener("pointermove", move);
  }, []);

  // کشیدن با موس یا انگشت
  const drag = useRef(null), dragged = useRef(false);
  const up = () => {
    if (drag.current && dragged.current) { byUser.current = true; ring.current.release(Math.max(-9, Math.min(9, drag.current.v))); }
    drag.current = null;
  };
  const stageProps = {
    ref: stage,
    onPointerDown: (e) => {
      dragged.current = false;
      if (n < 2 || e.button !== 0 || e.target.closest("button")) return;
      drag.current = { x: e.clientX, from: ring.current.state.pos, lx: e.clientX, lt: e.timeStamp, v: 0 };
    },
    onPointerMove: (e) => {
      const d = drag.current, g = geoRef.current;
      if (!d || !g) return;
      if (!(e.buttons & 1)) { up(); return; }          // دکمه بیرون از صحنه رها شده
      const dx = e.clientX - d.x;
      if (!dragged.current) { if (Math.abs(dx) < 8) return; dragged.current = true; e.currentTarget.setPointerCapture(e.pointerId); }
      const unit = g.w * 0.72, dt = Math.max(8, e.timeStamp - d.lt) / 1000;
      d.v = d.v * 0.4 + ((e.clientX - d.lx) / unit / dt) * 0.6;
      d.lx = e.clientX; d.lt = e.timeStamp;
      ring.current.hold(d.from + dx / unit);
    },
    onPointerUp: up,
    onPointerCancel: up,
    onClickCapture: (e) => { if (dragged.current) { e.stopPropagation(); dragged.current = false; } },
    onFocus: (e) => { if (e.target.matches(":focus-visible")) setKeyFocus(true); },
    onBlur: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setKeyFocus(false); },
    style: geo ? { "--w": `${geo.w}px`, "--h": `${geo.h}px`, "--R": `${geo.R}px`, "--p": `${Math.max(1300, geo.w * 2.9)}px` } : undefined,
  };

  return { calm, geo, front, ring, cards, ringEl, floorEl, stageProps, keyFocus, byUser, userStep, userPick, autoStep, rush };
}

/* چرخش خودکار؛ حین کشیدن یا در تب پنهان صبر می‌کند */
export function useAutoStep(on, orbit) {
  useEffect(() => {
    if (!on) return;
    let t;
    const arm = () => { t = setTimeout(() => { if (document.hidden || orbit.ring.current.state.held) arm(); else orbit.autoStep(); }, STEP_MS); };
    arm();
    return () => clearTimeout(t);
  }, [on, orbit.front]);
}

/* ویدئو فقط وقتی حلقه روی یک قاب مانده بار می‌شود (نه برای هر قابی که از جلو رد می‌شود) */
export function useFrontVideo({ front, slots, leaving = false, paused, setMuted }) {
  const [vid, setVid] = useState(null);
  const [live, setLive] = useState(null);
  const video = useRef(null), pausedRef = useRef(paused);
  pausedRef.current = paused;
  useEffect(() => {
    if (leaving) return;
    setLive(null); setVid(null);
    const t = setTimeout(() => setVid(front), 320);
    return () => clearTimeout(t);
  }, [front, slots, leaving]);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (paused) v.pause(); else v.play?.().catch(() => {});
  }, [paused, vid]);
  // مرورگری که پخش با صدا را رد کند: بی‌صدا ادامه می‌دهد
  const onCanPlay = () => {
    const v = video.current;
    if (!v || pausedRef.current || !v.paused) return;
    v.play().catch(() => { v.muted = true; setMuted(true); v.play().catch(() => {}); });
  };
  return { vid, live, setLive, video, onCanPlay };
}

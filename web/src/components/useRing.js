import { useEffect, useRef, useState } from "react";

/* موتور حلقهٔ سه‌بعدی: جای حلقه یک عدد است (بر حسب قاب) که با فنر به هدف می‌رسد.
   استایل‌ها مستقیم روی DOM نوشته می‌شوند تا حین حرکت React دوباره رندر نکند؛
   حلقهٔ انیمیشن وقتی همه‌چیز آرام است یا تب پنهان است می‌ایستد. */
const SPRING = { k: 46, c: 12.5 };          // نرم، با کمی رد شدن از هدف
export const wrap = (d, m) => ((((d + m / 2) % m) + m) % m) - m / 2;

export function useRing({ slots, calm, draw }) {
  const s = useRef({ pos: 0, vel: 0, target: 0, mx: 0, my: 0, tx: 0, ty: 0, held: false, raf: 0, last: 0, front: 0 });
  const drawRef = useRef(draw); drawRef.current = draw;
  const [front, setFront] = useState(0);

  const frame = (now) => {
    const st = s.current;
    st.raf = 0;
    let dt = Math.min(0.05, (now - (st.last || now)) / 1000 || 0.016);
    st.last = now;
    while (dt > 0 && !st.held) {
      const h = Math.min(dt, 1 / 120);
      st.vel += (SPRING.k * (st.target - st.pos) - SPRING.c * st.vel) * h;
      st.pos += st.vel * h;
      dt -= h;
    }
    st.tx += (st.mx - st.tx) * 0.07;
    st.ty += (st.my - st.ty) * 0.07;
    drawRef.current(st);
    if (slots) {
      const f = ((Math.round(st.pos) % slots) + slots) % slots;
      if (f !== st.front) { st.front = f; setFront(f); }
    }
    const still = !st.held && Math.abs(st.target - st.pos) < 0.0006 && Math.abs(st.vel) < 0.004
      && Math.abs(st.mx - st.tx) < 0.002 && Math.abs(st.my - st.ty) < 0.002;
    if (!still) wake(); else st.last = 0;
  };
  const wake = () => { const st = s.current; if (!st.raf) st.raf = requestAnimationFrame(frame); };

  useEffect(() => { wake(); return () => { cancelAnimationFrame(s.current.raf); s.current.raf = 0; }; }, [slots]);

  const api = useRef(null);
  api.current = {
    state: s.current,
    wake,
    to(target) { const st = s.current; st.target = target; if (calm) { st.pos = target; st.vel = 0; } wake(); },
    step(k) { this.to(Math.round(s.current.target) + k); },
    toSlot(i) { const st = s.current; this.to(Math.round(st.pos) + Math.round(wrap(i - Math.round(st.pos), slots))); },
    spinIn(from, to = 0) { const st = s.current; if (!calm) { st.pos = from; st.vel = 0; } this.to(to); },
    hold(pos) { const st = s.current; st.held = true; st.pos = pos; wake(); },
    release(vel) { const st = s.current; st.held = false; st.vel = vel; this.to(Math.round(st.pos + vel * 0.22)); },
    look(x, y) { if (calm) return; s.current.mx = x; s.current.my = y; wake(); },
  };
  return [front, api];
}

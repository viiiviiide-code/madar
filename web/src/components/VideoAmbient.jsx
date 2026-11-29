import React, { useEffect, useRef } from "react";

/* «حالت محیطی» دور قاب ویدئو: رنگ‌ها از خودِ فریم‌های در حال پخش گرفته می‌شوند.
   هر ~۹۰ میلی‌ثانیه فریم فعلی روی یک بوم خیلی کوچک کشیده می‌شود (با ترکیب نیمه‌شفاف
   روی فریم قبلی، تا تغییر رنگ‌ها نرم باشد)؛ CSS آن را بزرگ و محو می‌کند.
   - وقتی ویدئو متوقف است، آخرین فریم می‌ماند و حلقه متوقف می‌شود (هزینه‌ای ندارد)
   - با prefers-reduced-motion هر یک ثانیه یک بار به‌روز می‌شود
   فقط پیکسل‌ها کشیده می‌شوند و هیچ‌وقت خوانده نمی‌شوند، پس ویدئوی هر دامنه‌ای کار می‌کند. */
export default function VideoAmbient({ stageRef, src }) {
  const cv = useRef(null);

  useEffect(() => {
    const canvas = cv.current;
    const stage = stageRef.current;
    const vid = stage && stage.querySelector("video");
    if (!canvas || !vid) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    canvas.classList.remove("ready");
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const reduce = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const step = reduce ? 1000 : 90;
    let raf = 0, last = 0, dead = false;

    const draw = (mix) => {
      if (vid.readyState < 2 || !vid.videoWidth) return;
      try {
        ctx.globalAlpha = mix;
        ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
        canvas.classList.add("ready");
      } catch { /* فریم هنوز آماده نیست */ }
    };
    const loop = (t) => {
      if (dead) return;
      if (t - last >= step) { last = t; draw(0.3); }
      raf = requestAnimationFrame(loop);
    };
    const start = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(loop); };
    const stop = () => cancelAnimationFrame(raf);
    const once = () => draw(1);

    vid.addEventListener("play", start);
    vid.addEventListener("pause", stop);
    vid.addEventListener("ended", stop);
    vid.addEventListener("loadeddata", once);
    vid.addEventListener("seeked", once);
    if (!vid.paused) start(); else once();

    return () => {
      dead = true; stop();
      vid.removeEventListener("play", start);
      vid.removeEventListener("pause", stop);
      vid.removeEventListener("ended", stop);
      vid.removeEventListener("loadeddata", once);
      vid.removeEventListener("seeked", once);
    };
  }, [src, stageRef]);

  return <canvas ref={cv} className="video-ambient" width={48} height={27} aria-hidden="true" />;
}

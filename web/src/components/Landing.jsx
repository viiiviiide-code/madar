import React, { useEffect, useRef, useState } from "react";
import SmartVideo from "./SmartVideo.jsx";
import { useOrbit, useAutoStep, useFrontVideo, useCalm } from "./useOrbit.js";
import { OrbitRing, OrbitControls, OrbitBackdrop } from "./OrbitRing.jsx";
import { api } from "../api";
import "./landing.css";

/* لندینگ «ره‌آورد»: یک صفحهٔ بدون اسکرول. آثار قاب‌هایی ایستاده روی یک مدار طلایی‌اند؛
   حلقه خودش می‌چرخد، با دست هم می‌چرخد، و قابِ جلو پخش می‌شود. */
const imgShown = (e) => { e.currentTarget.style.visibility = ""; };
const thumbFallback = (item) => (e) => {
  const el = e.currentTarget;
  if (el.getAttribute("src") !== item.thumb) el.src = item.thumb; else el.style.visibility = "hidden";
};
const labelOf = (item) => item.title;

export default function Landing({ leaving, onEnter, onSkip }) {
  const [items, setItems] = useState(null);
  const [muted, setMuted] = useState(true);
  const calm = useCalm();
  const [paused, setPaused] = useState(calm);       // «کاهش حرکت»: تا کاربر نخواهد چیزی نمی‌چرخد و پخش نمی‌شود
  const [said, setSaid] = useState("");
  const [origin, setOrigin] = useState(null);
  const forced = useRef(new URLSearchParams(window.location.search).get("intro") === "1");
  const go = useRef(null);

  const n = items?.length || 0;
  const slots = n ? (n >= 8 ? n : n * Math.ceil(8 / n)) : 0;       // حلقه همیشه پر دیده می‌شود
  const orbit = useOrbit({ n, slots, leaving });
  const { front, byUser, userStep } = orbit;
  const cur = n ? items[front % n] : null;
  const { vid, live, setLive, video, onCanPlay } = useFrontVideo({ front, slots, leaving, paused, setMuted });

  useEffect(() => {
    let dead = false;
    const giveUp = setTimeout(() => !dead && setItems((x) => x || []), 3500);
    api.publicLanding()
      .then((r) => { if (dead) return; if (r.enabled === false && !forced.current) onSkip(); else setItems(r.items || []); })
      .catch(() => !dead && setItems([]));
    return () => { dead = true; clearTimeout(giveUp); };
  }, []);

  // چرخش خودکار؛ وقتی کسی با صدا تماشا می‌کند تا پایان همان ویدئو صبر می‌کند
  const auto = n > 1 && muted && !paused && !leaving && !orbit.keyFocus;
  useAutoStep(auto, orbit);

  // تغییرِ خواستهٔ کاربر برای صفحه‌خوان گفته می‌شود
  useEffect(() => { if (byUser.current && cur) setSaid(`${cur.title}، ${cur.project}`); }, [front]);

  useEffect(() => {
    const onKey = (e) => {
      if (leaving) return;
      if (e.key === "Enter" && e.target === document.body && !e.repeat) go.current?.click();
      else if (n > 1 && e.key === "ArrowLeft") userStep(1);
      else if (n > 1 && e.key === "ArrowRight") userStep(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [n, leaving]);

  const enter = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    setOrigin({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    setMuted(true);
    if (n > 1) orbit.rush(3);                         // حلقه شتاب می‌گیرد و صحنه باز می‌شود
    onEnter();
  };
  const magnet = (e) => {
    if (calm || e.pointerType !== "mouse") return;
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty("--mx", `${((e.clientX - r.left) / r.width - 0.5) * 10}px`);
    e.currentTarget.style.setProperty("--my", `${((e.clientY - r.top) / r.height - 0.5) * 8}px`);
    e.currentTarget.style.setProperty("--sx", `${((e.clientX - r.left) / r.width) * 100}%`);
  };
  const unmagnet = (e) => { e.currentTarget.style.setProperty("--mx", "0px"); e.currentTarget.style.setProperty("--my", "0px"); };

  return (
    <div className={`lp ${leaving ? "leaving" : ""}`} style={origin ? { "--ox": `${origin.x}px`, "--oy": `${origin.y}px` } : undefined}>
      <OrbitBackdrop src={cur?.thumb} />

      <main className="lp-body">
        <header className="lp-head">
          <h1>ره‌آورد</h1>
          <p><i aria-hidden="true" /><span>روایت تولیدات و آثار</span><i aria-hidden="true" /></p>
        </header>

        <section {...orbit.stageProps} className={`lp-stage ${n > 1 ? "grab" : ""}`} aria-roledescription="carousel" aria-label="گزیدهٔ آثار">
          <OrbitRing orbit={orbit} items={items || []} slots={slots} labelOf={labelOf}>
            {(item, i, { isFront, near }) => (
              <>
                {near && <span className="lp-blur" style={{ backgroundImage: `url("${item.thumb}")` }} />}
                <img src={near ? item.poster : item.thumb} alt="" draggable="false" onLoad={imgShown} onError={thumbFallback(item)} />
                {i === vid && (leaving || isFront) && (
                  <SmartVideo ref={video} className={`lp-video ${live === i ? "on" : ""}`} src={item.url} muted={muted} loop={muted}
                    autoPlay={!paused} playsInline preload="auto" onCanPlay={onCanPlay} onPlaying={() => setLive(i)} onEnded={() => userStep(1)} />
                )}
              </>
            )}
          </OrbitRing>

          {/* بدون ویدئوی انتخاب‌شده (یا تا رسیدن فهرست): فقط مدارها */}
          {!n && (
            <div className="lp-armillary" aria-hidden="true"><i /><i /><i /><b /></div>
          )}
        </section>

        <footer className={`lp-foot ${n ? "" : "bare"}`}>
          <div className="lp-caption">
            {cur && <p key={cur.url}><b>{cur.title}</b><span>{cur.project}</span></p>}
          </div>
          <span className="lp-sr" aria-live="polite">{said}</span>

          <button ref={go} type="button" className="lp-enter" onClick={enter} onPointerMove={magnet} onPointerLeave={unmagnet}>
            <span>ورود به آثار</span>
          </button>

          <div className="lp-nav">
            <OrbitControls orbit={orbit} items={items || []} slots={slots} labelOf={labelOf} auto={auto}
              paused={paused} setPaused={setPaused} muted={muted} setMuted={setMuted} />
          </div>
        </footer>
      </main>
    </div>
  );
}

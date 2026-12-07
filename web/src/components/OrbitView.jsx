import React, { useState } from "react";
import SmartVideo, { teaserSrc } from "./SmartVideo.jsx";
import { ThumbImg } from "./Lazy.jsx";
import { gradFor } from "./ProjectPage.jsx";
import { thumbOf } from "../thumbs";
import { toFa } from "../jalali";
import { useOrbit, useAutoStep, useFrontVideo, useCalm } from "./useOrbit.js";
import { OrbitRing, OrbitControls, OrbitBackdrop } from "./OrbitRing.jsx";
import "./landing.css";
import "./orbit.css";

/* نمای «مدار» صفحهٔ تمپلیت: فعالیت‌ها کارت‌هایی روی همان مدار سه‌بعدی لندینگ‌اند،
   عنوان هر فعالیت روی کارت خودش؛ تیزر کارتِ جلو پخش می‌شود. */
const labelOf = (p) => p.title;
const imageOf = (p) => p.teaser_url || p.cover_url || null;

function Cover({ p, near }) {
  const [noFrame, setNoFrame] = useState(false);      // فریم تیزر در دسترس نبود → کاور اثر
  const [broken, setBroken] = useState("");            // هیچ تصویری نرسید → فقط زمینهٔ رنگی، نه آیکن شکسته
  const url = noFrame ? p.cover_url : imageOf(p);
  if (!url || broken === url) return null;
  return <ThumbImg key={url} className="orb-img" url={url} w={near ? 1280 : 480} alt="" decoding="async" draggable="false"
    onFail={() => { if (url === p.teaser_url && p.cover_url) setNoFrame(true); else setBroken(url); }} />;
}

// آخرین فعالیتی که از روی مدار باز شده؛ بعد از «بازگشت» همان جلو است
const LAST = "rahavard_ring_at";
const lastIndex = (items) => {
  try { return Math.max(0, items.findIndex((p) => String(p.id) === sessionStorage.getItem(LAST))); } catch { return 0; }
};

export default function OrbitView({ items, rangeText, onOpen, canEdit, onEdit, autoplay }) {
  const n = items.length;
  const slots = n < 2 ? n : n >= 8 ? n : n * Math.ceil(8 / n);     // یک فعالیت تکرار نمی‌شود
  const calm = useCalm();
  const [paused, setPaused] = useState(calm || !autoplay);
  const [muted, setMuted] = useState(true);
  const [hover, setHover] = useState(false);
  const [start] = useState(() => lastIndex(items));
  const orbit = useOrbit({ n, slots, fit: 0.44, start });
  const open = (p) => { try { sessionStorage.setItem(LAST, String(p.id)); } catch {} onOpen(p.id); };
  const { front, userStep } = orbit;
  const cur = n ? items[front % n] : null;
  const { vid, live, setLive, video, onCanPlay } = useFrontVideo({ front, slots, paused, setMuted });

  // موس روی یک کارت: چرخش صبر می‌کند تا خوانده شود
  const auto = n > 1 && muted && !paused && !hover && !orbit.keyFocus;
  useAutoStep(auto, orbit);

  const onKeyDown = (e) => {
    if (n < 2 || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    userStep(e.key === "ArrowLeft" ? 1 : -1);
  };
  const back = cur && imageOf(cur);

  return (
    <div className="hs-orbit" onKeyDown={onKeyDown}>
      <OrbitBackdrop src={back ? thumbOf(back, 480) || back : ""} />

      <section {...orbit.stageProps} className={`lp-stage ${n > 1 ? "grab" : ""}`} aria-roledescription="carousel" aria-label="فعالیت‌ها"
        onPointerOver={(e) => { if (e.pointerType === "mouse") setHover(!!e.target.closest(".lp-card")); }}
        onPointerLeave={() => setHover(false)}>
        <OrbitRing orbit={orbit} items={items} slots={slots} labelOf={labelOf} onOpen={open}>
          {(p, i, { isFront, near }) => (
            <>
              <span className="orb-ph" style={{ background: gradFor(p.id) }} />
              <Cover p={p} near={near} />
              {i === vid && isFront && p.teaser_url && (
                <SmartVideo ref={video} className={`lp-video ${live === i ? "on" : ""}`} src={teaserSrc(p)} muted={muted} loop
                  autoPlay={!paused} playsInline preload="auto" onCanPlay={onCanPlay} onPlaying={() => setLive(i)} />
              )}
              {p.logo_url && <img className="orb-logo" src={p.logo_url} alt="" draggable="false" onError={(e) => { e.currentTarget.hidden = true; }} />}
              <span className="orb-title">
                <b>{p.title}</b>
                <em>{rangeText(p)}، {toFa(p.worksCount || 0)} اثر</em>
              </span>
            </>
          )}
        </OrbitRing>
      </section>

      <div className="lp-foot">
        <div className="lp-caption">
          {cur?.sub ? <p key={cur.id}><span>{cur.sub}</span></p> : null}
        </div>
        <button type="button" className="lp-enter" onClick={() => cur && open(cur)}>ورود به فعالیت</button>
        <div className="lp-nav">
          <OrbitControls orbit={orbit} items={items} slots={slots} labelOf={labelOf} auto={auto}
            paused={paused} setPaused={setPaused} muted={muted} setMuted={setMuted} />
        </div>
      </div>

      {cur && canEdit(cur) && (
        <button className="hs-edit" onClick={() => onEdit(cur.id)} title="ویرایش فعالیت">ویرایش «{cur.title}»</button>
      )}
    </div>
  );
}

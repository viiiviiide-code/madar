import React, { useState } from "react";
import Landing from "./Landing.jsx";

/* صفحهٔ نخست پیش از خود سامانه: در اولین باز شدن آدرس اصلی در هر نشست.
   لینک مستقیم (فعالیت، اثر، اشتراک) و اپ ویندوز (که لودینگ خودش را دارد) از آن رد می‌شوند.
   ?intro=1 همیشه نشانش می‌دهد (برای ارائه و پیش‌نمایش). */
const SEEN = "rahavard_entered";
function shouldShow() {
  const qs = new URLSearchParams(window.location.search);
  if (qs.get("intro") === "1") return true;
  if ((qs.get("v") || "home") !== "home") return false;
  try { if (localStorage.getItem("rahavard_desktop") === "1" || sessionStorage.getItem(SEEN)) return false; } catch {}
  return true;
}

export default function LandingGate({ children }) {
  const [stage, setStage] = useState(() => (shouldShow() ? "landing" : "done"));
  const enter = (instant) => {
    try { sessionStorage.setItem(SEEN, "1"); } catch {}
    const url = new URL(window.location.href);
    if (url.searchParams.has("intro")) { url.searchParams.delete("intro"); window.history.replaceState(null, "", url); }
    if (instant) { setStage("done"); return; }
    setStage("leaving");                       // سامانه زیر صفحه بالا می‌آید و دایره از روی دکمه باز می‌شود
    setTimeout(() => setStage("done"), 1150);
  };
  // جای دو فرزند ثابت است تا سامانه هنگام برداشته‌شدن لندینگ دوباره ساخته نشود
  return (
    <>
      {stage !== "landing" && children}
      {stage !== "done" && <Landing leaving={stage === "leaving"} onEnter={() => enter(false)} onSkip={() => enter(true)} />}
    </>
  );
}

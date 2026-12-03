const root = document.querySelector(".sp");
function out() {
  const r = document.querySelector(".mark").getBoundingClientRect();
  root.style.setProperty("--ox", `${r.left + r.width / 2}px`);
  root.style.setProperty("--oy", `${r.top + r.height / 2}px`);
  root.classList.add("out");
}
if (window.madar) {
  madar.on("splash", (s) => { if (s === "out") out(); });
} else {
  // پیش‌نمایش در مرورگر: سامانه زیرش است؛ بعد از باز شدن، با کلیک دوباره از اول
  const under = document.createElement("iframe");
  under.className = "under";
  under.src = "/?v=project&id=48";
  under.title = "پیش‌نمایش سامانه";
  const ready = new Promise((ok) => { under.onload = ok; setTimeout(ok, 8000); });
  document.body.prepend(under);
  Promise.all([ready, new Promise((ok) => setTimeout(ok, 3400))]).then(() => { out(); setTimeout(after, 1400); });
  function after() {
    const again = document.createElement("button");
    again.textContent = "پخش دوباره";
    again.className = "again";
    again.onclick = () => location.reload();
    document.body.appendChild(again);
    root.remove();
  }
}

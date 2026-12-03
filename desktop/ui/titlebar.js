const buttons = [...document.querySelectorAll(".mbtn")];
const apply = (s) => {
  if (!s) return;
  document.documentElement.dataset.theme = s.theme;
  document.getElementById("title").textContent = s.title || "";
  for (const b of buttons) {
    b.classList.toggle("on", s.open === b.dataset.menu);
    b.setAttribute("aria-expanded", s.open === b.dataset.menu);
  }
};
const toggle = (b, hover) => madar.invoke("menu-toggle", { which: b.dataset.menu, x: Math.round(b.getBoundingClientRect().left), hover });
for (const b of buttons) {
  b.onclick = () => toggle(b, false);
  b.onmouseenter = () => toggle(b, true);          // با منوی باز، رفتن روی دکمهٔ کناری همان را باز می‌کند
}
document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".mbtn")) madar.invoke("menu-close"); });
madar.on("chrome", apply);
madar.invoke("chrome-state").then(apply);

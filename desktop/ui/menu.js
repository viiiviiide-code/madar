const ICONS = {
  refresh: "M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  swap: "M4 8h13l-3.5-3.5M20 16H7l3.5 3.5",
  power: "M12 3v9M6.6 6.6a8 8 0 1 0 10.8 0",
  full: "M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3",
  reload: "M3 12a9 9 0 1 0 2.64-6.36L3 8M3 3v5h5",
  plus: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5M8 11h6M11 8v6",
  minus: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5M8 11h6",
  one: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5",
  code: "M9 8l-4 4 4 4M15 8l4 4-4 4",
};
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
function icon(name) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg"), path = document.createElementNS(NS, "path");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "16"); svg.setAttribute("height", "16");
  path.setAttribute("d", ICONS[name] || ""); svg.appendChild(path);
  return svg;
}
function render(m) {
  document.body.querySelectorAll(".menu").forEach((n) => n.remove());
  if (!m) return;
  document.documentElement.dataset.theme = m.theme;
  const menu = el("div", "menu");
  menu.setAttribute("role", "menu");
  for (const it of m.items) {
    if (it === "-") { menu.appendChild(el("hr")); continue; }
    const b = el("button");
    b.setAttribute("role", "menuitem");
    b.append(icon(it.icon), el("span", "label", it.label), el("kbd", "", it.key || ""));
    b.onclick = () => madar.invoke("menu-run", it.id);
    menu.appendChild(b);
  }
  menu.style.left = `${Math.max(6, Math.min(m.x, window.innerWidth - 270))}px`;
  document.body.appendChild(menu);
}
document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".menu")) madar.invoke("menu-close"); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { madar.invoke("menu-close"); return; }
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const all = [...document.querySelectorAll(".menu button")];
  if (!all.length) return;
  const i = all.indexOf(document.activeElement), d = e.key === "ArrowDown" ? 1 : -1;
  all[i < 0 ? (d > 0 ? 0 : all.length - 1) : (i + d + all.length) % all.length].focus();
  e.preventDefault();
});
madar.on("menu", render);

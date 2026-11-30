const FA = "۰۱۲۳۴۵۶۷۸۹";
const fa = (v) => String(v).replace(/\d/g, (d) => FA[d]);
const $ = (id) => document.getElementById(id);
const show = (id, on = true) => $(id).classList.toggle("hidden", !on);
function size(b) {
  if (b >= 1e9) return fa((b / 1e9).toFixed(1)) + " گیگابایت";
  if (b >= 1e6) return fa(Math.round(b / 1e6)) + " مگابایت";
  return fa(Math.max(1, Math.round(b / 1e3))) + " کیلوبایت";
}
function dur(sec) {
  if (!isFinite(sec) || sec <= 0) return "—";
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${fa(h)} ساعت و ${fa(m)} دقیقه` : m ? `${fa(m)} دقیقه` : "کمتر از یک دقیقه";
}
function when(iso) {
  if (!iso) return "هنوز نه";
  try { return fa(new Date(iso).toLocaleString("fa-IR-u-nu-latn", { dateStyle: "medium", timeStyle: "short" })); } catch { return iso; }
}

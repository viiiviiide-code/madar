/* نام فایل‌ها برای تطبیق اثرهای اکسل با فایل‌های آپلودشده.
   «norm» نام را برای مقایسه یکدست می‌کند: بدون مسیر و پسوندِ رسانه، یای/کاف عربی و فارسی یکی،
   رقم فارسی/عربی → لاتین، بدون نیم‌فاصله و اعراب، حروف کوچک، و فاصله/_/-/. همه یک فاصله. */

const MEDIA_EXT = /\.(mp4|webm|mov|mkv|avi|m4v|ogv|mp3|wav|ogg|oga|m4a|aac|flac|opus|jpe?g|png|gif|webp|bmp|svg|avif|tiff?|heic)$/i;

function norm(name) {
  let s = String(name == null ? "" : name).trim().replace(/^.*[\\/]/, "");
  s = s.replace(MEDIA_EXT, "");
  s = s.normalize("NFKC");
  s = s.replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/ۀ/g, "ه").replace(/[أإٱ]/g, "ا");
  s = s.replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
       .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660));
  s = s.replace(/[\u200c\u200d\u200e\u200f\u0640\u064b-\u065f\u0670]/g, "");
  s = s.toLowerCase();
  s = s.replace(/[\s_\-.،,;:()\[\]{}"'«»]+/g, " ").trim();
  return s;
}

/* ستون «نام فایل» اکسل: چند نام با | یا خط جدید جدا می‌شوند (اثری با چند فایل) */
function splitNames(raw) {
  return String(raw == null ? "" : raw).split(/[|\n\r]+/).map((s) => s.trim()).filter(Boolean);
}

/* شباهت دو نام (۰ تا ۱): ضریب Dice روی جفت‌حرف‌ها — فقط برای «پیشنهاد»، هرگز اتصال خودکار نمی‌سازد */
function similarity(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const grams = (s) => {
    const m = new Map();
    for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); }
    return m;
  };
  const gx = grams(x), gy = grams(y);
  let inter = 0, nx = 0, ny = 0;
  gx.forEach((c, g) => { nx += c; if (gy.has(g)) inter += Math.min(c, gy.get(g)); });
  gy.forEach((c) => { ny += c; });
  return nx + ny ? (2 * inter) / (nx + ny) : 0;
}

module.exports = { norm, splitNames, similarity };

/* صف سراسری بارگذاری
   ---------------------------------------------------------------------------
   بارگذاری‌ها بیرون از صفحه‌ها نگه داشته می‌شوند، پس رفتن به صفحهٔ دیگر
   (داخل اپ) آن‌ها را قطع نمی‌کند. فایل‌ها یکی‌یکی و به ترتیب فرستاده می‌شوند.

   هر بارگذاری یک «مقصد» (target) دارد که می‌گوید نتیجه کجا برود:
     - key      : شناسهٔ مقصد، مثل "workedit:12"
     - label    : متنی که در پنل صف نشان داده می‌شود
     - view     : صفحه‌ای که با کلیک روی مقصد باز می‌شود (اختیاری)
     - makeItem : (file, url) => آیتمی که به مقصد اضافه می‌شود
     - deliver  : async (item) => یادداشت. همیشه اجرا می‌شود (مثلاً ذخیره روی سرور)
     - fallback : (item) => یادداشت. وقتی صفحهٔ مقصد باز نیست اجرا می‌شود
                  (مثلاً افزودن به پیش‌نویسِ ذخیره‌شده در localStorage)
   صفحه‌ای که باز است با registerTarget(key, fn) نتیجه را مستقیم در state خودش
   می‌گیرد؛ اگر fn مقدار false برگرداند یعنی هنوز آماده نیست و fallback اجرا می‌شود.
*/
import { useSyncExternalStore } from "react";
import { api } from "./api";

const MAX_AUTO_RETRY = 2;          // تلاش خودکار دوباره پس از قطع شبکه
const RETRY_DELAY_MS = 3000;
const MAX_BYTES = 200 * 1024 * 1024; // همان سقف multer در server.js
// نگهبان گیر کردن: اگر ارسال این‌قدر بی‌حرکت بماند، یا بعد از ۱۰۰٪ جوابی نیاید، درخواست
// قطع و دوباره فرستاده می‌شود تا یک فایلِ گیرکرده کل صف را نگه ندارد.
const STALL_SENDING_MS = 60 * 1000;
const STALL_WAITING_MS = 5 * 60 * 1000;

let tasks = [];
let seq = 0;
let running = false;
const subs = new Set();
const handlers = new Map();        // target key -> fn(item)
const controllers = new Map();     // task id -> AbortController

function emit() {
  tasks = [...tasks];
  subs.forEach((fn) => fn());
}
function patch(id, p) {
  const t = tasks.find((x) => x.id === id);
  if (!t) return;
  Object.assign(t, p);
  emit();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function subscribe(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}
const snapshot = () => tasks;

export const isActive = (t) => t.status === "queued" || t.status === "uploading";

/* همهٔ آیتم‌های صف، یا فقط آیتم‌های یک مقصد */
export function useUploads(targetKey) {
  const all = useSyncExternalStore(subscribe, snapshot);
  return targetKey ? all.filter((t) => t.target.key === targetKey) : all;
}

/* خلاصهٔ پیشرفت برای نوار پیشرفت داخل صفحه‌ها */
export function summarize(list) {
  const active = list.filter(isActive);
  if (!active.length) return null;
  const cur = active.find((t) => t.status === "uploading") || active[0];
  return { n: active.length, name: cur.name, pct: cur.status === "uploading" ? cur.pct : 0, uploading: cur.status === "uploading" };
}

export function registerTarget(key, fn) {
  handlers.set(key, fn);
  return () => { if (handlers.get(key) === fn) handlers.delete(key); };
}

export function enqueue(files, target) {
  const list = Array.from(files || []);
  for (const file of list) {
    const tooBig = file.size > MAX_BYTES;
    tasks.push({
      id: ++seq, file: tooBig ? null : file, name: file.name, size: file.size,
      target, status: tooBig ? "error" : "queued", pct: 0, url: null,
      error: tooBig ? "حجم فایل بیشتر از ۲۰۰ مگابایت است" : "", note: "", tries: 0,
    });
  }
  emit();
  pump();
  return list.length;
}

export function cancel(id) {
  const t = tasks.find((x) => x.id === id);
  if (!t || !isActive(t)) return;
  controllers.get(id)?.abort();
  patch(id, { status: "canceled", file: null });
}

/* لغو همهٔ بارگذاری‌های در جریانِ یک مقصد (مثلاً با «انصراف» فرم) */
export function cancelTarget(key) {
  tasks.filter((t) => t.target.key === key && isActive(t)).forEach((t) => cancel(t.id));
}

export function retry(id) {
  const t = tasks.find((x) => x.id === id);
  if (!t || t.status !== "error" || !t.file) return;
  patch(id, { status: "queued", pct: 0, error: "", tries: 0 });
  pump();
}

export function remove(id) {
  const t = tasks.find((x) => x.id === id);
  if (!t || isActive(t)) return;
  tasks = tasks.filter((x) => x.id !== id);
  emit();
}

export function clearFinished() {
  tasks = tasks.filter((t) => isActive(t) || t.status === "error");
  emit();
}

export const hasActiveUploads = () => tasks.some(isActive);

async function deliverResult(t, item) {
  const { target } = t;
  let note = "";
  if (target.deliver) {
    note = (await target.deliver(item)) || "";
    handlers.get(target.key)?.(item);
  } else {
    const h = handlers.get(target.key);
    const took = h ? h(item) !== false : false;
    if (!took && target.fallback) note = (await target.fallback(item)) || "";
    else if (took) note = target.mountedNote || "";
  }
  return note;
}

async function runOne(t) {
  const ctrl = new AbortController();
  controllers.set(t.id, ctrl);
  patch(t.id, { status: "uploading", pct: 0 });
  let lastMove = Date.now(), sentAt = 0, stalled = false;
  const watch = setInterval(() => {
    const now = Date.now();
    const stuck = sentAt ? now - sentAt > STALL_WAITING_MS : now - lastMove > STALL_SENDING_MS;
    if (stuck && t.status === "uploading") { stalled = true; ctrl.abort(); }
  }, 5000);
  try {
    const { url } = await api.uploadWithProgress(t.file, (pct) => {
      lastMove = Date.now();
      if (pct >= 100 && !sentAt) sentAt = lastMove;
      if (t.status === "uploading" && pct !== t.pct) patch(t.id, { pct });
    }, ctrl.signal);
    if (t.status !== "uploading") return;            // در این فاصله لغو شد
    if (!url) throw new Error("پاسخ سرور نامعتبر بود");
    const item = t.target.makeItem ? t.target.makeItem(t.file, url) : { url };
    let note = "";
    try { note = await deliverResult(t, item); }
    catch (e) { note = "فایل بارگذاری شد ولی ثبت آن انجام نشد: " + (e?.message || ""); }
    patch(t.id, { status: "done", pct: 100, url, note, file: null });
  } catch (e) {
    if (t.status !== "uploading") return;            // لغوشده
    if ((e?.network || stalled) && t.tries < MAX_AUTO_RETRY) {
      patch(t.id, { status: "queued", tries: t.tries + 1, pct: 0, error: stalled ? "ارسال متوقف شده بود؛ تلاش دوباره…" : "قطع ارتباط؛ تلاش دوباره…" });
      await sleep(RETRY_DELAY_MS);
      return;
    }
    patch(t.id, { status: "error", error: stalled ? "ارسال این فایل متوقف شد؛ «تلاش دوباره» را بزنید" : (e?.message || "خطا در بارگذاری") });
  } finally {
    clearInterval(watch);
    controllers.delete(t.id);
  }
}

async function pump() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const next = tasks.find((t) => t.status === "queued");
      if (!next) break;
      await runOne(next);
    }
  } finally {
    running = false;
  }
}

/* اگر کاربر صفحه را رفرش کند یا ببندد، بارگذاری واقعاً قطع می‌شود؛ پس هشدار بده */
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (e) => {
    if (!hasActiveUploads()) return;
    e.preventDefault();
    e.returnValue = "";
  });
}

/* ---------- کمک‌کننده‌های پیش‌نویس (localStorage) ---------- */
const readJSON = (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };
const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

/* افزودن فایل به پیش‌نویس ویرایش یک اثر، وقتی صفحهٔ آن اثر باز نیست */
export async function appendToWorkEditDraft(workId, item) {
  const key = `madar_draft_workedit_${workId}`;
  let draft = readJSON(key);
  if (!draft) {
    const w = await api.work(workId);
    if (!w || !w.id) throw new Error("اثر پیدا نشد");
    draft = {
      ...w,
      keywords: Array.isArray(w.keywords) ? w.keywords : [],
      platformViews: Array.isArray(w.platformViews) ? w.platformViews : [],
      totalViews: Number(w.totalViews) || 0,
      tv: Array.isArray(w.tv) ? w.tv : [],
    };
  }
  draft.media = [...(draft.media || []), item];
  writeJSON(key, draft);
}

/* افزودن فایل به پیش‌نویس «اثر جدید» یک فعالیت، وقتی فرم بسته است */
export function appendToNewWorkDraft(projectId, item) {
  const key = `madar_draft_work_${projectId}`;
  const draft = readJSON(key) || {};
  draft.mediaList = [...(draft.mediaList || []), item];
  writeJSON(key, draft);
}

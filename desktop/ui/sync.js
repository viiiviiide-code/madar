const first = new URLSearchParams(location.search).get("first") === "1";
let plan = null, running = false;
const clean = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

async function check() {
  $("err").textContent = ""; show("retry", false); show("run", false); show("progress", false);
  $("status").textContent = "در حال بررسی تغییرات سایت…";
  const st = await madar.invoke("state");
  if (st.cfg) {
    $("who").textContent = `حساب: ${st.cfg.user ? st.cfg.user.username : "—"}، آخرین به‌روزرسانی: ${when(st.cfg.syncedAt)}`;
    $("quality").value = st.cfg.quality;
  }
  try {
    plan = await madar.invoke("check");
    if (plan.upToDate) {
      $("status").innerHTML = `<span class="ok">همه‌چیز به‌روز است.</span> ${fa(plan.totalFiles)} فایل، ${size(plan.totalBytes)}.`;
      setClose(st.running);
      return;
    }
    const parts = [];
    if (plan.todoFiles) parts.push(`${fa(plan.todoFiles)} فایل جدید یا تغییرکرده (${size(plan.bytes)})`);
    if (plan.staleFiles) parts.push(`${fa(plan.staleFiles)} فایل که دیگر لازم نیست پاک می‌شود`);
    if (plan.dbChanged) parts.push("اطلاعات آثار و فعالیت‌ها");
    $("status").textContent = "آپدیت موجود است: " + parts.join("، ") + ".";
    show("run");
    if (first) run();
  } catch (e) {
    $("status").textContent = "سایت در دسترس نیست.";
    $("err").textContent = clean(e);
    show("retry");
  }
}

async function run() {
  if (running) return;
  running = true;
  show("run", false); show("retry", false); show("cancel"); show("progress");
  $("close").disabled = true; $("quality").disabled = true;
  $("status").textContent = "در حال دانلود…";
  try {
    const r = await madar.invoke("run-sync");
    if (r.canceled) { $("status").textContent = "متوقف شد. دفعهٔ بعد از همان‌جا ادامه می‌دهد."; show("retry"); }
    else if (r.failed) { $("status").textContent = `${fa(r.failed.length)} فایل دانلود نشد؛ اطلاعات قبلی دست نخورد.`; show("retry"); }
    else {
      $("status").innerHTML = `<span class="ok">به‌روزرسانی کامل شد.</span>`;
      $("fill").style.width = "100%";
      const st = await madar.invoke("state");
      setClose(st.running);
    }
  } catch (e) {
    $("status").textContent = "به‌روزرسانی انجام نشد.";
    $("err").textContent = clean(e);
    show("retry");
  } finally {
    running = false;
    show("cancel", false);
    $("close").disabled = false; $("quality").disabled = false;
  }
}

// before the archive is open, the last step is opening it — the main button
function setClose(running) {
  $("close").textContent = running ? "بستن" : "باز کردن آرشیو";
  $("close").classList.toggle("gold", !running);
}

madar.onProgress((p) => {
  const pct = p.bytes ? Math.min(100, (p.doneBytes / p.bytes) * 100) : (p.phase === "done" ? 100 : 0);
  $("fill").style.width = pct.toFixed(1) + "%";
  $("bytes").textContent = `${size(p.doneBytes)} از ${size(p.bytes)}`;
  $("files").textContent = `${fa(p.doneFiles)} از ${fa(p.files)}`;
  $("speed").textContent = size(p.speed) + "/ثانیه";
  $("eta").textContent = dur((p.bytes - p.doneBytes) / Math.max(1, p.speed));
  if (p.phase === "db") $("status").textContent = "در حال گرفتن اطلاعات آثار…";
  if (p.phase === "cleanup") $("status").textContent = "در حال پاک کردن فایل‌های قدیمی…";
});

$("run").onclick = run;
$("retry").onclick = check;
$("cancel").onclick = () => madar.invoke("cancel-sync");
$("close").onclick = async () => {
  const st = await madar.invoke("state");
  if (!st.running && st.hasData) await madar.invoke("open-app");
  else madar.invoke("close-ui");
};
$("quality").onchange = async () => { await madar.invoke("set-quality", $("quality").value); check(); };
check();

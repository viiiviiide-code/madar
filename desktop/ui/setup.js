let picked = null;

(async () => {
  const st = await madar.invoke("state");
  $("server").value = st.defaultServer;
  if (st.dataDir) { picked = { dir: st.dataDir, hasData: st.hasData, user: st.cfg && st.cfg.user }; render(); }
})();

function render() {
  $("dir").textContent = picked ? picked.dir : "";
  show("found", !!(picked && picked.hasData));
  if (picked && picked.hasData) $("found").textContent = `دیتا پیدا شد${picked.user ? ` (حساب ${picked.user.username})` : ""}. با «شروع» همین استفاده می‌شود.`;
  show("connect", !!(picked && !picked.hasData));
  $("go").disabled = !picked;
  $("go").textContent = picked && !picked.hasData ? "وصل شو و دانلود کن" : "شروع";
}

$("pick").onclick = async () => {
  $("err").textContent = "";
  const r = await madar.invoke("pick-folder");
  if (r) { picked = r; render(); }
};

$("go").onclick = async () => {
  $("err").textContent = "";
  $("go").disabled = true;
  try {
    if (picked.hasData) {
      await madar.invoke("use-folder", picked.dir);
      return;
    }
    const username = $("user").value.trim(), password = $("pass").value;
    if (!username || !password) throw new Error("نام کاربری و رمز را وارد کنید");
    $("go").textContent = "در حال وصل شدن…";
    await madar.invoke("connect", { dir: picked.dir, server: $("server").value, username, password, quality: $("quality").value });
    location.href = "sync.html?first=1";
  } catch (e) {
    $("err").textContent = String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
    render();
  }
};

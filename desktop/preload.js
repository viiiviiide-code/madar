// signs the site in as the Windows copy's own view-only account before any page script runs,
// so the app opens straight onto the archive (the site keeps its session in localStorage)
try {
  const arg = process.argv.find((a) => a.startsWith("--madar-session="));
  if (arg) {
    const { token, user } = JSON.parse(Buffer.from(arg.slice("--madar-session=".length), "base64").toString("utf8"));
    localStorage.setItem("madar_token", token);
    localStorage.setItem("madar_user", JSON.stringify(user));
    localStorage.setItem("madar_admin_view_mode", "0");
  }
} catch {}

/* bundle/ for the installer: the site's server code (+ its node_modules, built for this Node),
   the built site (web/dist) and node.exe that runs the server inside the app.
   Never copied: .env (the live server's secrets), the database, uploads. */
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(__dirname, "bundle");
const SKIP = new Set([".env", "madar.db", "madar.db-wal", "madar.db-shm", "uploads", "app-snapshots", "database"]);

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// 1. server
fs.cpSync(path.join(ROOT, "server"), path.join(OUT, "server"), {
  recursive: true,
  filter: (src) => !SKIP.has(path.basename(src)) && !/\.db(-wal|-shm)?$/.test(src),
});
if (fs.existsSync(path.join(OUT, "server", ".env"))) throw new Error(".env must never be bundled");
// electron-builder skips a folder named node_modules in extra resources: ship it under another
// name (afterpack.js renames it back inside the packaged app)
fs.renameSync(path.join(OUT, "server", "node_modules"), path.join(OUT, "server", "_modules"));

// 2. the site, freshly built
if (!process.argv.includes("--no-build")) execSync("npx vite build", { cwd: path.join(ROOT, "web"), stdio: "inherit" });
fs.cpSync(path.join(ROOT, "web", "dist"), path.join(OUT, "web-dist"), { recursive: true });

// 3. node.exe — the same Node the server's native module (better-sqlite3) was built for
fs.mkdirSync(path.join(OUT, "node"), { recursive: true });
fs.copyFileSync(process.execPath, path.join(OUT, "node", "node.exe"));
console.log(`bundle ready (node ${process.version}) → ${OUT}`);

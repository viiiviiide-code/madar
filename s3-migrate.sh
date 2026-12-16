#!/usr/bin/env bash
# انتقال فایل‌های قدیمی به S3 — گزینه‌ها: --check | --dry-run | --keep-local | --restore
# با همان Node‌ای اجرا می‌شود که سرور سایت با آن بالا است (better-sqlite3 برای آن ساخته شده).
set -euo pipefail
cd "$(dirname "$0")/server"

NODE_BIN=""
for pid in $(pgrep -f server.js 2>/dev/null || true); do
  exe=$(readlink "/proc/$pid/exe" 2>/dev/null || true)
  if [ "$(readlink "/proc/$pid/cwd" 2>/dev/null || true)" = "$PWD" ] && [[ "$(basename "$exe")" == node* ]]; then
    NODE_BIN=$exe
    break
  fi
done

exec nice -n 10 "${NODE_BIN:-node}" scripts/s3-migrate.js "$@"

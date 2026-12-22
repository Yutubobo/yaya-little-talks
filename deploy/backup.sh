#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
set -a
# shellcheck disable=SC1091
. ./.env
set +a
# shellcheck disable=SC1091
. ./_compose.sh

mkdir -p backups
chmod 700 backups
stamp="$(date +%Y%m%d-%H%M%S)"
file="backups/yaya_cloud_${stamp}.dump"
tmp="${file}.tmp"
trap 'rm -f "$tmp"' EXIT

compose exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -Z 6 > "$tmp"
if [ ! -s "$tmp" ]; then
  echo "备份文件为空，失败（临时文件已清理）：$file" >&2
  exit 1
fi
compose exec -T postgres pg_restore -l < "$tmp" >/dev/null
chmod 600 "$tmp"
mv "$tmp" "$file"
trap - EXIT
echo "本地备份完成：$file ($(du -h "$file" | cut -f1))"

# 可选上传阿里云 OSS；仅当 .env 设置了 YAYA_OSS_BACKUP_URI 且本机有 ossutil 时执行。
if [ -n "${YAYA_OSS_BACKUP_URI:-}" ]; then
  if command -v ossutil >/dev/null 2>&1; then
    ossutil cp "$file" "$YAYA_OSS_BACKUP_URI" >/dev/null
    echo "已上传 OSS：$YAYA_OSS_BACKUP_URI"
  else
    echo "WARN: 已设置 YAYA_OSS_BACKUP_URI 但未找到 ossutil，跳过 OSS 上传（本地备份仍在）。" >&2
  fi
fi

keep_days="${YAYA_BACKUP_KEEP_DAYS:-14}"
find backups -type f -name 'yaya_cloud_*.dump' -mtime +"$keep_days" -delete
echo "本地保留最近 ${keep_days} 天备份；恢复见 restore.sh。"

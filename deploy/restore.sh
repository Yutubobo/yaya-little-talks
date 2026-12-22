#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [ $# -lt 2 ]; then
  echo "用法：./restore.sh <dump文件> <目标数据库名>" >&2
  echo "推荐恢复到新库（如 yaya_cloud_restore_YYYYMMDD），先验证再切换连接字符串。" >&2
  exit 1
fi
dump="$1"
target="$2"
if [ ! -f "$dump" ]; then echo "找不到备份文件：$dump" >&2; exit 1; fi
if ! printf '%s' "$target" | grep -Eq '^[a-zA-Z0-9_]+$'; then echo "目标库名只能是字母/数字/下划线。" >&2; exit 1; fi
set -a
# shellcheck disable=SC1091
. ./.env
set +a
# shellcheck disable=SC1091
. ./_compose.sh
if [ "$target" = "$POSTGRES_DB" ]; then
  echo "拒绝直接恢复到正在使用的 $POSTGRES_DB；请指定新库名并验证后再切换。" >&2
  exit 1
fi

# 先校验归档可读，避免创建半恢复库；仍不能替代恢复演练。
if ! compose exec -T postgres pg_restore -l < "$dump" >/dev/null; then
  echo "备份文件无法被 pg_restore 读取，未创建目标库：$dump" >&2
  exit 1
fi

compose exec -T postgres \
  createdb -U "$POSTGRES_USER" "$target"
if ! compose exec -T postgres \
  pg_restore -U "$POSTGRES_USER" -d "$target" --no-owner --exit-on-error < "$dump"; then
  echo "恢复失败：目标库 $target 可能部分恢复；请先 dropdb -U $POSTGRES_USER $target 后重试/检查 dump（旧库未动）。" >&2
  exit 1
fi
echo "已恢复到 $target（保留 GRANT/RLS/策略；owner 归迁移账号）。请用 verify.sql（针对目标库）与业务查询核对后再切换；旧库保留。"

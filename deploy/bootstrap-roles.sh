#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "缺少 deploy/.env；请先复制 .env.example 为 .env 并填写。" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1091
. ./.env
set +a
# shellcheck disable=SC1091
. ./_compose.sh

if [ -z "${YAYA_APP_PASSWORD:-}" ] || [ -z "${YAYA_WORKER_PASSWORD:-}" ]; then
  echo "请在 deploy/.env 设置 YAYA_APP_PASSWORD 与 YAYA_WORKER_PASSWORD。" >&2
  exit 1
fi
if [ "$YAYA_APP_PASSWORD" = "$YAYA_WORKER_PASSWORD" ]; then
  echo "archive_app 与 archive_worker 必须使用不同密码。" >&2
  exit 1
fi
for value in "$YAYA_APP_PASSWORD" "$YAYA_WORKER_PASSWORD" "$POSTGRES_PASSWORD"; do
  case "$value" in
    CHANGE_ME*|"") echo "密码仍是模板占位值或为空；请用 openssl rand -base64 32 生成独立强密码。" >&2; exit 1 ;;
  esac
  if [ "${#value}" -lt 16 ]; then echo "密码长度至少 16 字符。" >&2; exit 1; fi
done

compose exec -T postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
  -v app_password="$YAYA_APP_PASSWORD" -v worker_password="$YAYA_WORKER_PASSWORD" \
  -f - < bootstrap-roles.sql

echo "角色引导完成：archive_app（受限 RLS 登录）+ archive_worker（BYPASSRLS 登录）。"

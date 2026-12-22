#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "缺少 deploy/.env：请先复制 .env.example 为 .env 并填写密码/数据库名。" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1091
. ./.env
set +a
# shellcheck disable=SC1091
. ./_compose.sh

compose up -d postgres

echo "等待 PostgreSQL 健康检查..."
for _ in $(seq 1 60); do
  status="$(docker inspect --format '{{.State.Health.Status}}' yaya-postgres 2>/dev/null || true)"
  [ "$status" = "healthy" ] && break
  sleep 2
done
if [ "$(docker inspect --format '{{.State.Health.Status}}' yaya-postgres)" != "healthy" ]; then
  echo "PostgreSQL 未在预期时间内 healthy；请检查 docker logs yaya-postgres" >&2
  exit 1
fi

for file in \
  0001_cloud_archive.sql \
  0002_roles_grants.sql \
  0003_archive_ownership.sql \
  0004_ownership_write_guard.sql \
  0005_export_request_payload_guard.sql \
  0006_deletion_request_target_guard.sql \
  0007_worker_claim_lease.sql \
  0008_worker_retry_backoff.sql \
  0009_request_row_shape_guard.sql
do
  echo "apply $file"
  compose exec -T postgres \
    psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -q -f "/migrations/$file"
done
echo "迁移完成。下一步：./bootstrap-roles.sh 然后 ./verify.sh"

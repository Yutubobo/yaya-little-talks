#!/usr/bin/env bash
# 由其他脚本 source；兼容 Docker Compose v2（docker compose）与独立 docker-compose。
if docker compose version >/dev/null 2>&1; then
  YAYA_DOCKER_COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  YAYA_DOCKER_COMPOSE=(docker-compose)
else
  echo "需要 Docker Compose v2（docker compose）或独立 docker-compose。" >&2
  exit 1
fi
compose() {
  "${YAYA_DOCKER_COMPOSE[@]}" --env-file .env -f docker-compose.yml "$@"
}

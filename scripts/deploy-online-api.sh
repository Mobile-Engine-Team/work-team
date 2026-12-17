#!/usr/bin/env bash
# 一键：assemble → linux/amd64 交叉编译 → 热更新云端 work-team-api
#
# 用法（仓库根目录）：
#   ./scripts/deploy-online-api.sh
#
# 凭据（任选其一，勿把密码写进仓库）：
#   1) 环境变量 WORKTEAM_DEPLOY_SSH_PASS 或 SSHPASS
#   2) 本机私有文件 .local/online-deploy.env（.local/ 已 gitignore）
#      可从 deploy/docker/online-deploy.env.example 复制
#
# 常用变量：
#   WORKTEAM_DEPLOY_HOST=101.201.116.55
#   WORKTEAM_DEPLOY_USER=root
#   WORKTEAM_DEPLOY_SSH_PASS=...
#   WORKTEAM_DEPLOY_COMPOSE_DIR=/opt/work-team
#   WORKTEAM_DEPLOY_READYZ=http://127.0.0.1:19015/readyz
#   WORKTEAM_DEPLOY_PUBLIC_READYZ=https://api.multica.xymtop.com/readyz
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$root"

# shellcheck disable=SC1091
if [[ -f "$root/.local/online-deploy.env" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$root/.local/online-deploy.env"
  set +a
fi

HOST="${WORKTEAM_DEPLOY_HOST:-101.201.116.55}"
USER_NAME="${WORKTEAM_DEPLOY_USER:-root}"
COMPOSE_DIR="${WORKTEAM_DEPLOY_COMPOSE_DIR:-/opt/work-team}"
COMPOSE_FILE="${WORKTEAM_DEPLOY_COMPOSE_FILE:-docker-compose.yml}"
API_SERVICE="${WORKTEAM_DEPLOY_API_SERVICE:-api}"
API_IMAGE="${WORKTEAM_DEPLOY_API_IMAGE:-work-team-api:latest}"
READYZ_URL="${WORKTEAM_DEPLOY_READYZ:-http://127.0.0.1:19015/readyz}"
PUBLIC_READYZ_URL="${WORKTEAM_DEPLOY_PUBLIC_READYZ:-https://api.multica.xymtop.com/readyz}"
SSH_PORT="${WORKTEAM_DEPLOY_SSH_PORT:-22}"
GOPROXY_VAL="${GOPROXY:-https://goproxy.cn,direct}"
BUILD_DIR="${WORKTEAM_DEPLOY_BUILD_DIR:-$root/.local/online-api-build}"
OUT_DIR="${WORKTEAM_DEPLOY_OUT_DIR:-$root/.local}"
SKIP_PUBLIC_CHECK="${WORKTEAM_DEPLOY_SKIP_PUBLIC_CHECK:-0}"
PASS="${WORKTEAM_DEPLOY_SSH_PASS:-${SSHPASS:-}}"

log() { printf '[deploy-online-api] %s\n' "$*"; }
die() { printf '[deploy-online-api] ERROR: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "缺少命令：$1"; }

need go
need curl
need tar
need gzip
need ssh
need scp

SSH_BASE=(ssh -p "$SSH_PORT" -o StrictHostKeyChecking=no -o ConnectTimeout=20)
SCP_BASE=(scp -P "$SSH_PORT" -o StrictHostKeyChecking=no -o ConnectTimeout=20)

if [[ -n "$PASS" ]]; then
  need sshpass
  export SSHPASS="$PASS"
  SSH_BASE=(sshpass -e "${SSH_BASE[@]}" -o PreferredAuthentications=password -o PubkeyAuthentication=no)
  SCP_BASE=(sshpass -e "${SCP_BASE[@]}" -o PreferredAuthentications=password -o PubkeyAuthentication=no)
fi

remote() {
  "${SSH_BASE[@]}" "${USER_NAME}@${HOST}" "$@"
}

# ---------- build ----------
log "assemble 后端源码"
mkdir -p "$BUILD_DIR/cache" "$OUT_DIR"
rm -rf "$BUILD_DIR"/src.*
src="$(mktemp -d "$BUILD_DIR/src.XXXXXX")"
archive_name="multica-7a12304f1473c71e0cee970c773246eaf96abc49.tar.gz"
if [[ ! -f "$BUILD_DIR/cache/$archive_name" && -f "$root/.local/downloads/$archive_name" ]]; then
  cp "$root/.local/downloads/$archive_name" "$BUILD_DIR/cache/"
fi
"$root/backend/assemble.sh" "$src" "$BUILD_DIR/cache"

api_out="$OUT_DIR/work-team-api-linux"
migrate_out="$OUT_DIR/work-team-migrate-linux"
mig_tgz="$OUT_DIR/work-team-migrations.tgz"

log "交叉编译 linux/amd64 api + migrate"
(
  cd "$src/server"
  export GOPROXY="$GOPROXY_VAL"
  export GOSUMDB="${GOSUMDB:-off}"
  export GOTOOLCHAIN="${GOTOOLCHAIN:-local}"
  export CGO_ENABLED=0
  GOOS=linux GOARCH=amd64 go build -trimpath -ldflags='-s -w' -o "$api_out" ./cmd/server
  GOOS=linux GOARCH=amd64 go build -trimpath -ldflags='-s -w' -o "$migrate_out" ./cmd/migrate
)

log "打包 migrations（剔除 macOS ._*）"
mig_stage="$(mktemp -d "$OUT_DIR/mig-stage.XXXXXX")"
cleanup_local() { rm -rf "$mig_stage"; }
trap cleanup_local EXIT
export COPYFILE_DISABLE=1
mkdir -p "$mig_stage/migrations"
if command -v rsync >/dev/null 2>&1; then
  rsync -a --exclude '._*' --exclude '.DS_Store' "$src/server/migrations/" "$mig_stage/migrations/"
else
  cp -R "$src/server/migrations/." "$mig_stage/migrations/"
  find "$mig_stage/migrations" \( -name '._*' -o -name '.DS_Store' \) -delete
fi
# macOS bsdtar 会写入 LIBARCHIVE.xattr.*；Linux GNU tar 解压时刷屏警告
tar_pack=(tar -C "$mig_stage")
if tar --help 2>&1 | grep -q -- '--no-xattrs'; then
  tar_pack+=(--no-xattrs)
fi
if tar --help 2>&1 | grep -q -- '--disable-copyfile'; then
  tar_pack+=(--disable-copyfile)
fi
COPYFILE_DISABLE=1 "${tar_pack[@]}" -czf "$mig_tgz" migrations
if tar -tzf "$mig_tgz" | grep -E '(^|/)\._' >/dev/null; then
  die "migrations 包仍含 ._* 文件"
fi

log "压缩产物"
gzip -kf -9 "$api_out" "$migrate_out"
ls -lh "$api_out.gz" "$migrate_out.gz" "$mig_tgz"

# ---------- upload ----------
log "上传 → ${USER_NAME}@${HOST}:/tmp （约 1–3 分钟，视带宽）"
"${SCP_BASE[@]}" \
  "$api_out.gz" \
  "$migrate_out.gz" \
  "$mig_tgz" \
  "${USER_NAME}@${HOST}:/tmp/"

# ---------- remote ----------
log "远端写入镜像并 force-recreate api"
# 注意：commit 时必须显式钉死 ENTRYPOINT，避免历史踩坑
remote bash -s <<REMOTE
set -euo pipefail
COMPOSE_DIR='$COMPOSE_DIR'
COMPOSE_FILE='$COMPOSE_FILE'
API_SERVICE='$API_SERVICE'
API_IMAGE='$API_IMAGE'
READYZ_URL='$READYZ_URL'

cd /tmp
gunzip -kf work-team-api-linux.gz work-team-migrate-linux.gz
chmod +x work-team-api-linux work-team-migrate-linux
rm -rf /tmp/wt-mig
mkdir -p /tmp/wt-mig
tar -xzf work-team-migrations.tgz -C /tmp/wt-mig
find /tmp/wt-mig \( -name '._*' -o -name '.DS_Store' \) -delete
test -d /tmp/wt-mig/migrations

# 用一次性容器改文件系统，再 commit 回正确 ENTRYPOINT
# 镜像默认 USER=workbench，但 migrations 属 root；必须 --user root 才能清空
fix=\$(docker create --user root --entrypoint /bin/sh "\$API_IMAGE" -c 'find /var/lib/workbench/migrations -mindepth 1 -delete')
docker start -a "\$fix" >/dev/null
docker cp /tmp/work-team-api-linux "\$fix":/usr/local/bin/api
docker cp /tmp/work-team-migrate-linux "\$fix":/usr/local/bin/migrate
docker cp /tmp/wt-mig/migrations/. "\$fix":/var/lib/workbench/migrations/
docker commit \\
  --change='ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]' \\
  --change='CMD []' \\
  "\$fix" "\$API_IMAGE" >/dev/null
docker rm "\$fix" >/dev/null

ep=\$(docker inspect "\$API_IMAGE" --format '{{json .Config.Entrypoint}}')
echo "Entrypoint=\$ep"
echo "\$ep" | grep -q '/usr/local/bin/entrypoint.sh'

cd "\$COMPOSE_DIR"
# 显式 -f 时不会自动合并 override；团队 Work 执行器挂载在 override 里
compose_files=(-f "\$COMPOSE_FILE")
if [[ -f docker-compose.override.yml ]]; then
  compose_files+=(-f docker-compose.override.yml)
fi
docker compose "\${compose_files[@]}" up -d --force-recreate "\$API_SERVICE"

ok=0
for i in \$(seq 1 90); do
  if curl -fsS -m 2 "\$READYZ_URL" >/dev/null 2>&1; then
    curl -fsS -m 2 "\$READYZ_URL"; echo
    echo "READY@\$i"
    ok=1
    break
  fi
  sleep 1
done
if [[ "\$ok" != 1 ]]; then
  echo "readyz 超时" >&2
  docker compose "\${compose_files[@]}" ps >&2 || true
  docker compose "\${compose_files[@]}" logs --tail 60 "\$API_SERVICE" >&2 || true
  exit 1
fi

rm -f /tmp/work-team-api-linux /tmp/work-team-api-linux.gz \\
  /tmp/work-team-migrate-linux /tmp/work-team-migrate-linux.gz \\
  /tmp/work-team-migrations.tgz
rm -rf /tmp/wt-mig
docker compose "\${compose_files[@]}" ps
echo DEPLOY_OK
REMOTE

if [[ "$SKIP_PUBLIC_CHECK" != "1" ]]; then
  log "探测公网 $PUBLIC_READYZ_URL"
  curl -fsS -m 15 "$PUBLIC_READYZ_URL"
  echo
fi

log "完成"

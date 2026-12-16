#!/bin/sh
set -eu

usage() {
  echo "usage: $0 [install|upgrade|uninstall] [--package FILE] [--md5 VALUE] [--product NAME] [--install-dir BASE] [--data-dir BASE] [--log-dir BASE] [--service-dir DIR] [--systemctl FILE] [--log-file FILE]" >&2
  exit 2
}

fail_json() {
  printf '[sandbox] %s\n' "$1" >&2
  if command -v log_install >/dev/null 2>&1; then
    log_install "error: $1"
  fi
  exit 1
}

MODE="install"
if [ "$#" -gt 0 ]; then
  case "$1" in
    install|upgrade|uninstall) MODE="$1"; shift ;;
  esac
fi

PACKAGE=""
EXPECTED_MD5=""
INSTALL_BASE="/usr/local"
DATA_BASE="/var/lib"
LOG_BASE="/var/log"
# 产品标识：决定安装/数据/日志目录、service 单元名与 preload.so 名。
# 仓库里这一份默认 MobileCoderSandbox，供测试和本机直接调用。
# 打进交付 zip 时，build-package.sh 只改写下一行，使该包不带参数就匹配自己的 tar。
PRODUCT="MobileWorkUatSandPub"

if [ "$(id -u 2>/dev/null || echo 1)" -ne 0 ] &&
   [ "${SANDBOX_INSTALL_SKIP_ELEVATION:-}" != "1" ]; then
  SELF_PATH=$0
  case "$SELF_PATH" in
    /*) ;;
    *) SELF_PATH="$PWD/$SELF_PATH" ;;
  esac

  absolute_path() {
    case "$1" in
      /*) printf '%s\n' "$1" ;;
      *) printf '%s\n' "$PWD/$1" ;;
    esac
  }

  PACKAGE_SET=0
  INSTALL_DIR_SET=0
  DATA_DIR_SET=0
  LOG_DIR_SET=0
  LOG_FILE_SET=0
  PRODUCT_SET=0

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --package) PACKAGE=$(absolute_path "$2"); PACKAGE_SET=1; shift 2 ;;
      --package=*) PACKAGE=$(absolute_path "${1#*=}"); PACKAGE_SET=1; shift ;;
      --md5) EXPECTED_MD5="$2"; shift 2 ;;
      --md5=*) EXPECTED_MD5="${1#*=}"; shift ;;
      --install-dir) INSTALL_BASE=$(absolute_path "$2"); INSTALL_DIR_SET=1; shift 2 ;;
      --install-dir=*) INSTALL_BASE=$(absolute_path "${1#*=}"); INSTALL_DIR_SET=1; shift ;;
      --data-dir) DATA_BASE=$(absolute_path "$2"); DATA_DIR_SET=1; shift 2 ;;
      --data-dir=*) DATA_BASE=$(absolute_path "${1#*=}"); DATA_DIR_SET=1; shift ;;
      --log-dir) LOG_BASE=$(absolute_path "$2"); LOG_DIR_SET=1; shift 2 ;;
      --log-dir=*) LOG_BASE=$(absolute_path "${1#*=}"); LOG_DIR_SET=1; shift ;;
      --service-dir|--service-dir=*)
        fail_json "service-dir cannot be used with automatic privilege escalation"
        ;;
      --systemctl|--systemctl=*)
        fail_json "systemctl cannot be used with automatic privilege escalation"
        ;;
      --log-file) LOG_FILE=$(absolute_path "$2"); LOG_FILE_SET=1; shift 2 ;;
      --log-file=*) LOG_FILE=$(absolute_path "${1#*=}"); LOG_FILE_SET=1; shift ;;
      --product) PRODUCT="$2"; PRODUCT_SET=1; shift 2 ;;
      --product=*) PRODUCT="${1#*=}"; PRODUCT_SET=1; shift ;;
      *) usage ;;
    esac
  done

  if [ "$MODE" != "uninstall" ] && [ "$PACKAGE_SET" -eq 0 ]; then
    PACKAGE=$(find . -maxdepth 1 -type f -name "$PRODUCT-*.tar.gz" |
              sort | head -n 1 || true)
    [ -n "$PACKAGE" ] || {
      fail_json "sandbox package not found in current directory"
    }
    PACKAGE=$(absolute_path "$PACKAGE")
    PACKAGE_SET=1
  fi

  set -- "$MODE"
  if [ "$PACKAGE_SET" -eq 1 ]; then
    set -- "$@" --package "$PACKAGE"
  fi
  [ "$PRODUCT_SET" -eq 0 ] || set -- "$@" --product "$PRODUCT"
  [ -z "$EXPECTED_MD5" ] || set -- "$@" --md5 "$EXPECTED_MD5"
  [ "$INSTALL_DIR_SET" -eq 0 ] || set -- "$@" --install-dir "$INSTALL_BASE"
  [ "$DATA_DIR_SET" -eq 0 ] || set -- "$@" --data-dir "$DATA_BASE"
  [ "$LOG_DIR_SET" -eq 0 ] || set -- "$@" --log-dir "$LOG_BASE"
  [ "$LOG_FILE_SET" -eq 0 ] || set -- "$@" --log-file "$LOG_FILE"

  if command -v pkexec >/dev/null 2>&1; then
    if pkexec /bin/sh "$SELF_PATH" "$@"; then
      exit 0
    else
      elevated_rc=$?
    fi
    if [ "$elevated_rc" -eq 126 ]; then
      echo "[sandbox] administrator authorization cancelled." >&2
    elif [ "$elevated_rc" -eq 127 ]; then
      echo "[sandbox] polkit authentication agent is unavailable; use sudo." >&2
    else
      echo "[sandbox] privilege escalation failed (exit $elevated_rc)." >&2
    fi
    exit "$elevated_rc"
  fi

  if command -v sudo >/dev/null 2>&1 &&
     (exec 3</dev/tty) 2>/dev/null; then
    sudo /bin/sh "$SELF_PATH" "$@"
    exit $?
  fi

  fail_json "administrator privileges are required, but pkexec or interactive sudo is unavailable"
fi

PACKAGE=""
EXPECTED_MD5=""
INSTALL_BASE="/usr/local"
DATA_BASE="/var/lib"
LOG_BASE="/var/log"
INSTALL_DIR="$INSTALL_BASE/$PRODUCT"
DATA_DIR="$DATA_BASE/$PRODUCT"
SERVICE_DIR="/etc/systemd/system"
SYSTEMCTL="systemctl"
LOG_DIR="$LOG_BASE/$PRODUCT"
LOG_FILE=""
TOUCHED=""
POLICY_INSTALLED=""
CONFIG_INSTALLED=""
CONFIG_UPDATED=""
PRELOAD_CONFIG_INSTALLED=""
PRELOAD_CONFIG_UPDATED=""
RULES_BACKUP=""
STAGING_DIR=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --package) PACKAGE="$2"; shift 2 ;;
    --package=*) PACKAGE="${1#*=}"; shift ;;
    --md5) EXPECTED_MD5="$2"; shift 2 ;;
    --md5=*) EXPECTED_MD5="${1#*=}"; shift ;;
    --install-dir) INSTALL_BASE="$2"; shift 2 ;;
    --install-dir=*) INSTALL_BASE="${1#*=}"; shift ;;
    --data-dir) DATA_BASE="$2"; shift 2 ;;
    --data-dir=*) DATA_BASE="${1#*=}"; shift ;;
    --log-dir) LOG_BASE="$2"; shift 2 ;;
    --log-dir=*) LOG_BASE="${1#*=}"; shift ;;
    --service-dir) SERVICE_DIR="$2"; shift 2 ;;
    --service-dir=*) SERVICE_DIR="${1#*=}"; shift ;;
    --systemctl) SYSTEMCTL="$2"; shift 2 ;;
    --systemctl=*) SYSTEMCTL="${1#*=}"; shift ;;
    --log-file) LOG_FILE="$2"; shift 2 ;;
    --log-file=*) LOG_FILE="${1#*=}"; shift ;;
    --product) PRODUCT="$2"; shift 2 ;;
    --product=*) PRODUCT="${1#*=}"; shift ;;
    *) usage ;;
  esac
done

INSTALL_DIR="$INSTALL_BASE/$PRODUCT"
DATA_DIR="$DATA_BASE/$PRODUCT"
LOG_DIR="$LOG_BASE/$PRODUCT"
SERVICE_NAME="$PRODUCT.service"
# 客户端类型编进二进制（product_config.h），安装脚本不再选择 coder/work。
USER_UNIT_DIR="$(dirname "$SERVICE_DIR")/user"
[ -n "$LOG_FILE" ] || LOG_FILE="$LOG_DIR/sandbox.log"

log_install() {
  mkdir -p "$(dirname "$LOG_FILE")" 2>/dev/null || true
  printf '[PID:%s] %s [INFO] [packaging/sandbox/install.sh] %s updater %s\n' \
      "$$" "$(date '+%Y-%m-%d %H:%M:%S')" "$PRODUCT" "$*" \
      >> "$LOG_FILE" 2>/dev/null || true
}

cleanup() {
  rc=$?
  if [ "$rc" -ne 0 ]; then
    log_install "failed: mode=$MODE rc=$rc"
  fi
  if [ -n "$STAGING_DIR" ]; then
    rm -rf "$STAGING_DIR"
  fi
}
trap cleanup EXIT

log_install "start: mode=$MODE package=$PACKAGE"

uninstall_files() {
  # 1. 全局 ld.so.preload 卸载：最先执行，避免后续 rm 导致 ld.so "file too short"。
  #    多产品并存：只摘本产品行；legacy libsandbox_preload.so 属旧单产品现场，
  #    仅默认产品迁移清理，避免误删其它产品条目。
  if [ -f /etc/ld.so.preload ]; then
    sed -i -e "/$PRODUCT-preload\.so/d" /etc/ld.so.preload
    if [ "$PRODUCT" = "MobileCoderSandbox" ]; then
      sed -i -e '/libsandbox_preload\.so/d' /etc/ld.so.preload
    fi
    [ ! -s /etc/ld.so.preload ] && rm -f /etc/ld.so.preload
  fi
  # 2. 停服务（幂等：已卸载时不报错）
  if "$SYSTEMCTL" list-unit-files 2>/dev/null | grep -q "^$PRODUCT"; then
    "$SYSTEMCTL" disable --now "$PRODUCT" 2>/dev/null || true
  fi
  # 2.1 user 域兜底：部署可经 systemctl --user enable --now 启用 user 单元，
  #     不归 system 单元管；精确匹配安装目录下 daemon/supervisor 清扫（卸载
  #     脚本自身与主程序 CLI 不在匹配范围），残留进程否则常驻。
  pkill -f "$INSTALL_DIR/$PRODUCT-daemon" 2>/dev/null || true
  pkill -f "$INSTALL_DIR/$PRODUCT-supervisor" 2>/dev/null || true
  # 2.2 user 单元启用链接（--global enable 落在 user 单元目录 *.wants/，
  #     per-user enable 落在各用户 home）：只删指向本产品单元的悬空链接。
  rm -f "$USER_UNIT_DIR"/*.wants/"$SERVICE_NAME" \
        "$USER_UNIT_DIR"/*.wants/"$PRODUCT"Supervisor.service 2>/dev/null || true
  for home in /root /home/*; do
    rm -f "$home/.config/systemd/user"/*.wants/"$SERVICE_NAME" \
          "$home/.config/systemd/user"/*.wants/"$PRODUCT"Supervisor.service \
          2>/dev/null || true
  done
  # 3. 删文件（幂等：rm -f 不报错）
  rm -f "$INSTALL_DIR/$PRODUCT" \
        "$INSTALL_DIR/$PRODUCT-updater" \
        "$INSTALL_DIR/$PRODUCT-daemon" \
        "$INSTALL_DIR/$PRODUCT-supervisor" \
        "$INSTALL_DIR/$PRODUCT-preload.so" \
        "$INSTALL_DIR/libsandbox_preload.so" \
        "$INSTALL_DIR/enable-preload.sh" \
        "$INSTALL_DIR/disable-preload.sh" \
        "$DATA_DIR/policy.json" \
        "$INSTALL_DIR/sandbox.conf" \
        "$DATA_DIR/tsbx_rules.json" \
        "$DATA_DIR/config.json" \
        "$DATA_DIR/preload.conf" \
        "$DATA_DIR/seccomp-judgment.sock" \
        "$DATA_DIR/seccomp-judgment.sock.token" \
        "$USER_UNIT_DIR/${PRODUCT}Supervisor.service" \
        "$USER_UNIT_DIR/$SERVICE_NAME" \
        "$SERVICE_DIR/$SERVICE_NAME" || return 1
  # 3.1 运行时目录（tmpfs、产品专属 /run/<产品>）：清 selfreg socket 等陈留；
  #     重启本会自清，此处保证卸载后立即重装不受干扰。只删本产品目录，不碰
  #     其它产品。SANDBOX_RUNTIME_DIR 供测试注入，避免用例触碰真机。
  rm -rf "${SANDBOX_RUNTIME_DIR:-/run/$PRODUCT}" 2>/dev/null || true
  # 3.2 产品身份标记（各用户 home）：清本产品 <Product>/uuid，空目录一并删；
  #     **保留 venusguard/**（seed 与网卡锚点是跨卸载保留的身份根）。与
  #     src/installer/installer.cpp 的 RemoveUuidMarkers 保持对齐。
  #     SANDBOX_USER_HOMES（冒号分隔）供测试注入，默认 /root 与 /home/*。
  saved_ifs="$IFS"
  IFS=:
  for home in ${SANDBOX_USER_HOMES:-/root:/home/*}; do
    rm -f "$home/.local/share/$PRODUCT/uuid" 2>/dev/null || true
    rmdir "$home/.local/share/$PRODUCT" 2>/dev/null || true
  done
  IFS="$saved_ifs"
  # 4. reload（幂等）
  "$SYSTEMCTL" daemon-reload 2>/dev/null || true
}

remove_installed_empty_dirs() {
  for dir in "$INSTALL_DIR" "$DATA_DIR" "$LOG_DIR"; do
    if [ -d "$dir" ] && [ -z "$(ls -A "$dir")" ]; then
      rmdir "$dir" || return 1
    fi
  done
}

load_installed_dirs() {
  SERVICE_FILE="$SERVICE_DIR/$SERVICE_NAME"
  DISCOVERED_DATA_DIR=""
  DISCOVERED_LOG_DIR=""
  [ -f "$SERVICE_FILE" ] || return 0
  EXEC_START=$(grep -m1 '^ExecStart=' "$SERVICE_FILE" | cut -d' ' -f1)
  [ -n "$EXEC_START" ] || return 0
  INSTALL_DIR=${EXEC_START#ExecStart=}
  INSTALL_DIR=${INSTALL_DIR%/$PRODUCT-daemon}
  SERVICE_CONF=$(grep -m1 '^ExecStart=' "$SERVICE_FILE" | cut -d' ' -f3)
  [ -n "$SERVICE_CONF" ] || SERVICE_CONF="$INSTALL_DIR/sandbox.conf"
  if [ -f "$SERVICE_CONF" ]; then
    DISCOVERED_DATA_DIR=$(sed -n 's/^data_dir=//p' "$SERVICE_CONF" | tail -1)
    DISCOVERED_LOG_DIR=$(sed -n 's/^log_dir=//p' "$SERVICE_CONF" | tail -1)
  fi
  [ -n "$DISCOVERED_DATA_DIR" ] && DATA_DIR="$DISCOVERED_DATA_DIR"
  [ -n "$DISCOVERED_LOG_DIR" ] && LOG_DIR="$DISCOVERED_LOG_DIR"
}

if [ "$MODE" = "uninstall" ]; then
  load_installed_dirs
  uninstall_files || exit 1
  log_install "completed: mode=uninstall"
  remove_installed_empty_dirs || exit 1
  exit 0
fi

# 全局 ld.so.preload 安装：在 preload.conf 写入后、服务启动前追加到 /etc/ld.so.preload
install_global_preload() {
  PRELOAD_SO="$INSTALL_DIR/$PRODUCT-preload.so"
  [ -f "$PRELOAD_SO" ] || return 0
  # ld.so 对坏库只打 stderr 并继续，/bin/true 仍会返回 0。
  # 必须同时看报错，否则非 ELF 也会被写进 ld.so.preload。
  preload_err=$(LD_PRELOAD="$PRELOAD_SO" /bin/true 2>&1) || preload_err="load-failed"
  case "$preload_err" in
    *"cannot be preloaded"*|*"ERROR: ld.so"*|load-failed*)
      log_install "warn: preload.so load test failed, skip global preload"
      return 0
      ;;
  esac
  touch /etc/ld.so.preload
  # 新库已通过加载验证后，再摘掉旧文件名并删除旧库，避免两条并存或悬空。
  # 旧单产品现场的 legacy 条目仅默认产品迁移清理一次。
  if [ "$PRODUCT" = "MobileCoderSandbox" ]; then
    if grep -q 'libsandbox_preload\.so' /etc/ld.so.preload 2>/dev/null; then
      sed -i '/libsandbox_preload\.so/d' /etc/ld.so.preload
      log_install "removed legacy preload entry: libsandbox_preload.so"
    fi
    rm -f "$INSTALL_DIR/libsandbox_preload.so"
  fi
  if ! grep -qF "$PRELOAD_SO" /etc/ld.so.preload 2>/dev/null; then
    echo "$PRELOAD_SO" >> /etc/ld.so.preload
    log_install "global preload registered: $PRELOAD_SO"
  fi
}

if [ -z "$PACKAGE" ]; then
  PACKAGE=$(find . -maxdepth 1 -type f -name "$PRODUCT-*.tar.gz" |
            sort | head -n 1 || true)
  [ -n "$PACKAGE" ] || {
    fail_json "sandbox package not found in current directory"
  }
fi
[ -f "$PACKAGE" ] || {
  fail_json "package not found: $PACKAGE"
}

md5sum() {
  command md5sum "$1" | cut -d' ' -f1
}

ACTUAL_MD5=$(md5sum "$PACKAGE")
if [ -n "$EXPECTED_MD5" ] && [ "$ACTUAL_MD5" != "$EXPECTED_MD5" ]; then
  fail_json "package md5 mismatch"
fi

STAGING_DIR=$(mktemp -d /tmp/sandbox-install.XXXXXX)
BACKUP_DIR="$STAGING_DIR/backup"
mkdir -p "$BACKUP_DIR"

tar -tzf "$PACKAGE" | while read -r entry; do
  case "$entry" in
    manifest.json|"$PRODUCT"|"$PRODUCT"-updater|sandbox.conf|"$SERVICE_NAME"|"$PRODUCT"-daemon|"$PRODUCT"-preload.so|policy.json|tsbx_rules.json|config.json|preload.conf|enable-preload.sh|disable-preload.sh) ;;
    *) fail_json "unsafe archive entry: $entry" ;;
  esac
done
tar -xzf "$PACKAGE" --no-same-owner --no-same-permissions -C "$STAGING_DIR"

for entry in "$PRODUCT" "$PRODUCT-updater" sandbox.conf "$SERVICE_NAME" "$PRODUCT-daemon" "$PRODUCT-preload.so" policy.json tsbx_rules.json config.json preload.conf enable-preload.sh disable-preload.sh; do
  [ ! -e "$STAGING_DIR/$entry" ] || [ -f "$STAGING_DIR/$entry" ] || {
    fail_json "unsafe archive entry: $entry"
  }
done
[ -f "$STAGING_DIR/manifest.json" ] || {
  fail_json "manifest.json missing"
}

verify_file() {
  path="$1"
  expected="$2"
  actual=$(md5sum "$STAGING_DIR/$path")
  [ "$actual" = "$expected" ] || {
    fail_json "file md5 mismatch: $path"
  }
}

MANIFEST_ENTRIES=$(python3 - "$STAGING_DIR/manifest.json" "$STAGING_DIR/config.json" <<'PY'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as manifest_file:
    manifest = json.load(manifest_file)
with open(sys.argv[2], encoding="utf-8") as config_file:
    config = json.load(config_file)
if "product_version" in config and config["product_version"] != manifest.get("version"):
    raise SystemExit("product_version does not match manifest version")
for entry in manifest["files"]:
    print("{}|{}".format(entry["path"], entry["md5"]))
PY
)

while IFS='|' read -r path md5; do
  [ -n "$path" ] || continue
  verify_file "$path" "$md5"
done <<EOF
$MANIFEST_ENTRIES
EOF

install_file() {
  source="$1"
  destination="$2"
  mode="$3"
  mkdir -p "$(dirname "$destination")"
  TOUCHED="$TOUCHED $(basename "$destination") "
  if [ -e "$destination" ]; then
    cp -a "$destination" "$BACKUP_DIR/$(basename "$destination")"
  fi
  install -m "$mode" "$source" "$destination"
}

install_policy() {
  mkdir -p "$DATA_DIR"
  if [ -e "$DATA_DIR/policy.json" ]; then
    return 0
  fi
  install -m 0644 "$STAGING_DIR/policy.json" "$DATA_DIR/policy.json" || return 1
  POLICY_INSTALLED=1
  return 0
}

install_rules() {
  mkdir -p "$DATA_DIR"
  if [ -e "$DATA_DIR/tsbx_rules.json" ]; then
    RULES_BACKUP="$STAGING_DIR/rules-backup.json"
    cp -a "$DATA_DIR/tsbx_rules.json" "$RULES_BACKUP" || return 1
  fi
  install -m 0644 "$STAGING_DIR/tsbx_rules.json" \
      "$DATA_DIR/tsbx_rules.json" || return 1
}

install_config() {
  mkdir -p "$DATA_DIR"
  # 运行时配置（log_level / grpc_port / heartbeat_interval_ms /
  # audit_base_url）承载
  # 用户本地调优：仅缺失时安装包内默认值，升级/重装不覆盖已存在文件。
  # preload 是当前默认路线，旧安装缺少 seccomp 开关时显式迁移。
  if [ -e "$DATA_DIR/config.json" ]; then
    cp -a "$DATA_DIR/config.json" "$BACKUP_DIR/config.json"
    # 旧配置没有 plugin_id 时补上本产品的固定值。仓库这份是 coder；
    # 打进交付 zip 时，build-package.sh 把下一行改成该包自己的 plugin_id。
    python3 - "$DATA_DIR/config.json" "$STAGING_DIR/manifest.json" <<'PY'
import json
import os
import sys
import tempfile

path = sys.argv[1]
with open(path, encoding="utf-8") as f:
    data = json.load(f)
if not isinstance(data, dict):
    raise SystemExit("config.json must be a JSON object")
with open(sys.argv[2], encoding="utf-8") as f:
    manifest = json.load(f)
data["product_version"] = manifest["version"]
data["seccomp_enabled"] = True
data.setdefault("seccomp_engine_pref", "auto")
data.setdefault("plugin_id", "mobilework-sandbox-uat-pub")
fd, temp_path = tempfile.mkstemp(prefix=".config.json.", dir=os.path.dirname(path))
try:
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(temp_path, path)
finally:
    if os.path.exists(temp_path):
        os.unlink(temp_path)
PY
    CONFIG_UPDATED=1
    return 0
  fi
  install -m 0644 "$STAGING_DIR/config.json" "$DATA_DIR/config.json" || return 1
  CONFIG_INSTALLED=1
  return 0
}

install_preload_config() {
  mkdir -p "$DATA_DIR"
  if [ -e "$DATA_DIR/preload.conf" ]; then
    cp -a "$DATA_DIR/preload.conf" "$BACKUP_DIR/preload.conf"
  fi
  install -m 0644 "$STAGING_DIR/preload.conf" "$DATA_DIR/preload.conf" || return 1
  if [ -e "$BACKUP_DIR/preload.conf" ]; then
    PRELOAD_CONFIG_UPDATED=1
  else
    PRELOAD_CONFIG_INSTALLED=1
  fi
  return 0
}

rewrite_runtime_files() {
  rewrite_runtime_config
  rewrite_service_file
}

# 旧部署的 sandbox.conf 在数据目录。升级后的 service 读安装目录；
# 安装目录还没有文件时，把现网内容拷过去，避免 daemon 打开一个不存在的配置，
# 也不用包内模板盖掉自定义目录。数据目录里的原文件留着，回滚旧单元仍能读到。
migrate_sandbox_conf() {
  if [ -f "$INSTALL_DIR/sandbox.conf" ]; then
    return 0
  fi
  if [ ! -f "$DATA_DIR/sandbox.conf" ]; then
    return 0
  fi
  mkdir -p "$INSTALL_DIR"
  install -m 0644 "$DATA_DIR/sandbox.conf" "$INSTALL_DIR/sandbox.conf"
  log_install "migrated sandbox.conf: $DATA_DIR -> $INSTALL_DIR"
}

rewrite_runtime_config() {
  mkdir -p "$LOG_DIR"
  cat > "$STAGING_DIR/sandbox.conf" <<EOF
# Sandbox runtime configuration.
install_dir=$INSTALL_DIR
data_dir=$DATA_DIR
log_dir=$LOG_DIR
exception_log_max_bytes=10485760
exception_log_retention_count=5
EOF
}

rewrite_service_file() {
  python3 - "$STAGING_DIR/$SERVICE_NAME" "$INSTALL_DIR" "$PRODUCT" <<'PY'
import sys

path, install_dir, product = sys.argv[1:]
with open(path, encoding="utf-8") as service_file:
    lines = service_file.readlines()
with open(path, "w", encoding="utf-8") as service_file:
    for line in lines:
        if line.startswith("ExecStart="):
            # 客户端类型编进二进制，不再通过 --client-type 传递。
            # sandbox.conf 在安装目录，与包内模板/卸载路径一致。
            line = ("ExecStart={}/{}-daemon --config {}/sandbox.conf\n").format(
                install_dir, product, install_dir)
        service_file.write(line)
PY
}

rollback() {
  for name in $TOUCHED; do
    destination="$INSTALL_DIR/$name"
    [ "$name" = "$SERVICE_NAME" ] && destination="$SERVICE_DIR/$name"
    if [ -e "$BACKUP_DIR/$name" ]; then
      install -m "$(stat -c '%a' "$BACKUP_DIR/$name")" \
          "$BACKUP_DIR/$name" "$destination"
    else
      rm -f "$destination"
    fi
  done
  if [ -n "$POLICY_INSTALLED" ]; then
    rm -f "$DATA_DIR/policy.json"
  fi
  if [ -n "$RULES_BACKUP" ]; then
    install -m 0644 "$RULES_BACKUP" "$DATA_DIR/tsbx_rules.json"
  fi
  if [ -n "$CONFIG_INSTALLED" ]; then
    rm -f "$DATA_DIR/config.json"
  fi
  if [ -n "$CONFIG_UPDATED" ] && [ -e "$BACKUP_DIR/config.json" ]; then
    install -m 0644 "$BACKUP_DIR/config.json" "$DATA_DIR/config.json"
  fi
  if [ -n "$PRELOAD_CONFIG_INSTALLED" ]; then
    rm -f "$DATA_DIR/preload.conf"
  fi
  if [ -n "$PRELOAD_CONFIG_UPDATED" ] && [ -e "$BACKUP_DIR/preload.conf" ]; then
    install -m 0644 "$BACKUP_DIR/preload.conf" "$DATA_DIR/preload.conf"
  fi
}

if [ "$MODE" = "upgrade" ]; then
  # 先按现网单元找回安装/数据目录，再停服务、迁移 sandbox.conf。
  load_installed_dirs
  "$SYSTEMCTL" stop "$PRODUCT" || {
    cleanup
    exit 1
  }
  migrate_sandbox_conf || {
    cleanup
    exit 1
  }
fi

case "$MODE" in
  install)
    rewrite_runtime_files || {
      rollback
      exit 1
    }
    ;;
  upgrade)
    rewrite_service_file || {
      rollback
      exit 1
    }
    ;;
esac

for name in "$PRODUCT" "$PRODUCT-updater" "$PRODUCT-daemon" "$PRODUCT-preload.so" sandbox.conf; do
  if [ "$MODE" = "upgrade" ] && [ "$name" = "sandbox.conf" ] &&
     [ -f "$INSTALL_DIR/sandbox.conf" ]; then
    continue
  fi
  if [ "$MODE" = "upgrade" ] && [ "$name" = "sandbox.conf" ]; then
    rewrite_runtime_config || {
      rollback
      exit 1
    }
  fi
  mode=0644
  [ "$name" = "sandbox.conf" ] || mode=0755
  if [ "$name" = "sandbox.conf" ]; then
    # sandbox.conf 随产品落在安装目录（A 口径），与 service 的 --config 一致。
    install_file "$STAGING_DIR/$name" "$INSTALL_DIR/$name" "$mode" || {
      rollback
      exit 1
    }
  else
    install_file "$STAGING_DIR/$name" "$INSTALL_DIR/$name" "$mode" || {
      rollback
      exit 1
    }
  fi
done
for name in enable-preload.sh disable-preload.sh; do
  install_file "$STAGING_DIR/$name" "$INSTALL_DIR/$name" 0755 || {
    rollback
    exit 1
  }
done
install_policy || {
  rollback
  exit 1
}
install_rules || {
  rollback
  exit 1
}
install_config || {
  rollback
  exit 1
}
install_preload_config || {
  rollback
  exit 1
}
install_global_preload || {
  rollback
  exit 1
}
install_file "$STAGING_DIR/$SERVICE_NAME" "$SERVICE_DIR/$SERVICE_NAME" 0644 || {
  rollback
  exit 1
}

# SEC-02/03（D4.5）：seccomp 路线的 user 级单元，装到 system 单元的兄弟目录
# dirname(SERVICE_DIR)/user（SERVICE_DIR 缺省 /etc/systemd/system 时即 /etc/systemd/user）。
# 只装文件、**不由安装器启用**（启用属部署动作：systemctl --user enable --now，且需 enable-linger）。
# user 单元同样要把 ExecStart 的二进制前缀改写到本次安装目录（与 system 单元同一处理，
# 否则单元里残留打包期默认路径，部署到自定义目录后起不来）。
rewrite_user_unit() {
  python3 - "$1" "$INSTALL_DIR" <<'PY'
import sys
path, install_dir = sys.argv[1], sys.argv[2]
with open(path, encoding="utf-8") as f:
    lines = f.readlines()
with open(path, "w", encoding="utf-8") as f:
    for line in lines:
        if line.startswith("ExecStart="):
            rest = line.split("=", 1)[1].lstrip()
            parts = rest.split(" ", 1)
            binary = parts[0].rsplit("/", 1)[-1]
            args = (" " + parts[1]) if len(parts) > 1 else ""
            line = "ExecStart={}/{}{}".format(install_dir, binary, args)
        f.write(line)
PY
}
"$SYSTEMCTL" daemon-reload || {
  rollback
  exit 1
}
"$SYSTEMCTL" enable "$PRODUCT" || {
  rollback
  "$SYSTEMCTL" daemon-reload || true
  exit 1
}
"$SYSTEMCTL" restart "$PRODUCT" || {
  rollback
  "$SYSTEMCTL" daemon-reload || true
  exit 1
}
for _ in 1 2 3 4 5; do
  "$SYSTEMCTL" is-active --quiet "$PRODUCT" && break
  sleep 1
done
"$SYSTEMCTL" is-active --quiet "$PRODUCT" || {
  rollback
  "$SYSTEMCTL" daemon-reload || true
  fail_json "$PRODUCT service is not active"
}

log_install "completed: mode=$MODE"

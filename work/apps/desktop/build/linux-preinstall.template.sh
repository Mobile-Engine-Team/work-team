#!/bin/bash
#
# MobileWork 的 Linux 安装前脚本（deb 的 preinst / rpm 的 %pre 片段）。
#
# 为什么需要：dpkg / rpm 是就地替换安装目录（/opt/<产品名>），运行中的客户端进程不会
# 被安装器收掉。旧进程继续持有窗口、引擎与单实例锁，用户以为升级生效、实际仍在跑旧
# 代码（事件记录见 docs/fix-records/2026-09-17-linux-preinstall-reap-old-processes.md 与
# 2026-08-26-overwrite-install-stale-processes.md）。
#
# 为什么挂在 preinst 而不是 afterInstall：preinst 在解包替换文件之前执行，旧进程不会
# 读到"半新半旧"的文件；afterInstall 保留它自己的职责（符号链接、沙箱权限、mime 等）。
#
# 环境隔离：本脚本由 scripts/linux-preinstall.mjs 按 MOBILEWORK_ENV 物化，只清理本环境
# 自己的安装目录（prod = /opt/CMCC/MobileWork，uat = /opt/CMCC/MobileWork-UAT；升级时优先读取包管理器登记的旧路径），绝不触碰另一环境；
# 且执行时还会用安装目录内的应用标识交叉校验一次，不一致就跳过。
#
# 安装期脚本绝不能让升级失败：无论清理成功与否都 exit 0。
#
# ⚠️ 本文件是生成产物（build/linux-preinstall.sh），不要手改；
#    要改逻辑请改 build/linux-preinstall.template.sh。
#    物化参数：env=@MW_ENV@ 包名=@MW_PACKAGE_NAME@ 安装目录=@MW_INSTALL_DIR@

set -u

MW_ENV="@MW_ENV@"
MW_PACKAGE_NAME="@MW_PACKAGE_NAME@"
MW_INSTALL_DIR="@MW_INSTALL_DIR@"
MW_TERM_GRACE_SECONDS="${MW_PREINST_TERM_GRACE_SECONDS:-5}"

log() {
    printf '[mobilework-preinst] %s\n' "$*"
}

# 进程清单：默认取 ps；MW_PREINST_PS_FILE 只读测试缝，供单测注入固定清单。
list_processes() {
    if [ -n "${MW_PREINST_PS_FILE:-}" ] && [ -r "${MW_PREINST_PS_FILE}" ]; then
        cat "${MW_PREINST_PS_FILE}"
    else
        ps -eo pid=,args= 2>/dev/null
    fi
}

# 属于本安装目录的进程号（命令行以安装目录为前缀；旧版 uat 目录名含空格，故用 awk 而非 shell 通配）。
#
# 前缀走环境变量，不用 `awk -v`：`-v` 会把安装目录写进 awk 自己的命令行，于是 ps 把 awk
# 本身也匹配进来 —— 清单永远非空，宽限期必然等满，并误报"仍有进程未退出"（2026-09-17 真机
# 实测，多出来的正是 awk 的 pid；用固定清单的用例因为 awk 不出现在清单里，漏掉了这条）。
matching_pids() {
    local prefix="${1}/"
    list_processes \
        | MW_PREINST_MATCH_PREFIX="$prefix" awk 'index($0, ENVIRON["MW_PREINST_MATCH_PREFIX"]) > 0 { print $1 }' \
        | grep -v "^$$\$"
}

# 解析实际安装目录：测试注入 > 包管理器登记的真实路径 > 物化值。
resolve_install_dir() {
    if [ -n "${MW_PREINST_INSTALL_DIR:-}" ]; then
        printf '%s\n' "${MW_PREINST_INSTALL_DIR}"
        return 0
    fi
    local pkg="${DPKG_MAINTSCRIPT_PACKAGE:-}"
    if [ -z "$pkg" ]; then
        local self
        self="$(basename "$0" 2>/dev/null)"
        pkg="${self%.preinst}"
    fi
    if [ -n "$pkg" ] && command -v dpkg >/dev/null 2>&1; then
        local registered
        registered="$(dpkg -L "$pkg" 2>/dev/null | grep -m1 -e '/resources/app\.asar$' | sed -e 's#/resources/app\.asar$##')"
        if [ -n "$registered" ]; then
            printf '%s\n' "$registered"
            return 0
        fi
    fi
    printf '%s\n' "${MW_INSTALL_DIR}"
}

# 交叉校验：安装目录内的应用标识必须与本次安装的包一致，防止误清另一环境。
verify_identity() {
    local dir="$1" app_code=""
    if [ ! -r "${dir}/resources/build-info.json" ]; then
        return 0
    fi
    app_code="$(grep -o '"appCode"[[:space:]]*:[[:space:]]*"[^"]*"' "${dir}/resources/build-info.json" 2>/dev/null | head -1 | sed -E 's/.*"([^"]*)"$/\1/')"
    if [ -z "$app_code" ]; then
        return 0
    fi
    if [ "$app_code" != "$MW_PACKAGE_NAME" ]; then
        log "跳过清理：${dir} 的应用标识为 ${app_code}，与本次安装的包 ${MW_PACKAGE_NAME} 不一致"
        return 1
    fi
    return 0
}

reap() {
    local dir
    dir="$(resolve_install_dir)"
    if [ ! -d "$dir" ]; then
        log "安装目录不存在，按全新安装处理，无需清理：${dir}"
        return 0
    fi
    if ! verify_identity "$dir"; then
        return 0
    fi

    local pids
    pids="$(matching_pids "$dir")"
    if [ -z "$pids" ]; then
        log "没有本环境的旧进程需要清理：${dir}"
        return 0
    fi

    log "清理旧进程（${MW_ENV}，${dir}）：$(printf '%s' "$pids" | tr '\n' ' ')"
    if [ "${MW_PREINST_DRY_RUN:-0}" = "1" ]; then
        log "演练模式：不发送任何信号"
        return 0
    fi

    kill -TERM $pids 2>/dev/null

    local waited=0
    while [ "$waited" -lt "$MW_TERM_GRACE_SECONDS" ]; do
        sleep 1
        waited=$((waited + 1))
        pids="$(matching_pids "$dir")"
        if [ -z "$pids" ]; then
            break
        fi
    done

    if [ -n "$pids" ]; then
        log "宽限期内未退出，强制结束：$(printf '%s' "$pids" | tr '\n' ' ')"
        kill -KILL $pids 2>/dev/null
        sleep 1
    fi

    pids="$(matching_pids "$dir")"
    if [ -n "$pids" ]; then
        log "警告：仍有进程未退出，安装继续：$(printf '%s' "$pids" | tr '\n' ' ')"
    else
        log "旧进程已全部退出，装完后请重新打开客户端"
    fi
    return 0
}

reap || true
exit 0

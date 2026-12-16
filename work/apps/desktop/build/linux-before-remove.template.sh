#!/bin/bash
set -e

# deb 升级/失败回滚、rpm 仍有版本留存时，不卸载新版本依赖的共享服务。
case "$1" in
    remove|purge|0) ;;
    *) exit 0 ;;
esac

mw_install_dir='@MW_INSTALL_DIR@'
mw_sandbox_root="$mw_install_dir/resources/mobile-coder-sandbox"
mw_marker="$mw_sandbox_root/linux-engine-provider"
if [[ ! -f "$mw_marker" ]]; then
    if [[ -f "$mw_install_dir/resources/mobile-coder-runtime/manifest.json" ]]; then
        echo 'MobileWork: 缺少沙箱卸载标记，保留应用文件，请修复安装后重试。' >&2
        exit 1
    fi
    exit 0
fi
case "$(cat "$mw_marker")" in
    opencode) exit 0 ;;
    mobile-coder) ;;
    *) echo 'MobileWork: 沙箱引擎标记无效，卸载中止。' >&2; exit 1 ;;
esac

case "$(uname -m)" in
    x86_64) mw_arch=x64 ;;
    aarch64|arm64) mw_arch=arm64 ;;
    *) echo 'MobileWork: 不支持的沙箱架构，卸载中止。' >&2; exit 1 ;;
esac
mw_uninstaller="$mw_sandbox_root/linux-$mw_arch/install.sh"
[[ -f "$mw_uninstaller" ]] || { echo 'MobileWork: 供方卸载脚本缺失，卸载中止。' >&2; exit 1; }
mw_product=$(sed -n 's/^PRODUCT="\([^"]*\)"$/\1/p' "$mw_uninstaller")
case "$mw_product" in
    MobileWorkSandPub|MobileWorkUatSandPub) ;;
    *) echo 'MobileWork: 供方卸载脚本产品身份无效，卸载中止。' >&2; exit 1 ;;
esac
# 生产/UAT 的服务已拆开，仅同产品的其他安装阻止卸载；未知旧包仍保守保留。
mw_parent=$(dirname "$mw_install_dir")
for mw_manifest in "$mw_parent"/*/resources/mobile-coder-runtime/manifest.json; do
    [[ -f "$mw_manifest" ]] || continue
    if [[ "$mw_manifest" != "$mw_install_dir/resources/mobile-coder-runtime/manifest.json" ]]; then
        mw_other="$(dirname "$(dirname "$mw_manifest")")/mobile-coder-sandbox/linux-$mw_arch/install.sh"
        mw_other_product=$(sed -n 's/^PRODUCT="\([^"]*\)"$/\1/p' "$mw_other" 2>/dev/null || true)
        case "$mw_other_product" in
            MobileWorkSandPub|MobileWorkUatSandPub|MobileWorkSandbox|MobileWorkUatSandbox) [[ "$mw_product" = "$mw_other_product" ]] || continue ;;
        esac
        echo 'MobileWork: 其他安装仍使用沙箱，本次保留共享组件。'
        exit 0
    fi
done
for mw_process in /proc/[0-9]*/exe; do
    mw_executable=$(readlink "$mw_process" 2>/dev/null || true)
    case "$mw_executable" in
        "$mw_install_dir/"*)
            echo 'MobileWork: 请先退出应用及其后台任务，再卸载系统沙箱。' >&2
            exit 1 ;;
    esac
done
/bin/sh "$mw_uninstaller" uninstall

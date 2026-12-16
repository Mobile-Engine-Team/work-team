#!/bin/sh
# deb/rpm 由安装阶段以 root 调用；AppImage 解包后由用户显式 sudo 执行。
set -eu
fail() { echo "MobileWork: $*" >&2; exit 1; }
[ "$#" -eq 0 ] || fail '此入口不接受参数；自定义部署请使用供方 install.sh。'
[ "$(uname -s)" = Linux ] || fail '本安装入口仅支持 Linux。'
case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) fail '不支持的沙箱 CPU 架构。' ;;
esac
bundle=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
[ "$(basename "$bundle")" = "linux-$arch" ] || fail '沙箱资源与本机 CPU 架构不匹配。'
[ "$(id -u)" -eq 0 ] || fail '请使用 sudo sh 执行此安装入口。'
cd "$bundle"
sha256sum -c SHA256SUMS || fail '沙箱安装资源校验失败。'
command -v systemctl >/dev/null 2>&1 || fail '需要 systemd/systemctl。'
# AppImage 自带散文件 Python；deb/rpm 在此前已解压 Python。
if ! command -v python3 >/dev/null 2>&1; then
  PATH="$bundle/../../sidecars/python/bin:$PATH"
  export PATH
fi
command -v python3 >/dev/null 2>&1 || fail '需要 Python 3；请修复随包 Python 或安装系统 python3。'
version=$(python3 -c 'import json; print(json.load(open("manifest.json"))["version"])')
product=$(python3 -c 'import json; print(json.load(open("manifest.json"))["service"].rsplit(".", 1)[0])')
case "$product" in MobileWorkSandPub|MobileWorkUatSandPub) ;; *) fail '沙箱产品身份无效。' ;; esac
package="$product-$version.tar.gz"
md5=$(cat "$package.md5")
state=$(systemctl show "$product.service" --property=LoadState --value) || fail '无法查询 systemd 服务状态。'
case "$state" in
  not-found) mode=install ;;
  loaded)
    service=$(systemctl cat "$product.service") || fail '无法读取已有沙箱服务配置。'
    [ "$(printf '%s\n' "$service" | grep -c '^ExecStart=')" -eq 1 ] && printf '%s\n' "$service" | grep -Fxq "ExecStart=/usr/local/$product/$product-daemon --config /usr/local/$product/sandbox.conf" || fail '发现自定义沙箱部署，请管理员按供方说明升级，避免覆盖其他安装。'
    python3 - "$version" "$product" <<'PY'
import json, sys
with open('/var/lib/' + sys.argv[2] + '/config.json', encoding='utf-8') as f:
    installed = json.load(f)['product_version']
if tuple(map(int, installed.split('.'))) > tuple(map(int, sys.argv[1].split('.'))):
    raise SystemExit('拒绝降级共享沙箱服务；请使用匹配的新客户端。')
PY
    mode=upgrade ;;
  *) fail "服务状态异常: $state" ;;
esac
# 供方安装器负责写系统目录、preload 注册、配置保留以及失败回滚。
/bin/sh "$bundle/install.sh" "$mode" --package "$bundle/$package" --md5 "$md5"
systemctl is-active --quiet "$product.service" || fail '沙箱服务未处于运行状态。'
echo 'MobileWork: 沙箱服务安装完成；引擎启动时将继续验证 gRPC 连接。'

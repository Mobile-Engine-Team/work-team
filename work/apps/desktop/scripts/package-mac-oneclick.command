#!/bin/bash
# 双击入口（Finder 中双击本文件即开始打包），等价于 Windows 的 package-windows-oneclick.bat。
# 实际逻辑在 package-mac-oneclick.sh；需要指定环境 / 开 CDP / 保留开发者工具时请用命令行：
#   ./package-mac-oneclick.sh uat --cdp --keep-devtools
cd "$(dirname "$0")"
./package-mac-oneclick.sh "$@"
code=$?
echo
[ "$code" -ne 0 ] && echo "[FAIL] Exit code: $code"
read -r -p '按 Enter 键关闭窗口…' _
exit "$code"

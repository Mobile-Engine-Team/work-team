#!/bin/bash
set +x
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
bash "$SCRIPT_DIR/sign-mac-package.sh" "$@"
result=$?
if [[ -t 0 && " ${*} " != *" --help "* && " ${*} " != *" --dry-run "* ]]; then
  read -r -p '按回车关闭窗口…' ignored
fi
exit "$result"

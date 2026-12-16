#!/usr/bin/env bash
# =============================================================================
# prepare-libreoffice-mirror.sh
#
# 在外网机器上运行，下载指定平台的 LibreOffice 安装包，并给出上传到内网
# Artifactory 的命令。CI 构建时通过 MOBILEWORK_LIBREOFFICE_MIRROR 环境变量
# 指向内网镜像，prepare-sidecar.mjs 自动从该地址下载而不再访问外网 TUNA 镜像。
#
# LibreOffice 是可选 sidecar（用于服务端 ppt/pptx/pptm → PDF 转换预览），
# 缺失时构建不会失败，只是该功能不可用。
#
# 用法:
#   ./scripts/lingji/prepare-libreoffice-mirror.sh <platform> <arch> [output-dir]
#
# 示例（下载单一平台）:
#   ./scripts/lingji/prepare-libreoffice-mirror.sh linux x64
#   ./scripts/lingji/prepare-libreoffice-mirror.sh darwin arm64
#
# 示例（下载全部平台）:
#   ./scripts/lingji/prepare-libreoffice-mirror.sh all
#
# 产物:
#   output/libreoffice-mirror/ 目录下按 stable/{ver}/{subdir}/{filename} 摆放，
#   和 prepare-sidecar.mjs 的 URL 拼接逻辑一致，可直接上传到 Artifactory。
#
# 上传到内网 Artifactory 后的目录结构:
#   http://artifact.nc.rdcloud.4c.hq.cmcc:80/artifactory/mobile-work-client/libreoffice/
#     stable/<ver>/
#       deb/x86_64/LibreOffice_<ver>_Linux_x86-64_deb.tar.gz
#       deb/aarch64/LibreOffice_<ver>_Linux_aarch64_deb.tar.gz
#       mac/aarch64/LibreOffice_<ver>_MacOS_aarch64.dmg
#       win/x86_64/LibreOffice_<ver>_Win_x86-64.msi
#
# 环境变量（可覆盖版本号）:
#   LOVERSION     LibreOffice 版本（默认从 constants.json 读取）
#   LO_MIRROR     下载源（默认清华 TUNA 镜像）
# =============================================================================

set -euo pipefail

usage() {
  echo "Usage: $0 <platform> <arch> [output-dir]" >&2
  echo "        $0 all                         下载全部四平台" >&2
  exit 1
}

# ── 参数解析 ─────────────────────────────────────────────────────────────────

PLATFORM="${1:-}"
ARCH="${2:-}"
OUTPUT_DIR="${3:-$(cd "$(dirname "$0")/../.." && pwd)/output/libreoffice-mirror}"

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

ALL_PLATFORMS=false
if [ "$PLATFORM" = "all" ]; then
  ALL_PLATFORMS=true
elif [ -z "$PLATFORM" ] || [ -z "$ARCH" ]; then
  usage
fi

# ── 路径 ─────────────────────────────────────────────────────────────────────

TMPDIR="${TMPDIR:-/tmp}"
WORK_DIR="$(mktemp -d "$TMPDIR/mw-lo-XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

mkdir -p "$OUTPUT_DIR"

# ── 版本号 ───────────────────────────────────────────────────────────────────

if [ -z "${LOVERSION:-}" ]; then
  LOVERSION="$(node -e "try{console.log(JSON.parse(require('fs').readFileSync('$REPO_ROOT/constants.json','utf8')).libreofficeVersion?.trim()||'25.8.7')}catch(e){console.log('25.8.7')}" 2>/dev/null)"
fi
LO_MIRROR="${LO_MIRROR:-https://mirrors.tuna.tsinghua.edu.cn/libreoffice/libreoffice/}"
LO_MIRROR="${LO_MIRROR%/}/"

# ── 内网 Artifactory 信息（仅用于打印上传命令）───────────────────────────────

ART_BASE="${ART_BASE:-http://artifact.nc.rdcloud.4c.hq.cmcc:80/artifactory/mobile-work-client/libreoffice}"
ART_AUTH="${ART_AUTH:-xaw8ep4wgihy:Zs3p2o6uw1q8}"

# ── 平台资产映射 ─────────────────────────────────────────────────────────────
# 与 prepare-sidecar.mjs:984-1001 中 loAsset 的映射完全一致，修改版本号时同步更新。

declare -A LO_ASSETS
LO_ASSETS["linux-x64"]="deb/x86_64|LibreOffice_${LOVERSION}_Linux_x86-64_deb.tar.gz"
LO_ASSETS["linux-arm64"]="deb/aarch64|LibreOffice_${LOVERSION}_Linux_aarch64_deb.tar.gz"
LO_ASSETS["darwin-arm64"]="mac/aarch64|LibreOffice_${LOVERSION}_MacOS_aarch64.dmg"
LO_ASSETS["win32-x64"]="win/x86_64|LibreOffice_${LOVERSION}_Win_x86-64.msi"

# ── 下载函数 ─────────────────────────────────────────────────────────────────

download_one() {
  local key="$1"
  local asset="${LO_ASSETS[$key]}"
  if [ -z "$asset" ]; then
    echo "ERROR: 不支持的平台/架构组合: $key" >&2
    return 1
  fi

  local subdir="${asset%%|*}"
  local filename="${asset##*|}"
  local url="${LO_MIRROR}stable/${LOVERSION}/${subdir}/${filename}"
  local outdir="$OUTPUT_DIR/stable/${LOVERSION}/${subdir}"
  local outfile="$outdir/$filename"

  mkdir -p "$outdir"

  echo ""
  echo "=== $key ==="
  echo "    下载: $url"
  echo "    保存: $outfile"

  if [ -f "$outfile" ]; then
    echo "    已存在，跳过下载"
    return 0
  fi

  curl -fSL --retry 3 --retry-delay 5 -o "$outfile" "$url" || {
    echo "ERROR: 下载失败 — 请检查网络或版本号 $LOVERSION" >&2
    return 1
  }

  local size
  size="$(du -h "$outfile" | cut -f1)"
  echo "    完成 ($size)"
}

# ── 执行下载 ─────────────────────────────────────────────────────────────────

echo "=== LibreOffice 内网镜像准备 ==="
echo "    版本: $LOVERSION"
echo "    下载源: $LO_MIRROR"
echo "    产物目录: $OUTPUT_DIR"
echo ""

FAILED=0

if $ALL_PLATFORMS; then
  for key in "${!LO_ASSETS[@]}"; do
    download_one "$key" || FAILED=$((FAILED + 1))
  done
else
  download_one "$PLATFORM-$ARCH" || FAILED=$((FAILED + 1))
fi

echo ""

if [ "$FAILED" -gt 0 ]; then
  echo "=== 下载失败 ($FAILED 项) ==="
  exit 1
fi

# ── 打印上传命令 ─────────────────────────────────────────────────────────────

cat <<UPLOAD

=== 下载完成 ===
产物目录: $OUTPUT_DIR

上传到内网 Artifactory（复制粘贴即可，逐个上传）:

UPLOAD

upload_one() {
  local key="$1"
  local asset="${LO_ASSETS[$key]}"
  [ -z "$asset" ] && return
  local subdir="${asset%%|*}"
  local filename="${asset##*|}"
  local localfile="$OUTPUT_DIR/stable/${LOVERSION}/${subdir}/$filename"
  [ -f "$localfile" ] || return
  echo "curl -u '$ART_AUTH' -T '$localfile' '${ART_BASE}/stable/${LOVERSION}/${subdir}/$filename'"
}

if $ALL_PLATFORMS; then
  for key in linux-x64 linux-arm64 darwin-arm64 win32-x64; do
    upload_one "$key"
  done
else
  upload_one "$PLATFORM-$ARCH"
fi

cat <<UPLOAD

上传完成后，CI 脚本中的 MOBILEWORK_LIBREOFFICE_MIRROR 指向:
  ${ART_BASE}/
prepare-sidecar.mjs 会自动拼接 stable/${LOVERSION}/{subdir}/{filename} 进行下载。

LO 版本升级时重新运行此脚本，然后将新版本包上传到 Artifactory 即可。
版本号在 constants.json 的 libreofficeVersion 字段。
UPLOAD

#!/usr/bin/env bash
#
# CI helper: download the OFFICIAL prebuilt ripgrep / uv binaries for the given
# platform+arch (instead of building them from source), and append RIPGREP_BIN
# / UV_BIN to $GITHUB_ENV so prepare-sidecar.mjs stages them without needing Rust.
#
#   ./ci-fetch-prebuilt-bins.sh <mac|linux|win> <x64|arm64>
#
# Works under Git Bash on Windows runners too. Uses each project's official releases;
# versions are resolved to "latest" via the GitHub API (override with
# RIPGREP_TAG / UV_TAG). Requires curl + tar (+ unzip on Windows/zip assets).
set -euo pipefail

PLATFORM="${1:?usage: ci-fetch-prebuilt-bins.sh <mac|linux|win> <x64|arm64>}"
ARCH="${2:?missing arch}"
OUT="${OUT:-$PWD/_prebuilt}"
mkdir -p "$OUT"

latest_tag() { # <owner/repo>
  # Capture the whole API response FIRST — piping curl straight into `grep -m1` makes
  # grep close the pipe early, so curl aborts with "(23) Failure writing output".
  # `${auth[@]+...}` 而非 `"${auth[@]}"`：bash 3.2（macOS 自带）在 set -u 下展开空数组
  # 会报 unbound variable，本地一键打包脚本（package-mac/linux-oneclick.sh）会调到这里。
  local auth=() json
  [ -n "${GITHUB_TOKEN:-}" ] && auth=(-H "Authorization: Bearer $GITHUB_TOKEN")
  json=$(curl -fsSL ${auth[@]+"${auth[@]}"} "https://api.github.com/repos/$1/releases/latest")
  printf '%s' "$json" | grep -oE '"tag_name"[[:space:]]*:[[:space:]]*"[^"]+"' | head -n1 \
    | sed -E 's/.*"([^"]+)"$/\1/'
}

emit() { # <NAME> <path>
  echo "$1=$2"
  [ -n "${GITHUB_ENV:-}" ] && echo "$1=$2" >> "$GITHUB_ENV" || true
}

fetch() { # <url> <outfile>
  echo "[prebuilt] GET $1"
  curl -fsSL "$1" -o "$2"
}

# Extract an archive (tar.gz or zip) into a fresh dir and echo that dir.
extract() { # <archive> <destname>
  local dir="$OUT/$2"; rm -rf "$dir"; mkdir -p "$dir"
  case "$1" in
    # bsdtar (the `tar` on Windows/macOS runners) extracts zips; fall back to unzip.
    *.zip) if command -v unzip >/dev/null 2>&1; then unzip -q "$1" -d "$dir"; else tar -xf "$1" -C "$dir"; fi ;;
    *)     tar -xzf "$1" -C "$dir" ;;
  esac
  echo "$dir"
}

exe=""; [ "$PLATFORM" = "win" ] && exe=".exe"

# ── ripgrep ──────────────────────────────────────────────────────────────────
# target triples; version IS in the asset name so we resolve the tag.
case "$PLATFORM/$ARCH" in
  linux/x64)  rg_t=x86_64-unknown-linux-musl;   rg_ext=tar.gz ;;
  linux/arm64) rg_t=aarch64-unknown-linux-gnu;  rg_ext=tar.gz ;;
  mac/arm64)  rg_t=aarch64-apple-darwin;        rg_ext=tar.gz ;;
  mac/x64)    rg_t=x86_64-apple-darwin;         rg_ext=tar.gz ;;
  win/x64)    rg_t=x86_64-pc-windows-msvc;       rg_ext=zip ;;
  *) echo "unsupported $PLATFORM/$ARCH for ripgrep" >&2; exit 2 ;;
esac
rg_tag="${RIPGREP_TAG:-$(latest_tag BurntSushi/ripgrep)}"
rg_asset="ripgrep-${rg_tag}-${rg_t}.${rg_ext}"
fetch "https://github.com/BurntSushi/ripgrep/releases/download/${rg_tag}/${rg_asset}" "$OUT/rg.$rg_ext"
rg_dir=$(extract "$OUT/rg.$rg_ext" ripgrep)
emit RIPGREP_BIN "$(find "$rg_dir" -type f -name "rg$exe" | head -1)"

# ── uv ───────────────────────────────────────────────────────────────────────
# uv asset names have NO version → latest/download works directly.
case "$PLATFORM/$ARCH" in
  linux/x64)  uv_t=x86_64-unknown-linux-gnu;  uv_ext=tar.gz ;;
  linux/arm64) uv_t=aarch64-unknown-linux-gnu; uv_ext=tar.gz ;;
  mac/arm64)  uv_t=aarch64-apple-darwin;      uv_ext=tar.gz ;;
  mac/x64)    uv_t=x86_64-apple-darwin;       uv_ext=tar.gz ;;
  win/x64)    uv_t=x86_64-pc-windows-msvc;     uv_ext=zip ;;
  *) echo "unsupported $PLATFORM/$ARCH for uv" >&2; exit 2 ;;
esac
uv_base="${UV_TAG:+https://github.com/astral-sh/uv/releases/download/$UV_TAG}"
uv_base="${uv_base:-https://github.com/astral-sh/uv/releases/latest/download}"
fetch "${uv_base}/uv-${uv_t}.${uv_ext}" "$OUT/uv.$uv_ext"
uv_dir=$(extract "$OUT/uv.$uv_ext" uv)
emit UV_BIN "$(find "$uv_dir" -type f -name "uv$exe" | head -1)"

echo "[prebuilt] done ($PLATFORM/$ARCH): rg=$rg_tag uv=${UV_TAG:-latest}"

#!/usr/bin/env python3
"""Pack ai-ppt-generation bundle for Mobile Work (mobile-coder).

Includes runtime essentials only (SKILL + scripts + vendor + themes/assets…).
Excludes bulky demos, template mirrors, sample projects, caches, and generated PPTX.

Usage:
  python scripts/pack_mobile_work.py
  # → dist/ai-ppt-generation-mobile-work-v1.0.zip  (version from VERSION or --version)

Branch packs — keep history with a date-time folder (do not overwrite old zips):
  python scripts/pack_mobile_work.py \\
    --output dist/branches/<branch-slug>/<yyyyMMdd-HHmmss>/ai-ppt-generation-mobile-work-v1.0.zip

Alternate install name (when MW cannot load a second pack named ai-ppt-generation):
  # name = kebab-case only (a-z 0-9 -); version tag is separate (--version)
  python scripts/pack_mobile_work.py --skill-name ai-ppt-generation-v2 --version 2.0 \\
    --output dist/branches/<slug>/<ts>/ai-ppt-generation-v2-mobile-work-v2.0.zip
  # See MOBILE_WORK.md 「打包事项」.
"""
from __future__ import annotations

import argparse
import re
import zipfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

ROOT_FILES = (
    "SKILL.md",
    "SPEC.md",
    "README.md",
    "LICENSE",
    "requirements.txt",
    "MOBILE_WORK.md",
    "VERSION",
    "CHANGELOG.md",
)

INCLUDE_DIRS = (
    "scripts",
    "html",
    "references",
    "themes",
    "templates",
    "recipes",
    "assets",
)

SKIP_DIR_NAMES = {
    "__pycache__",
    ".git",
    ".cursor",
    "node_modules",
    "backup",
    "exports",
    "svg_output",
    ".pytest_cache",
}

SKIP_FILE_SUFFIXES = {".pyc", ".pyo", ".pptx", ".zip"}

# Public build: no credentials shipped and none requested — image generation and
# image understanding run on the host (ImageGen / Read), not a skill gateway.
SKIP_FILE_NAMES = {
    "vl_skill_config.json",  # legacy local plaintext (deprecated, never pack)
    "vl_skill_config.runtime.json",  # retired runtime cache (never pack)
}

SKIP_SCRIPTS = {
    "scripts/_gen_six_templates.py",
    "scripts/pack_workbuddy.py",  # legacy name
}

# Underscore helpers normally skipped；当前无随包保留的下划线脚本。
KEEP_UNDERSCORE_SCRIPTS: set[str] = set()

# Repo-side QA after MW delivery — not part of PPT generation skill.
SKIP_REPO_REVIEW = {
    "references/execution-review.md",
    "references/fix-log.md",
}


def should_skip(path: Path, rel: Path) -> bool:
    if set(rel.parts) & SKIP_DIR_NAMES:
        return True
    if path.suffix.lower() in SKIP_FILE_SUFFIXES:
        return True
    if path.name == ".DS_Store":
        return True
    if rel.as_posix() in SKIP_SCRIPTS:
        return True
    if path.name in SKIP_FILE_NAMES:
        return True
    if rel.as_posix() in SKIP_REPO_REVIEW:
        return True
    # Only top-level scratch helpers scripts/_*.py — NEVER skip nested packages'
    # __init__.py（文件名也以 "_" 开头）。
    if (
        len(rel.parts) == 2
        and rel.parts[0] == "scripts"
        and path.name.startswith("_")
        and path.suffix == ".py"
        and rel.as_posix() not in KEEP_UNDERSCORE_SCRIPTS
    ):
        return True
    return False


# convert/svg_to_pptx 已退役；vendor 仅保留壳层画布契约等薄依赖。
REQUIRED_VENDOR_INITS = (
    "scripts/vendor/canvas_contract.py",
)


def collect_files() -> list[tuple[Path, str]]:
    files: list[tuple[Path, str]] = []
    for name in ROOT_FILES:
        p = ROOT / name
        if p.is_file():
            files.append((p, name.replace("\\", "/")))

    for dname in INCLUDE_DIRS:
        base = ROOT / dname
        if not base.is_dir():
            continue
        for p in base.rglob("*"):
            if not p.is_file():
                continue
            rel = p.relative_to(ROOT)
            if should_skip(p, rel):
                continue
            files.append((p, rel.as_posix()))

    seen: set[str] = set()
    out: list[tuple[Path, str]] = []
    for p, arc in files:
        if arc in seen:
            continue
        seen.add(arc)
        out.append((p, arc))
    return out


def assert_vendor_export_ready(items: list[tuple[Path, str]]) -> None:
    """Fail pack if required vendor thin deps are missing from the zip."""
    arcs = {arc for _, arc in items}
    missing = [p for p in REQUIRED_VENDOR_INITS if p not in arcs]
    if missing:
        raise SystemExit(
            "PACK ERROR: required vendor files missing from zip:\n  - "
            + "\n  - ".join(missing)
        )


DEFAULT_SKILL_NAME = "ai-ppt-generation"
# MW: name = lowercase letters, digits, hyphens only; must match folder name
_SKILL_NAME_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


def read_skill_version() -> str:
    """Skill release version for zip naming (e.g. 1.0 → v1.0)."""
    vf = ROOT / "VERSION"
    if vf.is_file():
        ver = vf.read_text(encoding="utf-8").strip().splitlines()[0].strip()
        if ver:
            return ver.lstrip("vV")
    return "1.0"


def rewrite_skill_identity(text: str, skill_name: str) -> str:
    """Rewrite packed docs so folder/name/slash-cmd match --skill-name.

    Protects occurrences that already equal ``skill_name`` so packing
    ``ai-ppt-skill-v2`` does not turn docs into ``ai-ppt-skill-v2-v2``.
    """
    if skill_name == DEFAULT_SKILL_NAME:
        return text
    placeholder = "\0__PACK_SKILL_NAME__\0"
    protected = text.replace(skill_name, placeholder)
    rewritten = protected.replace(DEFAULT_SKILL_NAME, skill_name)
    return rewritten.replace(placeholder, skill_name)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--version",
        default=None,
        help="Skill version tag without leading v (default: VERSION file or 1.0)",
    )
    ap.add_argument(
        "--skill-name",
        default=DEFAULT_SKILL_NAME,
        help=(
            "Install identity / zip root folder / SKILL.md name "
            f"(kebab-case a-z0-9- only; default: {DEFAULT_SKILL_NAME}). "
            "Must match zip root folder. Use e.g. ai-ppt-generation-v2 when MW "
            "cannot load two packs named ai-ppt-generation (no dots in name)."
        ),
    )
    ap.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Output zip path (default: dist/<skill-name>-mobile-work-v<ver>.zip)",
    )
    args = ap.parse_args()
    skill_name = (args.skill_name or DEFAULT_SKILL_NAME).strip()
    if not _SKILL_NAME_RE.fullmatch(skill_name):
        raise SystemExit(
            f"PACK ERROR: --skill-name must be kebab-case "
            f"(lowercase letters, digits, hyphens only; no dots), got: {skill_name!r}"
        )
    version = (args.version or read_skill_version()).lstrip("vV")
    ver_tag = f"v{version}"
    out: Path = args.output or (
        ROOT / "dist" / f"{skill_name}-mobile-work-{ver_tag}.zip"
    )
    out.parent.mkdir(parents=True, exist_ok=True)

    items = collect_files()
    assert_vendor_export_ready(items)
    # Folder name MUST match SKILL.md `name` (kebab-case only)
    prefix = skill_name
    identity_arcs = {"SKILL.md", "MOBILE_WORK.md", "README.md"}
    # When --version overrides VERSION file, keep packed VERSION in sync.
    version_override = args.version is not None
    total = 0
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for src, arc in items:
            dest = f"{prefix}/{arc}"
            if arc == "VERSION" and version_override:
                body = f"{version}\n"
                zf.writestr(dest, body.encode("utf-8"))
                total += len(body.encode("utf-8"))
            elif arc in identity_arcs and skill_name != DEFAULT_SKILL_NAME:
                body = rewrite_skill_identity(
                    src.read_text(encoding="utf-8"), skill_name
                )
                zf.writestr(dest, body.encode("utf-8"))
                total += len(body.encode("utf-8"))
            else:
                zf.write(src, dest)
                total += src.stat().st_size
        meta = (
            f"packed_at={datetime.now().isoformat(timespec='seconds')}\n"
            f"version={ver_tag}\n"
            f"target=mobile-work\n"
            f"skill_name={skill_name}\n"
            f"author=黄彩云\n"
            f"files={len(items)}\n"
            f"bytes_uncompressed={total}\n"
            f"install_project=.mobile-coder/skills/{skill_name}/\n"
            f"install_global=~/.config/mobile-coder/skills/{skill_name}/\n"
        )
        zf.writestr(f"{prefix}/PACK_INFO.txt", meta)

    mb = out.stat().st_size / (1024 * 1024)
    print(
        f"OK: {out} ({len(items)} files, {mb:.1f} MB zip, {ver_tag}, "
        f"skill_name={skill_name})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

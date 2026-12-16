#!/usr/bin/env python3
"""Sync usable WorkBuddy avatars into MobileWork expert packages.

The script is intentionally conservative:
- only compares packages with the same slug;
- only copies image paths explicitly referenced by WorkBuddy/current package
  metadata;
- never borrows images from a fuzzy-matched different package.

Without --fix it audits and prints a JSON summary. With --fix it updates only
top-level expert.json avatar_url fields and copied avatar files.
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
from pathlib import Path
from typing import Any

try:
    from PIL import Image
except Exception:  # pragma: no cover - environment guard
    Image = None

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[2]
DEFAULT_SOURCE_ROOT = REPO_ROOT.parent.parent / "experts" / "WorkBuddy2MobileWorkAgent"
DEFAULT_WORKBUDDY_ROOT = Path.home() / ".workbuddy" / "plugins" / "marketplaces" / "experts" / "plugins"

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"}
IMAGE_FIELDS = {"avatar", "avatar_url", "avatarUrl", "icon", "logo"}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, default=DEFAULT_SOURCE_ROOT)
    parser.add_argument("--workbuddy-root", type=Path, default=DEFAULT_WORKBUDDY_ROOT)
    parser.add_argument("--fix", action="store_true", help="copy candidates and update expert.json")
    parser.add_argument(
        "--check",
        action="store_true",
        help="exit non-zero when an explicit top avatar is missing or low-information",
    )
    return parser.parse_args()


def read_json(path: Path) -> dict[str, Any] | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def write_json(path: Path, data: dict[str, Any]) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def safe_image_rel(value: Any) -> str:
    raw = str(value or "").strip()
    if not raw or "\0" in raw or "://" in raw:
        return ""
    rel = Path(raw)
    if rel.is_absolute() or ".." in rel.parts:
        return ""
    if rel.suffix.lower() not in IMAGE_EXTS:
        return ""
    return rel.as_posix()


def collect_image_refs(value: Any) -> list[str]:
    refs: list[str] = []
    if isinstance(value, dict):
        for key, child in value.items():
            if key in IMAGE_FIELDS:
                rel = safe_image_rel(child)
                if rel:
                    refs.append(rel)
            refs.extend(collect_image_refs(child))
    elif isinstance(value, list):
        for child in value:
            refs.extend(collect_image_refs(child))
    return refs


def package_jsons(package_dir: Path) -> list[Path]:
    return [
        package_dir / ".codebuddy-plugin" / "plugin.json",
        package_dir / ".workbuddy-plugin" / "plugin.json",
        package_dir / "plugin.json",
    ]


def image_stats(path: Path) -> dict[str, float | int | bool | str]:
    if path.suffix.lower() == ".svg":
        return {"svg": True, "lowInformation": path.stat().st_size == 0}
    if Image is None:
        return {"error": "Pillow is not available", "lowInformation": False}
    try:
        image = Image.open(path).convert("RGBA").resize((64, 64))
    except Exception as exc:
        return {"error": str(exc), "lowInformation": True}

    pixels = [pixel for pixel in image.getdata() if pixel[3] > 16]
    if not pixels:
        return {"opaqueRatio": 0, "mean": 0, "std": 0, "colorBuckets": 0, "lowInformation": True}

    luminance = [0.2126 * r + 0.7152 * g + 0.0722 * b for r, g, b, _a in pixels]
    mean = sum(luminance) / len(luminance)
    variance = sum((item - mean) ** 2 for item in luminance) / len(luminance)
    std = math.sqrt(variance)
    dark_ratio = sum(item < 24 for item in luminance) / len(luminance)
    color_buckets = {(r // 16, g // 16, b // 16) for r, g, b, _a in pixels}
    low_information = (std < 3 and len(color_buckets) <= 2) or (mean < 28 and std < 14) or dark_ratio > 0.96
    return {
        "opaqueRatio": round(len(pixels) / 4096, 4),
        "mean": round(mean, 2),
        "std": round(std, 2),
        "darkRatio": round(dark_ratio, 4),
        "colorBuckets": len(color_buckets),
        "lowInformation": low_information,
    }


def is_usable_image(path: Path) -> bool:
    if not path.is_file() or path.suffix.lower() not in IMAGE_EXTS:
        return False
    return not bool(image_stats(path).get("lowInformation"))


def current_top_status(package_dir: Path, manifest: dict[str, Any]) -> dict[str, Any]:
    rel = safe_image_rel(manifest.get("avatar_url"))
    if not rel:
        return {"kind": "missing", "rel": ""}
    avatar_path = package_dir / rel
    if not avatar_path.exists():
        return {"kind": "missing-file", "rel": rel}
    stats = image_stats(avatar_path)
    if stats.get("lowInformation"):
        return {"kind": "low-information", "rel": rel, "stats": stats}
    return {"kind": "ok", "rel": rel, "stats": stats}


def candidate_refs(workbuddy_package_dir: Path, source_manifest: dict[str, Any]) -> list[tuple[str, Path]]:
    refs: list[str] = []
    for json_path in package_jsons(workbuddy_package_dir):
        plugin_json = read_json(json_path)
        if plugin_json:
            refs.extend(collect_image_refs(plugin_json))
    refs.extend(ref for ref in collect_image_refs(source_manifest) if ref != safe_image_rel(source_manifest.get("avatar_url")))

    seen: set[str] = set()
    candidates: list[tuple[str, Path]] = []
    for ref in refs:
        if ref in seen:
            continue
        seen.add(ref)
        candidate = workbuddy_package_dir / ref
        if is_usable_image(candidate):
            candidates.append((ref, candidate))
    return candidates


def copy_candidate(source_package_dir: Path, ref: str, candidate: Path) -> str:
    target_rel = Path(ref)
    if target_rel.parts[0] != "avatars":
        target_rel = Path("avatars") / candidate.name
    target_path = source_package_dir / target_rel
    target_path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(candidate, target_path)
    return target_rel.as_posix()


def process_package(package_dir: Path, workbuddy_root: Path, fix: bool) -> dict[str, Any] | None:
    manifest_path = package_dir / "expert.json"
    manifest = read_json(manifest_path)
    if not manifest:
        return None

    slug = package_dir.name
    status = current_top_status(package_dir, manifest)
    workbuddy_package_dir = workbuddy_root / slug
    candidates = candidate_refs(workbuddy_package_dir, manifest) if workbuddy_package_dir.exists() else []

    action = "none"
    chosen_rel = ""
    if status["kind"] != "ok":
        if candidates:
            chosen_ref, chosen_path = candidates[0]
            chosen_rel = chosen_ref
            action = "would-copy"
            if fix:
                chosen_rel = copy_candidate(package_dir, chosen_ref, chosen_path)
                manifest["avatar_url"] = chosen_rel
                write_json(manifest_path, manifest)
                action = "copied"
        elif manifest.get("avatar_url"):
            action = "would-remove"
            if fix:
                manifest.pop("avatar_url", None)
                write_json(manifest_path, manifest)
                action = "removed"

    return {
        "slug": slug,
        "type": manifest.get("type"),
        "name": manifest.get("name"),
        "status": status,
        "candidateCount": len(candidates),
        "action": action,
        "chosen": chosen_rel,
    }


def main() -> int:
    args = parse_args()
    if not args.source_root.exists():
        raise SystemExit(f"source root not found: {args.source_root}")
    if not args.workbuddy_root.exists():
        raise SystemExit(f"WorkBuddy root not found: {args.workbuddy_root}")

    results = []
    for entry in sorted(args.source_root.iterdir()):
        if entry.is_dir():
            result = process_package(entry, args.workbuddy_root, args.fix)
            if result:
                results.append(result)

    explicit_issues = [item for item in results if item["status"]["kind"] in {"missing-file", "low-information"}]
    missing_top = [item for item in results if item["status"]["kind"] == "missing"]
    actions = [item for item in results if item["action"] != "none"]
    summary = {
        "sourceRoot": str(args.source_root),
        "workbuddyRoot": str(args.workbuddy_root),
        "fix": args.fix,
        "packages": len(results),
        "experts": sum(1 for item in results if item["type"] == "expert"),
        "teams": sum(1 for item in results if item["type"] == "team"),
        "missingTop": len(missing_top),
        "explicitIssues": len(explicit_issues),
        "actions": actions,
        "explicitIssueSlugs": [item["slug"] for item in explicit_issues],
        "missingTopSlugs": [item["slug"] for item in missing_top],
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))

    if args.check and explicit_issues:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

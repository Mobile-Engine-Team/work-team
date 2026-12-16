#!/usr/bin/env python3
"""公众版生图入口（已禁用独立网关）。

对标 teleagent_pptx：配图由宿主 **ImageGen** 工具完成并落盘到 ``images/``。
本模块只保留 ``ImageGenError`` / ``generate_image`` 符号，调用即失败并给出 ACT，
兼容旧 import 与单测；不含任何网关地址、签名或轮询实现。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from image_gen_config import can_image_gen

_ACT = (
    "PUBLIC_HOST_VISION: 公众版禁止独立生图网关。"
    "请用宿主 ImageGen 工具生成并落盘到 images/slide-{页}-{主题}.png"
    "（见 references/image-gen.md；禁 mobilework_auth / 禁 aippt_image_gen_*）"
)


class ImageGenError(RuntimeError):
    """生图链路失败（公众版固定为禁用网关）。"""


def generate_image(
    prompt: str,
    output_path: str | Path,
    *,
    width: int = 1280,
    height: int = 720,
) -> Path:
    """固定失败：公众版必须用宿主 ImageGen。"""
    del prompt, output_path, width, height
    if not can_image_gen():
        raise ImageGenError(_ACT)
    raise ImageGenError(_ACT)


def generate_image_with_retry(
    prompt: str,
    output_path: str | Path,
    *,
    width: int = 1280,
    height: int = 720,
    retries: int = 1,
) -> Path:
    """签名兼容；不重试禁用网关。"""
    del retries
    return generate_image(prompt, output_path, width=width, height=height)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="DISABLED on public: use host ImageGen (see references/image-gen.md)"
    )
    parser.add_argument("--prompt")
    parser.add_argument("--out")
    parser.add_argument("--width", type=int, default=1280)
    parser.add_argument("--height", type=int, default=720)
    parser.add_argument("--retry", type=int, default=1)
    args = parser.parse_args()
    try:
        path = generate_image_with_retry(
            args.prompt or "",
            args.out or "",
            width=args.width,
            height=args.height,
            retries=args.retry,
        )
    except ImageGenError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        print("ACT=请改用宿主 ImageGen 工具生图，落盘到项目 images/", file=sys.stderr)
        return 2
    print(f"OK: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

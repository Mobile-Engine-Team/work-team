"""公众版：不走独立文生图网关。

对标 teleagent_pptx：配图由宿主 **ImageGen** 工具完成（见 ``references/image-gen.md``）。
本模块保留 ``can_image_gen`` / ``load_image_gen_config`` 符号供旧调用方 import，
但 ``can_image_gen()`` 恒为 False，禁止 ``scripts/image_gen.py`` 打网关。
"""
from __future__ import annotations


def load_image_gen_config() -> dict[str, str | int]:
    """兼容旧签名；公众版不返回可用网关凭据。"""
    return {
        "base_url": "",
        "appid": "",
        "appkey": "",
        "poll_interval_seconds": 5,
        "max_attempts": 60,
        "env": "host",
    }


def can_image_gen() -> bool:
    """公众版禁止脚本生图；请用宿主 ImageGen。"""
    return False

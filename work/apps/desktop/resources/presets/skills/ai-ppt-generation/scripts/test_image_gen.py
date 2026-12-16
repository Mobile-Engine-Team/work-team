#!/usr/bin/env python3
"""公众版生图：网关已禁用；校验 can_image_gen 恒假与误调用失败。"""
from __future__ import annotations

import os
import unittest
from pathlib import Path
from unittest import mock

import image_gen
from image_gen_config import can_image_gen, load_image_gen_config


class ConfigTests(unittest.TestCase):
    def test_public_never_enables_gateway(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=True):
            cfg = load_image_gen_config()
        self.assertEqual(cfg.get("env"), "host")
        self.assertEqual(cfg.get("base_url"), "")
        self.assertFalse(can_image_gen())

    def test_auth_env_ignored(self) -> None:
        """即使注入旧 aippt_image_gen_*，公众版仍禁止脚本网关。"""
        with mock.patch.dict(
            os.environ,
            {
                "aippt_image_gen_url": "http://172.16.251.142:9050/qw",
                "aippt_image_gen_appid": "generimg",
                "aippt_image_gen_appkey": "dummy-key",
            },
            clear=True,
        ):
            cfg = load_image_gen_config()
            self.assertEqual(cfg.get("env"), "host")
            self.assertFalse(can_image_gen())
            self.assertEqual(cfg.get("appid"), "")


class ClientUnitTests(unittest.TestCase):
    def test_generate_refuses_with_host_act(self) -> None:
        with self.assertRaises(image_gen.ImageGenError) as ctx:
            image_gen.generate_image("a flat blue icon", Path("x.png"))
        self.assertIn("PUBLIC_HOST_VISION", str(ctx.exception))
        self.assertIn("ImageGen", str(ctx.exception))

    def test_empty_prompt_also_refused_by_gate(self) -> None:
        # Gate runs before empty-prompt check when can_image_gen is False.
        with self.assertRaises(image_gen.ImageGenError) as ctx:
            image_gen.generate_image("  ", Path("x.png"))
        self.assertIn("PUBLIC_HOST_VISION", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()

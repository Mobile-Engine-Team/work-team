#!/usr/bin/env python3
"""K01 regression: _progress_pct must not treat quantity metrics as percentages."""

from __future__ import annotations

import unittest

from beta_layouts import _progress_pct


class ProgressPctTests(unittest.TestCase):
    def test_quantity_metrics_are_not_pct(self) -> None:
        for metric in ("2名专员", "2 名", "6周", "6 周", "8万元", "8万", "3人", "12天"):
            with self.subTest(metric=metric):
                self.assertIsNone(_progress_pct({"metric": metric}))

    def test_explicit_percent_in_metric(self) -> None:
        self.assertEqual(_progress_pct({"metric": "85%"}), 85.0)
        self.assertEqual(_progress_pct({"metric": "100％"}), 100.0)
        self.assertEqual(_progress_pct({"metric": "0%"}), 0.0)

    def test_explicit_percent_in_desc(self) -> None:
        self.assertEqual(_progress_pct({"desc": "完成率约 72%"}), 72.0)
        self.assertIsNone(_progress_pct({"desc": "投入 8 万元预算"}))

    def test_progress_field_bare_number(self) -> None:
        self.assertEqual(_progress_pct({"progress": "40"}), 40.0)
        self.assertEqual(_progress_pct({"pct": "100"}), 100.0)
        self.assertIsNone(_progress_pct({"progress": "2名"}))

    def test_absent_returns_none(self) -> None:
        self.assertIsNone(_progress_pct({}))
        self.assertIsNone(_progress_pct({"metric": "", "desc": ""}))


if __name__ == "__main__":
    unittest.main()

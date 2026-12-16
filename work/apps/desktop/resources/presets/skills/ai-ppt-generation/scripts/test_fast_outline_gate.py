#!/usr/bin/env python3
"""快速档导出契约门：一次过短要点；质量档路径不走本门。"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import fast_outline_gate as fog
import outline_revision as store

SCRIPTS = Path(__file__).resolve().parent


def _fast_outline() -> dict:
    """12 内容页，图表占比 8/12，短要点，无照片槽变体。"""
    pages = [
        {
            "title": "绩后两边都跌",
            "chapter": 1,
            "page_motif": "compare",
            "variant": "二栏页-对比",
            "lead": "10月21日收盘同步下跌",
            "sections": [
                {
                    "title": "A股",
                    "points": ["5.09%收于96.59元", "市值蒸发超千亿级"],
                },
                {
                    "title": "港股",
                    "points": ["3.66%收于77.55港元", "成交约4933万股"],
                },
            ],
        },
        {
            "title": "港股四日",
            "chapter": 1,
            "page_motif": "table",
            "variant": "表格页",
            "table_headers": ["交易日", "收盘价", "当日涨跌"],
            "table_data": [
                ["10月20日", "收盘报到80.50港元", "当日下跌了0.56%"],
                ["10月21日", "收盘报到77.55港元", "当日下跌了3.66%"],
            ],
            "sections": [{"title": "行情", "points": ["四日收盘对照"]}],
            "insight": "首日跌幅最大",
        },
        {
            "title": "盘中快照",
            "chapter": 1,
            "page_motif": "kpi",
            "variant": "三栏页-1",
            "sections": [
                {"title": "价", "points": ["96.68元盘中"]},
                {"title": "额", "points": ["18.85亿元成交"]},
                {"title": "资金", "points": ["主力净流出1.64亿"]},
            ],
        },
        {
            "title": "四层信息",
            "chapter": 1,
            "page_motif": "matrix",
            "variant": "四栏页-2",
            "sections": [
                {"title": "净利", "points": ["单季净利降12.2%"]},
                {"title": "同业", "points": ["运营商同日走弱"]},
                {"title": "区间", "points": ["近52周低点75.55"]},
                {"title": "量能", "points": ["成交量约4.2倍"]},
            ],
        },
        {
            "title": "收入利润表",
            "chapter": 2,
            "page_motif": "table",
            "variant": "表格页",
            "table_headers": ["指标", "单季", "累计"],
            "table_data": [
                ["营业收入", "单季营收2423亿元", "累计营收7803亿元"],
                ["归母净利", "单季归母273亿元", "累计归母1062亿元"],
            ],
            "sections": [{"title": "报表", "points": ["单季降幅更大"]}],
        },
        {
            "title": "净利与扣非",
            "chapter": 2,
            "page_motif": "compare",
            "variant": "二栏页-对比",
            "sections": [
                {"title": "归母", "points": ["273亿降12.2%", "净利率11.3%"]},
                {"title": "扣非", "points": ["287亿降0.2%", "扣非更稳"]},
            ],
        },
        {
            "title": "公允价值落差",
            "chapter": 2,
            "page_motif": "kpi",
            "variant": "三栏页-1",
            "sections": [
                {"title": "FV", "points": ["公允价值亏31.1亿"]},
                {"title": "非经常", "points": ["非经常约负14.3亿"]},
                {"title": "扣非", "points": ["扣非净利287亿"]},
            ],
        },
        {
            "title": "主营仍收缩",
            "chapter": 2,
            "page_motif": "emphasize",
            "variant": "时序演进页",
            "lead": "其他业务单季仍增7.2%",
            "sections": [
                {"title": "主营仍在收缩", "points": ["主营降5.1%"]},
                {"title": "其他业务", "points": ["其他增7.2%"]},
                {"title": "结构", "points": ["增长靠其他托底"]},
            ],
        },
        {
            "title": "现金与在建",
            "chapter": 3,
            "page_motif": "compare",
            "variant": "二栏页-对比",
            "sections": [
                {
                    "title": "现金",
                    "points": ["经营现金流1853亿", "分红付息约1025亿", "期末现金约977亿"],
                },
                {
                    "title": "在建",
                    "points": ["在建工程976亿", "同比增约57.8%", "购建支出约1033亿"],
                },
            ],
        },
        {
            "title": "用户盘",
            "chapter": 3,
            "page_motif": "matrix",
            "variant": "四栏页-2",
            "sections": [
                {"title": "移动", "points": ["移动用户10.14亿"]},
                {"title": "5G", "points": ["5G用户7.02亿"]},
                {"title": "宽带", "points": ["宽带用户3.42亿"]},
                {"title": "物联", "points": ["物联卡14.97亿"]},
            ],
        },
        {
            "title": "四件观察",
            "chapter": 3,
            "page_motif": "v_steps",
            "variant": "四栏页-2",
            "sections": [
                {"title": "扣非", "points": ["继续看扣非走势"]},
                {"title": "其他业务", "points": ["其他业务能否续增"]},
                {"title": "资本开支", "points": ["资本开支是否回落"]},
                {"title": "用户", "points": ["用户与物联卡变化"]},
            ],
        },
        {
            "title": "能确认与不能外推",
            "chapter": 3,
            "page_motif": "compare",
            "variant": "二栏页-对比",
            "sections": [
                {"title": "能确认", "points": ["季报未经审计", "数字来自官方披露"]},
                {"title": "不能外推", "points": ["不能据此判断见底", "税率贡献未单列"]},
            ],
        },
    ]
    return {
        "title": "中国移动股票大幅下跌分析",
        "style_recipe": "Sharp",
        "chapters": [
            {"title": "单日跌幅"},
            {"title": "报表拆解"},
            {"title": "底盘与读法"},
        ],
        "pages": pages,
    }


class FastOutlineGateUnit(unittest.TestCase):
    def test_contract_accepts_short_chart_deck(self) -> None:
        errs = fog.fast_export_contract_errors(
            _fast_outline(), preference="chart", image_option="lite"
        )
        self.assertEqual(errs, [])

    def test_photo_slot_without_images_is_soft(self) -> None:
        data = _fast_outline()
        data["pages"][3]["variant"] = "四栏页-1"
        errs = fog.fast_export_contract_errors(
            data, preference="chart", image_option="lite"
        )
        self.assertFalse(any("四栏页-1" in e for e in errs), errs)
        warns = fog.fast_export_contract_warns(
            data, preference="chart", image_option="lite"
        )
        self.assertTrue(any("四栏页-1" in w for w in warns), warns)

    def test_long_points_are_not_soft_char_warn(self) -> None:
        """页字数/条字数/条数区间不作 Soft WARN（仅写作指引）。"""
        data = _fast_outline()
        data["pages"][0]["sections"][0]["points"] = [
            "这是一条远远超过二十八个汉字限制的超长说明句子会被成片截断"
        ]
        errs = fog.fast_export_contract_errors(
            data, preference="balanced", image_option="lite"
        )
        self.assertFalse(any("字" in e and ("超过" in e or ">" in e) for e in errs))
        warns = fog.fast_export_contract_warns(data)
        self.assertFalse(
            any((">" in w and "字" in w) or ("条（轻约束" in w) for w in warns),
            warns,
        )

    def test_chart_ratio_miss_is_soft(self) -> None:
        data = _fast_outline()
        for page in data["pages"]:
            if page["page_motif"] in fog._CHARTISH_MOTIFS:
                page["page_motif"] = "statement"
                page["variant"] = "二栏页-陈述"
        errs = fog.fast_export_contract_errors(
            data, preference="chart", image_option="lite"
        )
        self.assertFalse(any("≥60%" in e for e in errs), errs)
        warns = fog.fast_export_contract_warns(
            data, preference="chart", image_option="lite"
        )
        self.assertTrue(any("≥60%" in w for w in warns), warns)

    def test_chinese_variant_normalizes_to_motif(self) -> None:
        data = {
            "title": "t",
            "chapters": [{"title": "a"}, {"title": "b"}],
            "pages": [
                {
                    "title": "对比",
                    "chapter": 1,
                    "page_motif": "二栏页-对比",
                    "sections": [
                        {"title": "左", "points": ["甲点说明一句"]},
                        {"title": "右", "points": ["乙点说明一句"]},
                    ],
                },
                {
                    "title": "陈述",
                    "chapter": 1,
                    "variant": "二栏页-陈述",
                    "sections": [
                        {"title": "要点", "points": ["一句说明正文"]},
                        {"title": "补充", "points": ["另一句说明"]},
                    ],
                },
                {
                    "title": "三",
                    "chapter": 2,
                    "page_motif": "kpi",
                    "sections": [
                        {"title": "a", "points": ["1"]},
                        {"title": "b", "points": ["2"]},
                        {"title": "c", "points": ["3"]},
                    ],
                },
                {
                    "title": "四",
                    "chapter": 2,
                    "page_motif": "compare",
                    "sections": [
                        {"title": "a", "points": ["1"]},
                        {"title": "b", "points": ["2"]},
                    ],
                },
            ],
        }
        notes = fog.normalize_outline_motifs(data)
        self.assertTrue(any("compare" in n for n in notes) or data["pages"][0]["page_motif"] == "compare")
        errs = fog.fast_export_contract_errors(data)
        self.assertEqual(errs, [])
        self.assertEqual(data["pages"][0]["page_motif"], "compare")
        self.assertEqual(data["pages"][1]["page_motif"], "statement")

    def test_heal_excess_sections_and_missing_table_soft(self) -> None:
        """多栏裁切 + 缺表 demote；不挡 fast_export Hard。"""
        data = {
            "title": "t",
            "chapters": [{"title": "a"}, {"title": "b"}],
            "pages": [
                {
                    "title": "对比多栏",
                    "chapter": 1,
                    "page_motif": "compare",
                    "sections": [
                        {"title": "a", "points": ["1"]},
                        {"title": "b", "points": ["2"]},
                        {"title": "c", "points": ["3"]},
                    ],
                },
                {
                    "title": "kpi多栏",
                    "chapter": 1,
                    "page_motif": "kpi",
                    "sections": [
                        {"title": "a", "points": ["1"]},
                        {"title": "b", "points": ["2"]},
                        {"title": "c", "points": ["3"]},
                        {"title": "d", "points": ["4"]},
                    ],
                },
                {
                    "title": "空表",
                    "chapter": 2,
                    "page_motif": "table",
                    "sections": [
                        {"title": "左", "points": ["甲"]},
                        {"title": "右", "points": ["乙"]},
                    ],
                },
                {
                    "title": "陈述",
                    "chapter": 2,
                    "page_motif": "statement",
                    "sections": [
                        {"title": "a", "points": ["一句"]},
                        {"title": "b", "points": ["二句"]},
                    ],
                },
            ],
        }
        errs = fog.fast_export_contract_errors(data)
        self.assertEqual(errs, [], errs)
        self.assertEqual(len(data["pages"][0]["sections"]), 2)
        self.assertEqual(len(data["pages"][1]["sections"]), 3)
        self.assertEqual(data["pages"][2]["page_motif"], "compare")

    def test_bridge_english_motifs_for_svg_precheck(self) -> None:
        """英文 page_motif 须桥成中文 variant，否则 save _precheck 报非法变体。"""
        data = {
            "title": "t",
            "chapters": [{"title": "a"}, {"title": "b"}],
            "pages": [
                {"page_type": "cover", "title": "封面"},
                {
                    "title": "陈述",
                    "chapter": 1,
                    "page_motif": "statement",
                    "sections": [
                        {"title": "左", "points": ["甲点说明一句"]},
                        {"title": "右", "points": ["乙点说明一句"]},
                    ],
                },
                {
                    "title": "对比",
                    "chapter": 1,
                    "page_motif": "compare",
                    "sections": [
                        {"title": "左", "points": ["甲点说明一句"]},
                        {"title": "右", "points": ["乙点说明一句"]},
                    ],
                },
                {
                    "title": "指标",
                    "chapter": 2,
                    "page_motif": "kpi",
                    "sections": [
                        {"title": "a", "points": ["1"]},
                        {"title": "b", "points": ["2"]},
                        {"title": "c", "points": ["3"]},
                    ],
                },
                {
                    "title": "流程",
                    "chapter": 2,
                    "page_motif": "process",
                    "sections": [
                        {"title": "a", "points": ["1"]},
                        {"title": "b", "points": ["2"]},
                        {"title": "c", "points": ["3"]},
                    ],
                },
                {
                    "title": "强调",
                    "chapter": 2,
                    "page_motif": "emphasize",
                    "sections": [
                        {"title": "a", "points": ["1"]},
                        {"title": "b", "points": ["2"]},
                        {"title": "c", "points": ["3"]},
                    ],
                },
            ],
        }
        notes = fog.bridge_fast_motifs_for_precheck(data)
        self.assertTrue(any("statement" in n for n in notes), notes)
        self.assertEqual(data["pages"][1]["variant"], "二栏页-陈述")
        self.assertEqual(data["pages"][2]["variant"], "二栏页-对比")
        self.assertEqual(data["pages"][3]["variant"], "三栏页-指标")
        self.assertEqual(data["pages"][4]["variant"], "三栏页-流程")
        self.assertEqual(data["pages"][5]["variant"], "三栏页-强调")
        # page_motif 仍保留英文导出契约
        self.assertEqual(data["pages"][1]["page_motif"], "statement")
        from save_outline import _precheck_outline

        pre = _precheck_outline(data)
        self.assertFalse(
            any("非法变体" in e for e in pre),
            pre,
        )


class FastValidateSoftGates(unittest.TestCase):
    """快速档 validate/patch 不得把 SVG 覆盖率升 ERROR。"""

    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory(prefix="fast-soft-", dir=SCRIPTS)
        self.project = Path(self.temporary.name)
        self.addCleanup(self.temporary.cleanup)
        (self.project / "source.txt").write_text(
            "中国移动三季报营收2423亿元降3.4%。归母净利273亿元降12.2%。" * 40,
            encoding="utf-8",
        )
        (self.project / "user_constraints.json").write_text(
            json.dumps(
                {
                    "mode": "fast",
                    "page_preset": "11-13",
                    "presentation_preference": "balanced",
                    "image_option": "lite",
                    "require_cover": True,
                    "require_ending": True,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        (self.project / "template.txt").write_text("cmint", encoding="utf-8")

    def test_collect_skips_coverage_entirely(self) -> None:
        data = _fast_outline()
        # 快速档不再跑覆盖率/选句厚门（无 fast-coverage WARN/ERROR）
        errs, warns = fog.collect_fast_outline_validate(self.project, data)
        self.assertFalse(
            any("coverage" in e.lower() or "覆盖" in e for e in errs),
            errs,
        )
        self.assertFalse(
            any("fast-coverage" in w or "覆盖" in w for w in warns),
            warns,
        )

    def test_exact_page_within_about_band_no_warn(self) -> None:
        """约 10 页：超出 ±3 Soft 提示且禁 rewrite；命中约口径不提示。"""
        (self.project / "user_constraints.json").write_text(
            json.dumps(
                {
                    "mode": "fast",
                    "page_preset": "custom",
                    "target_content_pages": 10,
                    "presentation_preference": "balanced",
                    "image_option": "lite",
                    "require_cover": True,
                    "require_ending": True,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        data = _fast_outline()
        # 12 内容 → 计页 12+1+1+1=15，超出 ±3，应 Soft 提示但不 ERROR
        errs, warns = fog.collect_fast_outline_validate(self.project, data)
        self.assertEqual(errs, [])
        self.assertTrue(any("约" in w and "计页" in w for w in warns), warns)
        self.assertTrue(any("禁 rewrite" in w for w in warns), warns)

        data["pages"] = data["pages"][:7]  # 7+3壳=10，精确命中
        errs2, warns2 = fog.collect_fast_outline_validate(self.project, data)
        self.assertEqual(errs2, [])
        self.assertFalse(any("计页页须在" in w or "约 10 页口径" in w for w in warns2), warns2)

    def test_validate_outline_exit_zero_despite_low_coverage(self) -> None:
        import postprocess as pp

        data = _fast_outline()
        # 压到 11–13 计页：封面+目录+内容+尾 ≈ 内容约 9 页；取前 9
        data["pages"] = data["pages"][:9]
        dest = self.project / "outline.json"
        dest.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        rc = pp.validate_outline(dest)
        self.assertEqual(rc, 0)


class FastValidateDraftIntegration(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory(prefix="fast-gate-", dir=SCRIPTS)
        self.project = Path(self.temporary.name)
        self.addCleanup(self.temporary.cleanup)
        (self.project / "source.txt").write_text(
            "中国移动三季报营收2423亿元降3.4%。归母净利273亿元降12.2%。"
            "A股10月21日收跌5.09%报96.59元。港股收跌3.66%报77.55港元。",
            encoding="utf-8",
        )
        (self.project / "template.txt").write_text("tech", encoding="utf-8")

    def test_fast_mode_publishes_short_outline_once(self) -> None:
        (self.project / "user_constraints.json").write_text(
            json.dumps(
                {
                    "mode": "fast",
                    "page_preset": "13-15",
                    "presentation_preference": "chart",
                    "image_option": "lite",
                    "require_cover": True,
                    "require_ending": True,
                    "template": "tech",
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        dest = self.project / "outline.json"
        published = store.publish_legacy_outline(self.project, dest, _fast_outline())
        self.assertTrue(dest.is_file())
        self.assertEqual(len(published["pages"]), 12)
        # 短要点未被 mech-fill（publish 路径不跑 mech-fill；save_outline 才跑）
        pt = published["pages"][0]["sections"][0]["points"][0]
        self.assertNotIn("：", pt)
        self.assertLessEqual(len("".join(pt.split())), 28)

    def test_quality_mode_photo_slot_is_soft_publishes(self) -> None:
        """质量档挂图槽 Soft，不挡 outline 发布。"""
        # 计页与章序：本用例只验挂图槽是 Soft。质量档预算门现在真的生效
        # （档位判定不再被 style_recipe 误判成 fast），所以夹具必须自洽：
        # 关掉可选壳、计页精确等于内容页数，避免用 13–15 挡 1 页的假失败。
        (self.project / "user_constraints.json").write_text(
            json.dumps(
                {
                    "mode": "quality",
                    "image_option": "lite",
                    "require_cover": False,
                    "require_ending": False,
                    "no_interstitial": True,
                    "target_content_pages": 1,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        bad = {
            "title": "质量回归",
            "pages": [
                {
                    "title": "四栏需图",
                    "chapter": 1,
                    "variant": "四栏页-1",
                    "sections": [
                        {
                            "title": "甲",
                            "desc": "这是一段足够长的说明文字用于通过描述长度门禁检查要求三十六字以上才算合格内容。",
                            "points": ["要点一足够长用于过门", "要点二足够长用于过门"],
                        },
                        {
                            "title": "乙",
                            "desc": "这是一段足够长的说明文字用于通过描述长度门禁检查要求三十六字以上才算合格内容。",
                            "points": ["要点一足够长用于过门", "要点二足够长用于过门"],
                        },
                        {
                            "title": "丙",
                            "desc": "这是一段足够长的说明文字用于通过描述长度门禁检查要求三十六字以上才算合格内容。",
                            "points": ["要点一足够长用于过门", "要点二足够长用于过门"],
                        },
                        {
                            "title": "丁",
                            "desc": "这是一段足够长的说明文字用于通过描述长度门禁检查要求三十六字以上才算合格内容。",
                            "points": ["要点一足够长用于过门", "要点二足够长用于过门"],
                        },
                    ],
                }
            ],
            "chapters": [{"title": "章一"}],
        }
        dest = self.project / "outline.json"
        published = store.publish_legacy_outline(self.project, dest, bad)
        self.assertTrue(dest.is_file())
        self.assertEqual(len(published["pages"]), 1)

    def test_quality_table_morphology_soft_publishes(self) -> None:
        """表格有 headers+data 但缺论点形态 → Soft，仍发布。"""
        # 同上：计页自洽（单页内容 + 无壳），避免默认 13–15 挡住 1 页夹具。
        (self.project / "user_constraints.json").write_text(
            json.dumps(
                {
                    "mode": "quality",
                    "delivery": "html",
                    "image_option": "lite",
                    "require_cover": False,
                    "require_ending": False,
                    "no_interstitial": True,
                    "target_content_pages": 1,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        data = {
            "title": "网页表格",
            "pages": [
                {
                    "title": "厂商对比",
                    "chapter": 1,
                    "variant": "表格页-洞察",
                    "lead": "短",  # <16 → Soft 总览
                    "table_headers": ["厂商", "特点", "场景"],
                    "table_data": [
                        ["甲", "快", "会"],
                        ["乙", "准", "教"],
                        ["丙", "稳", "法"],
                        ["丁", "多", "医"],
                    ],
                    "sections": [
                        {"section_title": "概览", "points": ["短点"]},
                    ],
                }
            ],
            "chapters": [{"title": "章一"}],
        }
        dest = self.project / "outline.json"
        published = store.publish_legacy_outline(self.project, dest, data)
        self.assertTrue(dest.is_file())
        self.assertEqual(published["pages"][0]["variant"], "表格页-洞察")


def _motif_page(title: str, motif: str, *, sections: int = 2, table: bool = False) -> dict:
    body = {
        "title": title,
        "chapter": 1,
        "page_motif": motif,
        "sections": [
            {"title": f"栏{i}", "points": [f"要点{i}甲", f"要点{i}乙"]}
            for i in range(1, sections + 1)
        ],
    }
    if table:
        body["table_headers"] = ["维度", "甲", "乙"]
        body["table_data"] = [["安装", "双击安装", "命令行安装"]]
    return body


class FastAdjacentMotifGate(unittest.TestCase):
    """快速档相邻同版式：版式由 page_motif 决定，故拦在 motif 上。"""

    def _errors(self, pages: list[dict]) -> list[str]:
        data = {"title": "测试稿", "chapters": [{"title": "一"}], "pages": pages}
        return fog.fast_export_contract_errors(data)

    def test_adjacent_same_motif_blocks(self) -> None:
        errs = self._errors([_motif_page("甲", "compare"), _motif_page("乙", "compare")])
        hits = [e for e in errs if "同为 compare" in e]
        self.assertEqual(len(hits), 1, errs)
        self.assertIn("P2", hits[0])
        self.assertIn("page_motif 改成", hits[0])

    def test_alternating_motifs_pass(self) -> None:
        errs = self._errors([_motif_page("甲", "compare"), _motif_page("乙", "kpi", sections=3)])
        self.assertFalse(any("同为" in e for e in errs), errs)

    def test_table_motif_needs_real_table(self) -> None:
        # 无真表时不能把 compare 推成 table（会被 heal 打回，来回死循环）
        errs = self._errors([_motif_page("甲", "compare"), _motif_page("乙", "compare")])
        self.assertFalse(any("table" in e for e in errs), errs)
        with_table = self._errors(
            [_motif_page("甲", "compare"), _motif_page("乙", "compare", sections=3, table=True)]
        )
        self.assertTrue(any("table" in e for e in with_table), with_table)

    def test_every_fast_motif_has_swap_entries(self) -> None:
        # 新增 page_motif 时必须同步 _MOTIF_SWAP，否则相邻同版会静默放过
        missing = [m for m in sorted(fog._FAST_MOTIFS) if not fog._MOTIF_SWAP.get(m)]
        self.assertEqual(missing, [])

    def test_extra_column_swap_is_marked(self) -> None:
        # 2 栏 compare → icon_grid/kpi 要 3 栏：仍作为可行路径给出，但标「补栏」
        opts = dict(fog._motif_swap_options(_motif_page("乙", "compare"), "compare"))
        self.assertTrue(opts["icon_grid"])
        self.assertFalse(opts["statement"])


class FastDensityGate(unittest.TestCase):
    """快速档容量硬门：每栏条数超出抽屉落位 → 导出会静默裁字，必须在大纲阶段拆页。"""

    def _errors(self, pages: list[dict]) -> list[str]:
        data = {"title": "测试稿", "chapters": [{"title": "一"}], "pages": pages}
        return fog.fast_export_contract_errors(data)

    def _page(self, motif: str, points_per_section: list[int], *, images: int = 0) -> dict:
        page = {
            "title": "容量页",
            "chapter": 1,
            "page_motif": motif,
            "sections": [
                {"title": f"栏{i}", "points": [f"要点{i}-{j}" for j in range(n)]}
                for i, n in enumerate(points_per_section, 1)
            ],
        }
        if images:
            page["images"] = [f"../images/p{i}.png" for i in range(images)]
        return page

    def test_section_over_cap_blocks(self) -> None:
        # compare 容量 4：第 1 栏 5 条 → ERROR，点名页码与栏号
        errs = self._errors([self._page("compare", [5, 2])])
        hits = [e for e in errs if "容量 4 条" in e]
        self.assertEqual(len(hits), 1, errs)
        self.assertIn("P1", hits[0])
        self.assertIn("第1栏", hits[0])

    def test_at_cap_passes(self) -> None:
        errs = self._errors([self._page("compare", [4, 4])])
        self.assertFalse(any("容量" in e for e in errs), errs)

    def test_hung_page_over_two_columns_blocks(self) -> None:
        # 挂图页走左文右图：3 栏会各压到 1 条，属 Hard
        errs = self._errors([self._page("emphasize", [2, 2, 2], images=1)])
        self.assertTrue(any("带图页 3 栏" in e for e in errs), errs)

    def test_photo_page_allows_four_points(self) -> None:
        # photo 走主视觉图/左文右图，正文不再被裁
        errs = self._errors([self._page("photo", [4], images=1)])
        self.assertFalse(any("容量" in e for e in errs), errs)

    def test_table_page_exempt(self) -> None:
        page = self._page("table", [9])
        page["table_headers"] = ["维度", "甲", "乙"]
        page["table_data"] = [["安装", "双击", "命令行"]]
        errs = self._errors([page])
        self.assertFalse(any("容量" in e for e in errs), errs)

    def test_cells_and_desc_counted_like_exporter(self) -> None:
        # 与 pageCards → sectionPoints 同口径：cells / desc 也算条数
        page = self._page("compare", [1, 1])
        page["sections"][0] = {"title": "甲", "cells": ["一", "二", "三", "四", "五"]}
        self.assertTrue(any("容量" in e for e in self._errors([page])))
        page["sections"][0] = {"title": "甲", "desc": "一|二|三|四|五"}
        self.assertTrue(any("容量" in e for e in self._errors([page])))


if __name__ == "__main__":
    unittest.main()
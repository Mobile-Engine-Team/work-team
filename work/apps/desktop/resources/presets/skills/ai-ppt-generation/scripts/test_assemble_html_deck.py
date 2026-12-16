"""assemble_html_deck 的设计步骤门。不启动浏览器。"""

from __future__ import annotations

import importlib.util
import json
import unittest
from datetime import date
from pathlib import Path


def load():
    path = Path(__file__).with_name("assemble_html_deck.py")
    spec = importlib.util.spec_from_file_location("assemble_html_deck", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def write_page(project: Path, index: int, brief: dict, html: str) -> None:
    (project / "layout").mkdir(parents=True, exist_ok=True)
    (project / "html_output").mkdir(parents=True, exist_ok=True)
    (project / "layout" / f"page_{index}.json").write_text(
        json.dumps(brief, ensure_ascii=False),
        encoding="utf-8",
    )
    (project / "html_output" / f"c{index:02d}.html").write_text(html, encoding="utf-8")


def write_quality_outline(project: Path, titles: list[str]) -> None:
    """OPT-TE-17：质量 validate 夹具须带完整大纲痕迹（md + 够密要点）。"""
    pts = [
        "运行时安全治理需要统一身份认证与会话审计能力，覆盖主机、容器与跨域调用链路，并保留完整操作轨迹。",
        "主机基线检查覆盖补丁、账号与端口暴露面，并形成可复核台账与例外审批记录，按周期复测闭环。",
        "容器镜像须扫描漏洞并阻断高危进入生产，流水线门禁与人工复核并行落地，不合格制品不得放行。",
    ]
    pages = [{"title": t, "type": "content", "points": list(pts)} for t in titles]
    (project / "outline.json").write_text(
        json.dumps({"pages": pages}, ensure_ascii=False),
        encoding="utf-8",
    )
    (project / "outline.md").write_text(
        "# 完整大纲\n\n" + "\n".join(f"## {i+1}. {t}\n- 要点…\n" for i, t in enumerate(titles)),
        encoding="utf-8",
    )


SHELL = """<div class="slide"><p class="title">标题</p><div id="slot">{slot}</div><div class="page-no">01</div></div>"""


class TestAssembleGate(unittest.TestCase):
    def test_quality_rejects_skeleton_without_coordinates(self) -> None:
        mod = load()
        root = Path(__file__).with_name("_tmp_quality_gate")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        write_quality_outline(root, ["甲", "乙"])
        skeleton = (Path(__file__).parents[1] / "html" / "modes" / "matrix-grid.html").read_text(encoding="utf-8")
        write_page(
            root,
            1,
            {"logic": "矩阵", "content_type": "对比", "layout_mode": "矩阵网格", "design_note": "", "fallback": ""},
            SHELL.format(slot=skeleton),
        )
        write_page(
            root,
            2,
            {
                "logic": "流程",
                "content_type": "时间线", "layout_mode": "横向流程",
                "design_note": "节点 x=40 y=120 宽 280px",
                "fallback": "",
            },
            SHELL.format(slot='<svg><line x1="0" y1="0" x2="10" y2="10"/></svg>'),
        )
        errors = mod.validate(root, "quality")
        self.assertTrue(any("design_note 为空" in item for item in errors))
        self.assertFalse(any("design_note 为空" in item for item in mod.LAST_QA_ISSUES))
        self.assertFalse(any("骨架原文" in item for item in errors))
        self.assertTrue(any("骨架原文" in item for item in mod.LAST_QA_ISSUES))
        import shutil

        shutil.rmtree(root)

    def test_fast_consecutive_layout_is_soft_warn(self) -> None:
        """快速档相邻同版式只 WARN，不进 errors（引擎可静默改版）。"""
        import io
        import shutil
        from contextlib import redirect_stderr

        mod = load()
        root = Path(__file__).with_name("_tmp_fast_gate")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        (root / "outline.json").write_text(
            json.dumps(
                {
                    "style_recipe": "Soft",
                    "pages": [
                        {"title": "甲", "page_motif": "compare"},
                        {"title": "乙", "page_motif": "compare"},
                    ],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        write_page(
            root,
            1,
            {"logic": "矩阵", "content_type": "对比", "layout_mode": "矩阵网格", "design_note": "", "fallback": ""},
            SHELL.format(slot="<b>01</b>"),
        )
        write_page(
            root,
            2,
            {"logic": "流程", "content_type": "对比", "layout_mode": "矩阵网格", "design_note": "", "fallback": ""},
            SHELL.format(slot="<b>02</b>"),
        )
        buf = io.StringIO()
        with redirect_stderr(buf):
            errors = mod.validate(root, "fast")
        self.assertFalse(any("同一个版式" in item for item in errors))
        self.assertIn("同一个版式", buf.getvalue())
        shutil.rmtree(root)

    def test_quality_rejects_consecutive_same_layout(self) -> None:
        """质量档相邻同 layout_mode 记入清单，不阻断导出。"""
        import shutil

        mod = load()
        root = Path(__file__).with_name("_tmp_quality_consec")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        write_quality_outline(root, ["甲", "乙"])
        note = (
            "布局框架：分栏；主区样式：左右对开；视觉重心：偏左；"
            "左卡 x=40px y=120px 宽 280px；右卡 x=360px y=120px"
        )
        slot = (
            '<svg><line x1="0" y1="0" x2="10" y2="10"/></svg>'
            '<div style="position:absolute;left:0;top:12px;width:560px;height:400px;'
            'background:linear-gradient(160deg,#F0F5FF,#E6EFFF)"><b>01</b>'
            "<p>说明正文足够长用于结构门</p></div>"
            '<div style="position:absolute;left:600px;top:12px;width:560px;height:400px;'
            'background:linear-gradient(160deg,#0070C0,#2B7DE9)"><b>02</b>'
            "<p>说明正文足够长用于结构门</p></div>"
        )
        write_page(
            root,
            1,
            {
                "logic": "对比",
                "content_type": "对比",
                "layout_mode": "对比栏",
                "design_note": note,
                "fallback": "",
            },
            SHELL.format(slot=slot),
        )
        write_page(
            root,
            2,
            {
                "logic": "对比",
                "content_type": "对比",
                "layout_mode": "对比栏",
                "design_note": note.replace("视觉重心：偏左", "视觉重心：偏右").replace(
                    "左卡", "右侧重"
                ),
                "fallback": "",
            },
            SHELL.format(slot=slot.replace("01", "03").replace("02", "04")),
        )
        errors = mod.validate(root, "quality")
        self.assertFalse(any("同一个版式" in item for item in errors))
        self.assertTrue(any("同一个版式" in item for item in mod.LAST_QA_ISSUES))
        shutil.rmtree(root)

    def test_skeleton_fingerprint_differs_by_card_geometry(self) -> None:
        mod = load()
        three = "".join(
            f'<div style="position:absolute;left:{x}px;top:12px;width:376px;height:420px;'
            f'background:#fff">卡</div>'
            for x in (0, 404, 808)
        )
        two = (
            '<div style="position:absolute;left:0;top:12px;width:572px;height:420px;background:#fff">左</div>'
            '<div style="position:absolute;left:612px;top:12px;width:572px;height:420px;background:#fff">右</div>'
        )
        self.assertEqual(mod.skeleton_fingerprint(three), mod.skeleton_fingerprint(three + "换文"))
        self.assertNotEqual(mod.skeleton_fingerprint(three), mod.skeleton_fingerprint(two))

    def test_parallel_logic_ratio_warns(self) -> None:
        mod = load()
        warns = mod.parallel_logic_ratio_warns(["并列"] * 6 + ["流程", "对比"])
        self.assertTrue(any("并列" in item and "50%" in item for item in warns))
        self.assertEqual(mod.parallel_logic_ratio_warns(["并列", "流程", "对比", "层次"]), [])

    def test_quality_rejects_cards_plus_one_line(self) -> None:
        mod = load()
        root = Path(__file__).with_name("_tmp_quality_thin")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        write_quality_outline(root, ["甲"])
        cards = "".join(
            f'<div style="background:#fff"><b>0{i}</b><p>要点</p></div>' for i in range(1, 5)
        )
        write_page(
            root,
            1,
            {
                "logic": "矩阵",
                "content_type": "对比", "layout_mode": "矩阵网格",
                "design_note": "左栏 x=0 y=0 宽 560px",
                "fallback": "",
            },
            SHELL.format(slot=cards + '<svg><line x1="600" y1="0" x2="600" y2="400"/></svg>'),
        )
        errors = mod.validate(root, "quality")
        self.assertFalse(any("白卡片" in item for item in errors))
        self.assertTrue(any("白卡片" in item for item in mod.LAST_QA_ISSUES))
        import shutil

        shutil.rmtree(root)

    def test_quality_rejects_hollow_card(self) -> None:
        mod = load()
        inner = (
            '<div style="position:absolute;height:360px;background:#fff">'
            '<div style="position:absolute;top:78px">一行说明</div></div>'
            '<div data-band="bottom"></div><svg><line/></svg>01 02'
        )
        errors = mod.quality_structure_errors(inner, "")
        self.assertTrue(any("留白" in item for item in errors))

    def test_quality_rejects_text_above_40_percent(self) -> None:
        mod = load()
        inner = (
            '<div style="position:absolute;height:400px;background:#fff">'
            '<div style="position:absolute;top:100px">说明</div></div>'
            '<div data-band="bottom"></div><svg><line/></svg>01 02'
        )
        errors = mod.quality_structure_errors(inner, "")
        self.assertTrue(any("留白" in item for item in errors))

    def test_quality_rejects_empty_lower_block(self) -> None:
        mod = load()
        inner = (
            '<div style="position:absolute;height:360px;background:#fff">'
            '<div style="position:absolute;top:200px;height:140px;background:#F0F5FF">'
            '<div style="position:absolute;top:16px">一行命令</div></div></div>'
            '<div data-band="bottom"></div><svg><line/></svg>01 02'
        )
        errors = mod.quality_structure_errors(inner, "")
        self.assertTrue(any("留白" in item for item in errors))

    def test_quality_accepts_header_when_body_reaches_lower(self) -> None:
        mod = load()
        inner = (
            '<div style="position:absolute;top:0px;height:360px;background:#fff">'
            '<div style="position:absolute;top:20px">标题</div>'
            '<div style="position:absolute;top:220px">命令块</div></div>'
            '<div data-band="bottom"></div><svg><line/></svg>01 02'
        )
        errors = mod.quality_structure_errors(inner, "")
        self.assertFalse(any("留白" in item for item in errors))

    def test_bare_coord_unit_errors_catch_missing_px(self) -> None:
        """OPT-TE-26：主块 top:0 无 px → Hard，避免密度门静默空放行。"""
        mod = load()
        bare = (
            '<div style="position:absolute;left:0;top:0;width:360px;height:120px;'
            'background:#fff"></div>'
        )
        ok = bare.replace("left:0;top:0", "left:0px;top:0px")
        self.assertTrue(any("主块未计入" in item for item in mod.bare_coord_unit_errors(bare)))
        self.assertEqual(mod.bare_coord_unit_errors(ok), [])
        # 小装饰条不拦
        chip = '<div style="position:absolute;left:0;top:0;width:36px;height:36px"></div>'
        self.assertEqual(mod.bare_coord_unit_errors(chip), [])

    def test_focus_band_clip_risk_errors(self) -> None:
        """OPT-TE-27：双行底带超高 Hard；单行 flex 同高不误杀。"""
        mod = load()
        tight = (
            '<div data-band="focus" style="position:absolute;left:0px;top:420px;'
            'width:1184px;height:80px;padding:14px 18px;overflow:hidden">'
            '<div style="height:24px">边界门禁</div>'
            '<span style="height:40px;border-radius:20px">未确认不入库</span></div>'
        )
        roomy = tight.replace("height:80px", "height:100px").replace(
            "padding:14px 18px", "padding:12px 18px"
        ).replace("height:40px", "height:36px")
        single = (
            '<div data-band="focus" style="position:absolute;left:0px;top:448px;'
            'width:1184px;height:56px;padding:8px 18px;display:flex;align-items:center;'
            'overflow:hidden"><span style="height:32px">一次解析</span></div>'
        )
        self.assertTrue(any("裁切" in item for item in mod.focus_band_clip_risk_errors(tight)))
        self.assertEqual(mod.focus_band_clip_risk_errors(roomy), [])
        self.assertEqual(mod.focus_band_clip_risk_errors(single), [])

    def test_slot_density_rejects_short_stack(self) -> None:
        mod = load()
        inner = (
            '<article style="position:absolute;left:0;top:56px;width:590px;height:176px"></article>'
            '<article style="position:absolute;left:610px;top:56px;width:590px;height:176px"></article>'
        )
        errors = mod.slot_density_errors(inner)
        self.assertTrue(any("50px" in item for item in errors))
        self.assertTrue(any("七成" in item for item in errors))

    def test_slot_density_accepts_filled_rows(self) -> None:
        mod = load()
        # 槽高 548：主块须铺到离槽底 ≤50px
        inner = (
            '<article style="position:absolute;left:0;top:16px;width:1184px;height:220px"></article>'
            '<article style="position:absolute;left:0;top:252px;width:1184px;height:220px"></article>'
            '<div data-band="bottom" style="position:absolute;left:0;top:488px;width:1184px;height:48px"></div>'
        )
        self.assertEqual(mod.slot_density_errors(inner), [])

    def test_slot_density_uses_shell_height(self) -> None:
        mod = load()
        inner = (
            '<article style="position:absolute;left:0;top:16px;width:1184px;height:484px"></article>'
        )
        self.assertEqual(mod.content_slot_height("cmit"), 548)
        self.assertEqual(mod.content_slot_height("simple"), 520)
        self.assertEqual(mod.slot_density_errors(inner), [])
        self.assertTrue(any("50px" in item for item in mod.slot_density_errors(inner, slot_h=628)))

    def test_slot_density_rejects_uneven_columns(self) -> None:
        mod = load()
        inner = (
            '<article style="position:absolute;left:0;top:16px;width:580px;height:480px"></article>'
            '<article style="position:absolute;left:620px;top:48px;width:580px;height:360px"></article>'
        )
        self.assertTrue(any("同一底" in item for item in mod.slot_density_errors(inner)))

    def test_slot_density_counts_hflow_process_cards(self) -> None:
        """四步流程卡宽约 268，须计入铺满跨度，避免假空疏。"""
        mod = load()
        inner = (
            '<div style="position:absolute;left:0px;top:0px;width:268px;height:200px"></div>'
            '<div style="position:absolute;left:304px;top:0px;width:268px;height:200px"></div>'
            '<div style="position:absolute;left:608px;top:0px;width:268px;height:200px"></div>'
            '<div style="position:absolute;left:912px;top:0px;width:272px;height:200px"></div>'
            '<div style="position:absolute;left:0px;top:216px;width:1184px;height:48px"></div>'
            '<div style="position:absolute;left:0px;top:280px;width:620px;height:252px"></div>'
            '<div style="position:absolute;left:644px;top:280px;width:540px;height:252px"></div>'
        )
        self.assertEqual(mod.slot_density_errors(inner), [])

    def test_quality_sparse_layers_stay_in_qa(self) -> None:
        mod = load()
        long_note = "覆盖主机与跨域调用，并保留完整操作轨迹与例外审批记录，按周期复测闭环。"
        self.assertEqual(
            mod.content_layer_gaps(f"<div>01</div><h3>身份认证</h3><p>{long_note}</p>"),
            [],
        )
        self.assertEqual(
            mod.content_layer_gaps(f"<b>01 身份认证</b><p>{long_note}</p>"),
            [],
        )
        self.assertTrue(
            any("短标签" in item for item in mod.content_layer_gaps("<div>01</div><p>跨应用调用未贯通</p>"))
        )
        self.assertTrue(any("编号" in item for item in mod.content_layer_gaps("<p>只有一句说明文字在这里</p>")))
        root = Path(__file__).with_name("_tmp_sparse_qa")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        write_quality_outline(root, ["甲"])
        slot = (
            '<div style="position:absolute;left:40px;top:40px;width:400px;height:80px">'
            "<p>只有一句说明文字在这里</p></div>"
        )
        write_page(
            root,
            1,
            {
                "logic": "矩阵",
                "content_type": "对比",
                "layout_mode": "矩阵网格",
                "design_note": "布局框架：网格。主区样式：白卡组。视觉重心：居中。卡 x=40 y=40 宽 400px",
                "fallback": "",
            },
            SHELL.format(slot=slot),
        )
        errors = mod.validate(root, "quality")
        # OPT-TE-22b：铺满 dens → Hard；缺层仍 QA_OPEN
        self.assertTrue(any("50px" in item for item in errors))
        self.assertFalse(any("缺少编号" in item for item in errors))
        self.assertTrue(any("缺少编号" in item for item in mod.LAST_QA_ISSUES))
        import shutil

        shutil.rmtree(root)

    def test_quality_rejects_two_white_faces(self) -> None:
        mod = load()
        inner = (
            '<div style="position:absolute;left:0;top:0px;width:580px;height:180px;background:#fff"></div>'
            '<div style="position:absolute;left:620px;top:0px;width:580px;height:180px;background:#fff"></div>'
        )
        self.assertTrue(any("纯白" in item for item in mod.solid_white_card_errors(inner)))
        graded = inner.replace("background:#fff", "background:linear-gradient(180deg,#F0F5FF,#E8F0FE)")
        self.assertEqual(mod.solid_white_card_errors(graded), [])

    def test_quality_accepts_card_text_in_lower_half(self) -> None:
        mod = load()
        inner = (
            '<div style="position:absolute;height:360px;background:#fff">'
            '<div style="position:absolute;top:200px">命令块</div></div>'
            '<div data-band="bottom"></div><svg><line/></svg>01 02'
        )
        errors = mod.quality_structure_errors(inner, "")
        self.assertFalse(any("留白" in item for item in errors))

    def test_quality_rejects_tall_tint_with_one_line(self) -> None:
        mod = load()
        inner = (
            '<div style="position:absolute;height:420px;background:#fff">'
            '<div style="position:absolute;top:148px;height:256px;background:#F0F5FF">'
            '<div style="position:absolute;top:20px">命令</div></div></div>'
            '<div data-band="bottom" style="background:linear-gradient(90deg,#F0F5FF,#D4E4FC)"></div>'
            '<svg><line/></svg>01 02'
        )
        errors = mod.quality_structure_errors(inner, "")
        self.assertTrue(any("空井" in item for item in errors))

    def test_quality_rejects_solid_navy_band(self) -> None:
        mod = load()
        inner = (
            '<div style="position:absolute;top:200px;height:80px;background:#fff">命令说明</div>'
            '<div data-band="bottom" style="height:48px;background:#003E6E;color:#fff"><p>写入目录</p></div>'
            '<svg><line/></svg>01 02'
        )
        errors = mod.quality_structure_errors(inner, "")
        self.assertTrue(any("实色深底" in item for item in errors))

    def test_quality_anatomy_and_signature(self) -> None:
        mod = load()
        bare = '<div style="position:absolute;left:0;top:40px;width:560px;height:180px;background:#fff">01 说明</div>'
        self.assertTrue(any("图标座" in item for item in mod.anatomy_errors(bare)))
        seated = (
            '<div style="position:absolute;left:0;top:40px;width:560px;height:180px">'
            '<div style="width:44px;height:44px;background:#E8F0FE"></div>'
            '<div style="width:44px;height:44px;background:#E8F0FE"></div>'
            '<div style="width:40px;height:6px;background:#0070C0"></div>01 说明</div>'
        )
        self.assertEqual(mod.anatomy_errors(seated), [])
        two = bare + bare.replace("left:0", "left:600")
        self.assertEqual(mod.layout_signature(two), mod.layout_signature(two.replace("说明", "另一句")))
        self.assertNotEqual(
            mod.layout_signature(bare),
            mod.layout_signature(
                '<div style="position:absolute;left:0;top:40px;width:1100px;height:120px">01</div>'
                '<div style="position:absolute;left:0;top:180px;width:1100px;height:120px">02</div>'
            ),
        )

    def test_quality_accepts_split_shapes(self) -> None:
        mod = load()
        root = Path(__file__).with_name("_tmp_quality_ok")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        write_quality_outline(root, ["甲"])
        cards = "".join(
            '<div style="background:#fff">'
            '<div style="width:44px;height:44px;background:#E8F0FE"><svg><path d="M4 4h16v16H4z"/></svg></div>'
            f'<div>0{i}</div><h3>标题标题标题</h3><p>标签</p>'
            '<p>描述文字描述文字描述文字描述文字描述文字描述文字描述文字描述文字描述文字描述文字</p>'
            '<div style="width:40px;height:4px;background:#0070C0"></div>'
            '<div style="border-radius:9999px">标签一</div><div style="border-radius:9999px">标签二</div></div>'
            for i in range(1, 5)
        )
        lines = "".join(
            f'<line x1="{i * 20}" y1="0" x2="{i * 20}" y2="40"/>' for i in range(1, 5)
        )
        band = (
            '<div data-band="bottom" style="height:48px;background:linear-gradient(90deg,#F0F5FF,#D4E4FC)">'
            "<p>结论句结论句结论句结论句结论句结论句结论句结论句结论句</p>"
            '<div style="border-radius:9999px">条目一</div><div style="border-radius:9999px">条目二</div>'
            '<div style="border-radius:9999px">条目三</div><div style="border-radius:9999px">条目四</div></div>'
        )
        write_page(
            root,
            1,
            {
                "logic": "矩阵",
                "content_type": "对比", "layout_mode": "矩阵网格",
                "design_note": "布局框架：网格。主区样式：白卡组。视觉重心：居中。四张卡 x=0 y=0 宽 580px，底带 y=460 高 48px",
                "fallback": "",
            },
            SHELL.format(slot=cards + f"<svg>{lines}</svg>" + band),
        )
        errors = mod.validate(root, "quality")
        self.assertEqual(errors, [])
        import shutil

        shutil.rmtree(root)

    def test_quality_rejects_missing_band(self) -> None:
        mod = load()
        root = Path(__file__).with_name("_tmp_quality_band")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        write_quality_outline(root, ["甲"])
        cards = "".join(
            '<div style="background:#fff">'
            '<div style="border-radius:12px"><svg><path d="M4 4h16v16H4z"/></svg></div>'
            f'<div>0{i}</div><h3>标题</h3><p>标签</p><p>描述文字描述文字</p>'
            '<div style="width:40px;height:4px"></div></div>'
            for i in range(1, 5)
        )
        lines = "".join(
            f'<line x1="{i * 20}" y1="0" x2="{i * 20}" y2="40"/>' for i in range(1, 5)
        )
        write_page(
            root,
            1,
            {
                "logic": "矩阵",
                "content_type": "对比", "layout_mode": "矩阵网格",
                "design_note": "四张卡 x=0 y=0 宽 580px",
                "fallback": "",
            },
            SHELL.format(slot=cards + f"<svg>{lines}</svg>"),
        )
        errors = mod.validate(root, "quality")
        # 底带缺失仍 QA_OPEN；铺满 dens Hard 另测
        self.assertFalse(any("底部信息带" in item for item in errors))
        self.assertTrue(any("底部信息带" in item for item in mod.LAST_QA_ISSUES))
        import shutil

        shutil.rmtree(root)

    def write_full_page(self, root: Path, slot: str) -> list[str]:
        mod = load()
        write_quality_outline(root, ["甲"])
        write_page(
            root,
            1,
            {
                "logic": "矩阵",
                "content_type": "对比", "layout_mode": "矩阵网格",
                "design_note": "四张卡 x=0 y=0 宽 580px，底带 y=460 高 48px",
                "fallback": "",
            },
            SHELL.format(slot=slot),
        )
        return mod.validate(root, "quality")

    def fresh_root(self, name: str) -> Path:
        root = Path(__file__).with_name(name)
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        return root

    def test_quality_short_density_is_soft_warn(self) -> None:
        """SPEC §1.2.5：字数/元素不足仅 Soft WARN，禁止因此 ERROR 打回。"""
        import io
        import shutil
        from contextlib import redirect_stderr

        root = self.fresh_root("_tmp_quality_text")
        cards = "".join(
            '<div style="background:#fff">'
            '<div style="border-radius:12px"><svg><path d="M4 4h16v16H4z"/></svg></div>'
            f'<div>0{i}</div><h3>标题</h3><p>短句</p></div>'
            for i in range(1, 5)
        )
        lines = "".join(
            f'<line x1="{i * 20}" y1="0" x2="{i * 20}" y2="40"/>' for i in range(1, 5)
        )
        band = (
            '<div data-band="bottom" style="height:48px;'
            'background:linear-gradient(90deg,#F0F5FF,#D4E4FC)"><p>结论</p></div>'
        )
        slot = cards + f"<svg>{lines}</svg>" + band
        mod = load()
        soft = mod.quality_density_soft_warns(slot, "")
        self.assertTrue(any("260" in item or "参考" in item for item in soft))
        err = io.StringIO()
        with redirect_stderr(err):
            errors = self.write_full_page(root, slot)
        self.assertFalse(any("260" in item for item in errors))
        self.assertFalse(any("元素不足" in item for item in errors))
        self.assertIn("WARN:", err.getvalue())
        shutil.rmtree(root)

    def test_type_scale_soft_warns_title_and_kpi(self) -> None:
        """OPT-TE-20/23c：缺 ≥40 / 数据页缺 ≥48 → Soft，不 ERROR。"""
        mod = load()
        small = '<p style="font-size:24px">正文</p><p style="font-size:20px">说明</p>'
        warns = mod.quality_type_scale_soft_warns(small, "文本")
        self.assertTrue(any("40" in item for item in warns))
        self.assertFalse(any("48" in item for item in warns))
        data_small = '<p style="font-size:40px">标题</p><p style="font-size:24px">说明</p>'
        warns_data = mod.quality_type_scale_soft_warns(data_small, "数据")
        self.assertTrue(any("48" in item for item in warns_data))
        ok48 = '<p style="font-size:40px">标题</p><p style="font-size:48px" data-role="kpi">98</p>'
        self.assertEqual(mod.quality_type_scale_soft_warns(ok48, "数据"), [])
        ok56 = '<p style="font-size:40px">标题</p><p style="font-size:56px" data-role="kpi">98</p>'
        self.assertEqual(mod.quality_type_scale_soft_warns(ok56, "数据"), [])
        axes = mod.note_axes(
            "布局框架：分栏；主区样式：上KPI横排；视觉重心：偏上；坐标 x=0"
        )
        self.assertEqual(axes.get("主区样式"), "上KPI横排")
        axes2 = mod.note_axes(
            "布局框架：图文；主区样式：左白右蓝；视觉重心：偏左；坐标 x=0"
        )
        self.assertEqual(axes2.get("主区样式"), "左白右蓝")

    def test_empty_tall_card_errors_flow_p(self) -> None:
        """高≥300 且只有 1–2 个流式 <p> → Hard；内容图与 KPI 带豁免。"""
        mod = load()
        tall = (
            '<div style="position:absolute;left:40px;top:20px;width:480px;height:360px;background:#fff">'
            "<p>一行说明</p><p>第二行</p></div>"
        )
        self.assertTrue(mod.empty_tall_card_errors(tall))
        with_img = (
            '<div style="position:absolute;left:40px;top:20px;width:480px;height:360px;background:#fff">'
            '<img src="images/foo.png" style="width:200px;height:120px">'
            "<p>一行说明</p><p>第二行</p></div>"
        )
        self.assertEqual(mod.empty_tall_card_errors(with_img), [])
        kpi = (
            '<div data-band="kpi" style="position:absolute;left:40px;top:20px;width:480px;'
            'height:360px;background:#fff"><p>一行说明</p><p>第二行</p></div>'
        )
        self.assertEqual(mod.empty_tall_card_errors(kpi), [])

    def test_visual_family_cap(self) -> None:
        """微小 SVG 不改家族；同一家族第 3 页 Hard，前两页不报。"""
        import shutil

        mod = load()
        card = (
            '<div style="position:absolute;left:40px;top:24px;width:480px;height:360px">'
            "正文</div>"
        )
        arrow = card + '<svg width="16" height="16"><polygon points="0,0 10,5 0,10"/></svg>'
        base_sig = mod.visual_family_signature(card)
        self.assertEqual(base_sig, mod.visual_family_signature(arrow))
        self.assertFalse(base_sig.startswith("t0c0"))

        def slot(top: int, height: int, extra: str = "") -> str:
            return (
                f'<div style="position:absolute;left:40px;top:{top}px;width:1100px;height:{height}px;'
                'background:linear-gradient(180deg,#F0F5FF,#E6EFFF)">'
                "<p>要点一</p><p>要点二</p>"
                '<p style="position:absolute;top:320px">要点三说明</p>'
                f"</div>{extra}"
            )

        root = self.fresh_root("_tmp_visual_family")
        try:
            write_quality_outline(root, ["甲", "乙", "丙"])
            pages = [
                (1, "矩阵", "对比", "矩阵网格", "布局框架：网格。主区样式：白卡组。视觉重心：居中。主卡 y=12 宽 1100px", slot(12, 500)),
                (2, "流程", "时间线", "横向流程", "布局框架：流程。主区样式：浅底分区。视觉重心：偏左。主卡 y=64 宽 1100px", slot(64, 448)),
                (
                    3,
                    "对比",
                    "对比",
                    "对比栏",
                    "布局框架：分栏。主区样式：左右对开。视觉重心：偏右。主卡 y=112 宽 1100px",
                    slot(112, 400, '<svg width="16" height="16"><polygon points="0,0 10,5 0,10"/></svg>'),
                ),
            ]
            for index, logic, content_type, layout_mode, note, inner in pages:
                write_page(
                    root,
                    index,
                    {
                        "logic": logic,
                        "content_type": content_type,
                        "layout_mode": layout_mode,
                        "design_note": note,
                        "fallback": "",
                    },
                    SHELL.format(slot=inner),
                )
            errors = mod.validate(root, "quality")
        finally:
            shutil.rmtree(root)
        self.assertTrue(any(item.startswith("P3 ") and "视觉家族重复超过2次" in item for item in errors))
        self.assertFalse(any(item.startswith("P1 ") and "视觉家族" in item for item in errors))
        self.assertFalse(any(item.startswith("P2 ") and "视觉家族" in item for item in errors))

    def test_materials_image_hang_errors(self) -> None:
        """大纲点名材料图但 HTML 无 <img> → Hard；挂上则通过。"""
        import shutil

        mod = load()
        root = self.fresh_root("_tmp_materials_hang")
        try:
            (root / "images").mkdir()
            (root / "images" / "foo.png").write_bytes(b"\x89PNG\r\n" + b"0" * 800)
            write_quality_outline(root, ["封面", "材料页"])
            outline = json.loads((root / "outline.json").read_text(encoding="utf-8"))
            outline["pages"][0]["page_type"] = "封面"
            outline["pages"][1]["page_type"] = "content"
            outline["pages"][1]["images"] = ["foo.png"]
            (root / "outline.json").write_text(json.dumps(outline, ensure_ascii=False), encoding="utf-8")
            bare = SHELL.format(slot="<p>没有挂图</p>")
            hung = SHELL.format(slot='<img src="images/foo.png" alt="材料">')
            missing = mod.materials_image_hang_errors(root, outline, {2: bare})
            self.assertTrue(any("P2" in item and "foo.png" in item for item in missing))
            self.assertEqual(mod.materials_image_hang_errors(root, outline, {2: hung}), [])
            self.assertTrue(mod.materials_image_hang_errors(root, outline, [bare]))
            self.assertEqual(mod.materials_image_hang_errors(root, outline, [hung]), [])
            brief = {
                "logic": "矩阵",
                "content_type": "对比",
                "layout_mode": "矩阵网格",
                "design_note": "布局框架：网格。主区样式：白卡组。视觉重心：居中。图 y=40 宽 640px",
                "fallback": "",
            }
            write_page(root, 2, brief, bare)
            errors = mod.validate(root, "quality")
            self.assertTrue(any("材料图" in item and "foo.png" in item for item in errors))
            write_page(root, 2, brief, hung)
            errors = mod.validate(root, "quality")
            self.assertFalse(any("材料图" in item for item in errors))
            (root / "user_constraints.json").write_text(
                json.dumps({"image_option": "none"}, ensure_ascii=False),
                encoding="utf-8",
            )
            self.assertEqual(mod.materials_image_hang_errors(root, outline, {2: bare}), [])
            notes = mod.none_named_image_notes(root, outline)
            self.assertTrue(any("不补挂" in item and "foo.png" in item for item in notes))
            self.assertEqual(mod.image_hang_ratio_warns("balanced", "lite", 1, 10), [])
            multi = mod.image_hang_ratio_warns("balanced", "multi", 1, 10)
            self.assertTrue(multi)
            self.assertTrue(all("禁止" not in item for item in multi))
            self.assertTrue(all("记入清单" in item for item in multi))
        finally:
            shutil.rmtree(root)

    def test_is_content_page_page_type(self) -> None:
        mod = load()
        self.assertFalse(mod._is_content_page({"title": "开场", "page_type": "封面"}))
        self.assertTrue(mod._is_content_page({"title": "要点", "page_type": "content"}))

    def test_place_pptx_locked_file_uses_version_suffix(self) -> None:
        import shutil
        from unittest import mock

        mod = load()
        root = Path(__file__).with_name("_tmp_place_lock")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        try:
            (root / "outline.json").write_text(
                json.dumps({"title": "占用测试"}, ensure_ascii=False),
                encoding="utf-8",
            )
            src = root / "deck.pptx"
            src.write_bytes(b"PK-new")
            final = mod.delivery_pptx_path(root, today=date(2026, 10, 25))
            final.write_bytes(b"PK-old")
            real_copy = shutil.copyfile

            def copy(src_path, dest_path, **kwargs):
                if Path(dest_path) == final:
                    raise PermissionError("locked")
                return real_copy(src_path, dest_path)

            with mock.patch.object(mod.shutil, "copyfile", side_effect=copy):
                placed = mod.place_pptx(root, src)
            self.assertEqual(placed.name, "占用测试1025_v2.pptx")
            self.assertEqual(placed.read_bytes(), b"PK-new")
            self.assertEqual(final.read_bytes(), b"PK-old")

            def fail(src_path, dest_path, **kwargs):
                raise OSError("disk")

            loose = root / "loose.pptx"
            loose.write_bytes(b"PK-src")
            with self.assertRaises(OSError):
                with mock.patch.object(mod.shutil, "copyfile", side_effect=fail):
                    mod.place_pptx(root, loose)
            self.assertFalse(final.with_name("占用测试1025_v3.pptx").exists())
        finally:
            shutil.rmtree(root, ignore_errors=True)

    def test_html_player_frame_matches_canvas(self) -> None:
        import shutil

        mod = load()
        root = Path(__file__).with_name("_tmp_frame_720")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        try:
            page = root / "html_output" / "c01.html"
            page.parent.mkdir()
            page.write_text("<p>内容</p>", encoding="utf-8")
            shell = root / "shell.svg"
            shell.write_text("<svg></svg>", encoding="utf-8")
            wrapped = root / "html_output" / "s_cover.html"
            mod.wrap_svg(shell, wrapped)
            index = mod.write_index(root, [page, wrapped])
            text = wrapped.read_text(encoding="utf-8") + index.read_text(encoding="utf-8")
            self.assertIn("height:720px", text)
            self.assertNotIn("height:768px", text)
        finally:
            shutil.rmtree(root, ignore_errors=True)

    def test_anatomy_page_must_fix_warns(self) -> None:
        """并列缺 icon-seat → Soft（只记不改页），不进 errors；禁「必改」措辞。"""
        import shutil

        mod = load()
        warns = mod.anatomy_page_must_fix_warns("<div>三项并列</div>", "矩阵网格", "并列")
        self.assertTrue(any("Soft（只记不改页）" in item and "icon-seat" in item for item in warns))
        self.assertFalse(any("本页必改" in item for item in warns))
        self.assertEqual(
            mod.anatomy_page_must_fix_warns('<div class="icon-seat"></div>', "矩阵网格", "并列"),
            [],
        )
        # 有 icon-seat + svg → Soft 解剖项通过（箭头形态另检，不在本函数）
        svg_arrow = (
            '<div class="icon-seat"></div>'
            '<svg data-shape="arrow"><defs><marker id="a"></marker></defs>'
            '<line x1="0" y1="10" x2="20" y2="10" marker-end="url(#a)"/></svg>'
        )
        self.assertEqual(
            mod.anatomy_page_must_fix_warns(svg_arrow, "横向流程", "流程"),
            [],
        )
        # 流程页有座无 svg → Soft 只记
        flow_warns = mod.anatomy_page_must_fix_warns(
            '<div class="icon-seat"></div>', "横向流程", "流程"
        )
        self.assertTrue(any("Soft（只记不改页）" in item and "SVG" in item for item in flow_warns))
        root = self.fresh_root("_tmp_anatomy_must_fix")
        try:
            write_quality_outline(root, ["甲"])
            write_page(
                root,
                1,
                {
                    "logic": "并列",
                    "content_type": "对比",
                    "layout_mode": "矩阵网格",
                    "design_note": "布局框架：网格。主区样式：白卡组。视觉重心：居中。卡 y=40 宽 480px",
                    "fallback": "",
                },
                SHELL.format(slot="<p>并列项说明</p>"),
            )
            errors = mod.validate(root, "quality")
        finally:
            shutil.rmtree(root)
        self.assertTrue(any("Soft（只记不改页）" in item for item in mod.LAST_QA_ISSUES))
        self.assertFalse(any("本页必改" in item for item in mod.LAST_QA_ISSUES))
        self.assertFalse(any("本页必改" in item for item in errors))

    def test_design_note_coord_hard(self) -> None:
        """坐标线索不足 2 处 → Soft/QA；空笔记仍 Hard；三轴缺项不进 errors。"""
        import shutil

        mod = load()
        note = "布局框架：网格。主区样式：白卡组。视觉重心：居中。节点 y=120"
        self.assertEqual(mod.design_note_coord_cues(note), 1)
        root = self.fresh_root("_tmp_coord_hard")
        try:
            write_quality_outline(root, ["甲"])
            write_page(
                root,
                1,
                {
                    "logic": "矩阵",
                    "content_type": "对比",
                    "layout_mode": "矩阵网格",
                    "design_note": note,
                    "fallback": "",
                },
                SHELL.format(slot="<p>正文</p>"),
            )
            errors = mod.validate(root, "quality")
        finally:
            shutil.rmtree(root)
        self.assertFalse(any("坐标线索不足2处" in item for item in errors))
        self.assertTrue(any("坐标线索不足2处" in item for item in mod.LAST_QA_ISSUES))
        self.assertFalse(any("design_note 为空" in item for item in errors))
        self.assertFalse(any("design_note 缺少" in item for item in errors))
        self.assertFalse(any("te23c" in item or "小形状" in item for item in errors))
        self.assertTrue(any("te23c" in item for item in mod.LAST_QA_ISSUES))


class TestFastVisualAndPrefs(unittest.TestCase):
    def test_fast_visual_recipe_requires_mist_solid_shadow(self) -> None:
        mod = load()
        bare = "<article><b>01</b><p>要点</p></article>"
        errs = mod.fast_visual_recipe_errors(bare)
        self.assertTrue(any("mist" in e for e in errs))
        self.assertTrue(any("实心" in e for e in errs))
        self.assertTrue(any("阴影" in e for e in errs))
        good = (
            '<article style="background:#F0F5FF;box-shadow:0 8px 20px #0001">'
            "<b>01</b></article>"
            '<article style="background:var(--main)"><b>02</b></article>'
        )
        self.assertEqual(mod.fast_visual_recipe_errors(good), [])

    def test_presentation_balanced_rejects_three_text_run(self) -> None:
        mod = load()
        errs = mod.presentation_preference_errors(
            "balanced", ["文本", "文本", "文本"]
        )
        self.assertTrue(any("balanced" in e for e in errs))

    def test_image_option_lite_bounds(self) -> None:
        mod = load()
        # 无材料图时 0 挂无提示；有料零挂 Soft 文案（不升 Hard）
        self.assertEqual(mod.image_option_errors("lite", 0, material_count=0), [])
        self.assertTrue(mod.image_option_errors("lite", 0, material_count=3))
        self.assertEqual(mod.image_option_errors("lite", 1, material_count=3), [])
        self.assertEqual(mod.image_option_errors("lite", 2, material_count=3), [])
        self.assertTrue(mod.image_option_errors("lite", 3, material_count=3))

    def test_image_option_lite_cap_and_other_tiers(self) -> None:
        """精简上限 Soft；有料/multi 零挂 Soft 文案。不配图挂图记清单。"""
        mod = load()
        self.assertEqual(mod.image_option_errors("lite", 0, material_count=0), [])
        zero = mod.image_option_errors("lite", 0, material_count=2)
        self.assertTrue(zero and any("挂图内容页=0" in item for item in zero))
        self.assertTrue(any("不挡发布" in item for item in zero))
        self.assertEqual(mod.image_option_errors("lite_candidates", 2), [])
        self.assertTrue(mod.image_option_errors("lite", 3))
        self.assertTrue(any("源图与生图合计" in item for item in mod.image_option_errors("lite", 3)))
        self.assertTrue(mod.image_option_errors("none", 1))
        self.assertEqual(mod.image_option_errors("none", 0), [])
        multi_zero = mod.image_option_errors("multi", 0)
        self.assertTrue(
            multi_zero and any("挂图内容页=0" in item for item in multi_zero)
        )
        self.assertTrue(any("不挡发布" in item for item in multi_zero))
        self.assertEqual(mod.image_option_errors("multi", 1), [])
        multi_c_zero = mod.image_option_errors("multi_candidates", 0)
        self.assertTrue(
            multi_c_zero and any("挂图内容页=0" in item for item in multi_c_zero)
        )

    def test_image_option_none_counts_user_images(self) -> None:
        import shutil

        mod = load()
        root = Path(__file__).with_name("_tmp_gen_count")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        write_quality_outline(root, ["甲"])
        (root / "user_constraints.json").write_text(
            json.dumps({"image_option": "none"}, ensure_ascii=False),
            encoding="utf-8",
        )
        (root / "images").mkdir()
        (root / "images" / "own.png").write_bytes(b"png")
        write_page(
            root,
            1,
            {
                "logic": "并列",
                "content_type": "图文",
                "layout_mode": "图文对开",
                "design_note": "布局框架：对开。主区样式：左右对开。视觉重心：偏左。图 x=0 y=0 宽 400px",
                "fallback": "",
            },
            SHELL.format(
                slot='<img src="images/own.png"><svg><line x1="0" y1="0" x2="1" y2="1"/></svg>'
            ),
        )
        errors = mod.validate(root, "quality", template="cmit")
        self.assertFalse(any("image_option=none" in item for item in errors))
        self.assertTrue(any("image_option=none" in item for item in mod.LAST_QA_ISSUES))
        (root / "generated").mkdir()
        (root / "generated" / "ai.png").write_bytes(b"png")
        html_path = root / "html_output" / "c01.html"
        html_path.write_text(
            html_path.read_text(encoding="utf-8").replace("images/own.png", "generated/ai.png"),
            encoding="utf-8",
        )
        errors = mod.validate(root, "quality", template="cmit")
        self.assertFalse(any("image_option=none" in item for item in errors))
        self.assertTrue(any("image_option=none" in item for item in mod.LAST_QA_ISSUES))
        shutil.rmtree(root)


class TestUserConstraintsPages(unittest.TestCase):
    def test_page_preset_13_15_bounds(self) -> None:
        import importlib.util

        path = Path(__file__).with_name("user_constraints.py")
        spec = importlib.util.spec_from_file_location("user_constraints", path)
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        root = Path(__file__).with_name("_tmp_page_budget")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        (root / "user_constraints.json").write_text(
            json.dumps(
                {
                    "page_preset": "13-15",
                    "presentation_preference": "balanced",
                    "image_option": "none",
                    "visual_asset_source": "none",
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        # 计页页 = 内容 + 封面 + 尾页 + 目录/点亮；13–15 档
        short = {"pages": [{"title": f"P{i}"} for i in range(7)]}  # 7+2=9 < 13
        errs = mod.user_constraint_errors(root, short)
        self.assertTrue(any("计页页" in e or "13–15" in e or "13-15" in e for e in errs))
        ok = {
            "pages": [{"title": f"P{i}"} for i in range(10)]
            + [{"title": "目录", "page_type": "lit_toc"}]
        }  # 10内容+1点亮+封面+尾页=13
        self.assertEqual(mod.user_constraint_errors(root, ok), [])
        long = {"pages": [{"title": f"P{i}"} for i in range(14)]}  # 14+2=16 > 15
        self.assertTrue(any("计页页" in e for e in mod.user_constraint_errors(root, long)))
        grouped = {
            "chapters": [{"title": "甲"}, {"title": "乙"}],
            "pages": [{"title": f"P{i}", "chapter": 1 if i < 5 else 2} for i in range(9)],
        }  # 9 内容 + 2 点亮 + 封面尾页 = 13，cmit
        self.assertEqual(mod.user_constraint_errors(root, grouped, template="cmit"), [])
        import shutil

        shutil.rmtree(root)

    def test_presentation_and_image_enums(self) -> None:
        import importlib.util

        path = Path(__file__).with_name("user_constraints.py")
        spec = importlib.util.spec_from_file_location("user_constraints", path)
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        root = Path(__file__).with_name("_tmp_pref_enum")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        (root / "user_constraints.json").write_text(
            json.dumps({"presentation_preference": "poster", "image_option": "huge"}),
            encoding="utf-8",
        )
        errs = mod.user_constraint_errors(root, {"pages": [{"title": "A"}]})
        self.assertTrue(any("presentation_preference" in e for e in errs))
        self.assertTrue(any("image_option" in e for e in errs))
        import shutil

        shutil.rmtree(root)


class TestContentLayouts(unittest.TestCase):
    def test_subtype_layouts_exist_and_count_cells(self) -> None:
        mod = load()
        root = Path(__file__).resolve().parents[1] / "html" / "modes"
        names = ("文本要点", "图标加文字", "双栏", "半幅大图", "大号数字", "对比栏", "图片网格")
        for name in names:
            self.assertIn(name, mod.MODES)
            self.assertTrue((root / mod.MODES[name]).is_file())
        grid_short = mod.fast_layout_errors("图片网格", "<img><img><img>")
        self.assertTrue(any("3 张" in item for item in grid_short))
        self.assertTrue(any("步骤文字" in item for item in grid_short))
        step = "<article>步骤</article>"
        self.assertEqual(mod.fast_layout_errors("图片网格", step + "<img>" * 4), [])
        self.assertEqual(mod.fast_layout_errors("图片网格", step + "<img>" * 6), [])
        self.assertTrue(any("1 到 4" in item for item in mod.fast_layout_errors("大号数字", "<p>0</p>")))
        self.assertEqual(mod.fast_layout_errors("大号数字", '<p data-shape="stat">3</p>'), [])
        self.assertEqual(
            mod.fast_layout_errors(
                "双栏",
                '<div style="height:100%"><article>步骤</article><div style="aspect-ratio:2940/1120"><img src="a.png"></div></div>',
            ),
            [],
        )
        self.assertTrue(
            any("1/1" in item for item in mod.fast_layout_errors("双栏", '<article>步骤</article><div style="aspect-ratio:1/1"><img src="a.png"></div>'))
        )
        self.assertTrue(
            any(
                "铺满" in item
                for item in mod.fast_layout_errors(
                    "主图",
                    '<div style="height:320px"><article>步骤</article><img src="a.png" style="aspect-ratio:2940/1120"></div>',
                )
            )
        )
        self.assertTrue(any("1 个文字格" in item for item in mod.fast_layout_errors("半幅大图", "<img>")))
        self.assertTrue(
            any(
                "过高" in item
                for item in mod.fast_layout_errors(
                    "自由分区",
                    '<article style="height:460px"><b>01</b><p>一行命令</p></article>',
                )
            )
        )
        self.assertFalse(
            any(
                "过高" in item
                for item in mod.fast_layout_errors(
                    "自由分区",
                    '<article style="height:168px"><b>01</b><h3>标题</h3><p>一行命令</p></article>',
                )
            )
        )
        self.assertTrue(mod.fast_missing_marker("<b>01</b><h3>标题</h3><p>一行说明</p>"))
        self.assertFalse(mod.fast_missing_marker('<b>01</b><div style="border-left:6px solid #1A6FB5"></div>'))
        self.assertTrue(any("箭头" in item for item in mod.fast_layout_errors("纵向时间线", "<article>步骤</article>" * 3)))
        self.assertFalse(
            any(
                "箭头" in item
                for item in mod.fast_layout_errors(
                    "纵向时间线",
                    '<div data-shape="arrow"></div>' + "<article>步骤</article>" * 3,
                )
            )
        )
        self.assertTrue(
            any("省略号" in item for item in mod.fast_layout_errors("文本要点", "<article><p>docker tag artifactory…</p></article>" * 3))
        )
        self.assertTrue(
            any(
                "步骤文字" in item
                for item in mod.fast_layout_errors(
                    "主图",
                    '<div style="aspect-ratio:2940/1120"><img src="a.png"></div><p>说明</p>',
                )
            )
        )
        self.assertEqual(
            mod.fast_layout_errors(
                "主图",
                '<div style="height:100%"><article><p>步骤</p></article><div style="flex:1;aspect-ratio:2940/1120"><img src="a.png"></div></div>',
            ),
            [],
        )

    def test_quality_axes_must_differ_on_two(self) -> None:
        """相邻 design_note 不足两维差异记入清单；换两维且换槽几何后清单里没有这一条。"""
        mod = load()
        root = Path(__file__).with_name("_tmp_quality_axes")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        write_quality_outline(root, ["甲", "乙"])
        slot_a = (
            '<div style="position:absolute;left:0;top:12px;width:560px;height:400px;'
            'background:linear-gradient(160deg,#F0F5FF,#E6EFFF)"><div>01</div><p>短句</p></div>'
            '<div style="position:absolute;left:600px;top:12px;width:560px;height:400px;'
            'background:linear-gradient(160deg,#0070C0,#2B7DE9)"><div>02</div><p>短句</p></div>'
            '<svg><line x1="560" y1="200" x2="600" y2="200"/></svg>'
            '<div data-band="bottom"><p>结论</p></div>'
        )
        slot_b = (
            '<div style="position:absolute;left:0;top:12px;width:360px;height:400px;'
            'background:linear-gradient(160deg,#F0F5FF,#E6EFFF)"><div>01</div><p>短句</p></div>'
            '<div style="position:absolute;left:400px;top:12px;width:360px;height:400px;'
            'background:linear-gradient(160deg,#E8F0FE,#D4E4FC)"><div>02</div><p>短句</p></div>'
            '<div style="position:absolute;left:800px;top:12px;width:360px;height:400px;'
            'background:linear-gradient(160deg,#0070C0,#2B7DE9)"><div>03</div><p>短句</p></div>'
            '<svg><line x1="360" y1="200" x2="400" y2="200"/><polygon points="400,200 390,194 390,206"/>'
            '<line x1="760" y1="200" x2="800" y2="200"/><polygon points="800,200 790,194 790,206"/></svg>'
            '<div data-band="bottom"><p>结论</p></div>'
        )
        write_page(
            root,
            1,
            {
                "logic": "矩阵",
                "content_type": "对比",
                "layout_mode": "矩阵网格",
                "design_note": "布局框架：网格。主区样式：白卡组。视觉重心：居中。卡 x=0 y=0 宽 580px",
                "fallback": "",
            },
            SHELL.format(slot=slot_a),
        )
        write_page(
            root,
            2,
            {
                "logic": "流程",
                "content_type": "时间线",
                "layout_mode": "横向流程",
                "design_note": "布局框架：网格。主区样式：白卡组。视觉重心：偏左。卡 x=0 y=0 宽 580px",
                "fallback": "",
            },
            SHELL.format(slot=slot_b),
        )
        close = mod.validate(root, "quality")
        self.assertFalse(any("不足两维" in item for item in close))
        self.assertTrue(any("不足两维" in item for item in mod.LAST_QA_ISSUES))
        brief = json.loads((root / "layout" / "page_2.json").read_text(encoding="utf-8"))
        brief["design_note"] = (
            "布局框架：流程。主区样式：浅底分区。视觉重心：偏左。三步 x=0/400/800 y=12 宽 360px"
        )
        (root / "layout" / "page_2.json").write_text(
            json.dumps(brief, ensure_ascii=False), encoding="utf-8"
        )
        apart = mod.validate(root, "quality")
        self.assertFalse(any("不足两维" in item or "缺少布局框架" in item for item in apart))
        self.assertFalse(any("不足两维" in item for item in mod.LAST_QA_ISSUES))
        self.assertFalse(any("骨架指纹相同" in item for item in apart))
        self.assertFalse(any("骨架指纹相同" in item for item in mod.LAST_QA_ISSUES))
        # 同几何再写一页 → 骨架指纹 Hard
        write_page(
            root,
            2,
            {
                "logic": "流程",
                "content_type": "时间线",
                "layout_mode": "横向流程",
                "design_note": (
                    "布局框架：流程。主区样式：浅底分区。视觉重心：偏左。"
                    "两卡 x=0/600 y=12 宽 560px"
                ),
                "fallback": "",
            },
            SHELL.format(slot=slot_a),
        )
        same_fp = mod.validate(root, "quality")
        self.assertTrue(any("骨架指纹相同" in item for item in same_fp))
        import shutil

        shutil.rmtree(root)

    def test_content_type_must_match_layout(self) -> None:
        mod = load()
        self.assertEqual(mod.content_type_errors("对比", "矩阵网格", "矩阵"), [])
        self.assertEqual(mod.content_type_errors("文本", "树形层次", "层次"), [])
        self.assertTrue(any("不能用版式" in item for item in mod.content_type_errors("文本", "横向流程", "并列")))
        self.assertTrue(any("版式应为树形层次" in item for item in mod.content_type_errors("文本", "文本要点", "层次")))
        self.assertTrue(mod.font_errors("quality", '<p style="font-size:14px">甲</p>'))
        self.assertEqual(mod.font_errors("quality", '<p style="font-size:20px">甲</p>'), [])
        self.assertTrue(any("正文" in item for item in mod.font_errors("fast", '<p style="font-size:18px">甲</p>')))
        self.assertEqual(mod.font_errors("fast", '<p style="font-size:16px">甲</p><h3 style="font-size:24px">题</h3>'), [])
        self.assertEqual(
            mod.fill_edge_errors([{"page": "c01.html", "warned": [{"reason": "text crosses fill edge (20% of text) vs .card"}]}]),
            ["c01.html: text crosses fill edge (20% of text) vs .card"],
        )
        self.assertEqual(mod.fill_edge_errors([{"page": "c01.html", "warned": []}]), [])

    def test_audit_rewrite_rules(self) -> None:
        mod = load()
        report = {
            "issues": [
                {"rule": "OUT_OF_CANVAS", "severity": "error", "message": "超出画布"},
                {"rule": "TEXT_OVERFLOW", "severity": "error", "message": "文字超出内容区约 20px"},
                {"rule": "TEXT_OVERFLOW", "severity": "error", "message": "文字超出内容区约 6px"},
                {"rule": "LOW_CONTRAST", "severity": "error", "message": "对比度 1.20 < 3"},
                {"rule": "OVERLAP", "severity": "warning", "message": "兄弟元素重叠 8×2"},
                {"rule": "FONT_TOO_SMALL", "severity": "info", "message": "字号 14px"},
            ]
        }
        lines = mod.classify_audit_report(3, report)
        self.assertIn("P3 slide-audit 改页 OUT_OF_CANVAS：超出画布", lines)
        self.assertTrue(any("改页 TEXT_OVERFLOW" in item and "20px" in item for item in lines))
        self.assertTrue(any("记录 TEXT_OVERFLOW" in item and "6px" in item for item in lines))
        self.assertTrue(any("记录 LOW_CONTRAST" in item for item in lines))
        self.assertTrue(any("记录 OVERLAP" in item for item in lines))
        self.assertFalse(any("FONT_TOO_SMALL" in item for item in lines))
        self.assertEqual(mod.classify_audit_report(1, []), ["P1 slide-audit 未跑：报告无法解析"])

    def test_image_slot_cover_soft_warn(self) -> None:
        """OPT-TE-31：object-fit:cover 裁切材料图 → Soft WARN，contain 不报。"""
        mod = load()
        cover = (
            '<div class="img-frame" style="width:600px;height:420px">'
            '<img src="a.png" style="width:100%;height:100%;object-fit:cover"/></div>'
        )
        contain = cover.replace("object-fit:cover", "object-fit:contain")
        cover_warns = mod.image_slot_geometry_warns(cover)
        contain_warns = mod.image_slot_geometry_warns(contain)
        self.assertTrue(any("object-fit:cover" in w for w in cover_warns))
        self.assertFalse(any("object-fit:cover" in w for w in contain_warns))

    def test_fill_edge_does_not_withhold_pptx(self) -> None:
        import shutil

        mod = load()
        root = Path(__file__).with_name("_tmp_fill_edge_keep")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        temp = root / "html_output" / "deck.tmp.pptx"
        temp.parent.mkdir()
        temp.write_bytes(b"PK")
        Path(str(temp) + ".report.json").write_text(
            json.dumps(
                [{"page": "c01.html", "warned": [{"reason": "text crosses fill edge (20% of text) vs .card"}]}],
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        final = mod.publish_pptx(root, temp)
        self.assertTrue(final.is_file())
        issues = json.loads((root / ".temp" / "qa-issues.json").read_text(encoding="utf-8"))
        self.assertFalse(issues["blocked_delivery"])
        self.assertTrue(any("text crosses fill edge" in item for item in issues["items"]))
        shutil.rmtree(root)

    def test_missing_html_stays_open_empty_note_is_hard(self) -> None:
        """缺页仍只进清单；空 design_note 为 Hard。"""
        import shutil

        mod = load()
        root = Path(__file__).with_name("_tmp_quality_gap")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        write_quality_outline(root, ["甲", "乙"])
        cards = "".join(
            '<div style="background:#fff">'
            '<div style="width:44px;height:44px;background:#E8F0FE"><svg><path d="M4 4h16v16H4z"/></svg></div>'
            f'<div>0{i}</div><h3>标题标题标题</h3><p>标签</p>'
            '<p>描述文字描述文字描述文字描述文字描述文字描述文字描述文字描述文字描述文字描述文字</p>'
            '<div style="width:40px;height:4px;background:#0070C0"></div>'
            '<div style="border-radius:9999px">标签一</div><div style="border-radius:9999px">标签二</div></div>'
            for i in range(1, 5)
        )
        lines = "".join(
            f'<line x1="{i * 20}" y1="0" x2="{i * 20}" y2="40"/>' for i in range(1, 5)
        )
        band = (
            '<div data-band="bottom" style="height:48px;background:linear-gradient(90deg,#F0F5FF,#D4E4FC)">'
            "<p>结论句结论句结论句结论句结论句结论句结论句结论句结论句</p>"
            '<div style="border-radius:9999px">条目一</div><div style="border-radius:9999px">条目二</div>'
            '<div style="border-radius:9999px">条目三</div><div style="border-radius:9999px">条目四</div></div>'
        )
        write_page(
            root,
            1,
            {
                "logic": "矩阵",
                "content_type": "对比",
                "layout_mode": "矩阵网格",
                "design_note": "",
                "fallback": "",
            },
            SHELL.format(slot=cards + f"<svg>{lines}</svg>" + band),
        )
        errors = mod.validate(root, "quality")
        self.assertTrue(any("design_note 为空" in item for item in errors))
        self.assertFalse(any("design_note 为空" in item for item in mod.LAST_QA_ISSUES))
        self.assertFalse(any("缺少 c02.html" in item for item in errors))
        self.assertFalse(any("缺少 page_2.json" in item for item in errors))
        self.assertTrue(any("缺少 c02.html" in item for item in mod.LAST_QA_ISSUES))
        self.assertTrue(any("缺少 page_2.json" in item for item in mod.LAST_QA_ISSUES))
        shutil.rmtree(root)

    def test_note_without_coordinates_is_hard(self) -> None:
        """非空但坐标线索为 0 → Soft/QA；缺三轴仍只进清单。空笔记另测仍 Hard。"""
        import shutil

        mod = load()
        root = Path(__file__).with_name("_tmp_quality_nocoord")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        write_quality_outline(root, ["甲"])
        write_page(
            root,
            1,
            {
                "logic": "矩阵",
                "content_type": "对比",
                "layout_mode": "矩阵网格",
                "design_note": "只有说明没有坐标",
                "fallback": "",
            },
            SHELL.format(slot="<p>正文</p>"),
        )
        errors = mod.validate(root, "quality")
        self.assertFalse(any("坐标线索不足2处" in item for item in errors))
        self.assertTrue(any("坐标线索不足2处" in item for item in mod.LAST_QA_ISSUES))
        self.assertFalse(any("design_note 为空" in item for item in errors))
        self.assertFalse(any("design_note 缺少" in item for item in errors))
        self.assertTrue(any("design_note 缺少" in item for item in mod.LAST_QA_ISSUES))
        shutil.rmtree(root)

    def test_design_note_column_and_shape_volume_are_soft(self) -> None:
        """三卡对不上列数、小形状/文本框不足 → Soft，不进 errors。"""
        mod = load()

        def cards(n: int) -> str:
            return "".join(
                '<div style="position:absolute;left:'
                f'{40 + i * 400}px;top:40px;width:360px;height:320px">卡{i}</div>'
                for i in range(n)
            )

        note = "本页三卡 y=40 高 320 宽 360"
        self.assertTrue(any("三卡" in item for item in mod.design_note_html_soft_warns(note, cards(2))))
        self.assertEqual(mod.design_note_html_soft_warns(note, cards(3)), [])
        self.assertEqual(
            mod.design_note_html_soft_warns("两栏对照 y=40 高 320 宽 360", cards(2)),
            [],
        )
        self.assertTrue(mod.design_note_html_soft_warns("双栏 y=40 高 320", cards(3)))
        self.assertEqual(mod.design_note_html_soft_warns("没有列数 y=40 高 320 宽 200", cards(2)), [])

        sparse = mod.quality_shape_volume_soft_warns("<p>只有一段</p>")
        self.assertTrue(any("te23c" in item and "25" in item and "只是追求" in item for item in sparse))
        self.assertTrue(any("18" in item for item in sparse))
        self.assertTrue(any("拆短标签" in item for item in sparse))
        rich = "".join(f'<line x1="{i}" y1="0" x2="{i}" y2="4"/>' for i in range(25))
        rich += "".join(f"<p>标签{i}</p>" for i in range(18))
        self.assertEqual(mod.quality_shape_volume_soft_warns(rich), [])

    def test_assemble_skips_missing_content_page(self) -> None:
        import postprocess

        mod = load()
        root = Path(__file__).with_name("_tmp_assemble_skip")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        write_quality_outline(root, ["甲", "乙"])
        html_dir = root / "html_output"
        html_dir.mkdir()
        (html_dir / "c01.html").write_text("<html><body>甲</body></html>", encoding="utf-8")
        (html_dir / "c02.html").write_text("", encoding="utf-8")
        original = postprocess.ensure_deck_chrome
        postprocess.ensure_deck_chrome = lambda *_args, **_kwargs: None
        try:
            slides = mod.assemble(root, "cmit")
        finally:
            postprocess.ensure_deck_chrome = original
        names = [path.name for path in slides]
        self.assertIn("c01.html", names)
        self.assertNotIn("c02.html", names)
        import shutil

        shutil.rmtree(root)

    def test_factory_wall_soft_warns_equal_three_cards(self) -> None:
        mod = load()
        inner = (
            '<div style="position:absolute;left:40px;top:20px;width:360px;height:200px"></div>'
            '<div style="position:absolute;left:420px;top:20px;width:360px;height:200px"></div>'
            '<div style="position:absolute;left:800px;top:20px;width:360px;height:200px"></div>'
            '<path d="M1 2h3"></path><path d="M1 2h3"></path><path d="M1 2h3"></path>'
        )
        warns = mod.factory_wall_soft_warns(inner)
        self.assertTrue(any("等宽三卡" in w for w in warns))
        self.assertTrue(any("icon path" in w for w in warns))

    def test_slot_overlap_errors_detects_crossing_cards(self) -> None:
        mod = load()
        inner = (
            '<div style="position:absolute;left:0px;top:0px;width:1184px;height:72px"></div>'
            '<div style="position:absolute;left:40px;top:40px;width:500px;height:300px"></div>'
        )
        errs = mod.slot_overlap_errors(inner)
        self.assertTrue(any("相交" in e for e in errs))

    def test_assemble_materializes_chrome_html_from_svg(self) -> None:
        """ensure_deck_chrome 只写 SVG 时，assemble 须誊成 s_cover / lit / end。"""
        import postprocess

        mod = load()
        root = Path(__file__).with_name("_tmp_assemble_chrome_html")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        write_quality_outline(root, ["甲"])
        html_dir = root / "html_output"
        html_dir.mkdir()
        (html_dir / "c01.html").write_text("<html><body>甲</body></html>", encoding="utf-8")
        svg_dir = root / "svg_output"
        svg_dir.mkdir()
        mini = (
            '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="768">'
            '<rect width="1280" height="768" fill="#fff"/>'
            '<text x="640" y="400" font-size="40" text-anchor="middle">壳</text>'
            "</svg>"
        )
        (svg_dir / "00_cover.svg").write_text(mini, encoding="utf-8")
        (svg_dir / "01a_lit_toc.svg").write_text(mini, encoding="utf-8")
        (svg_dir / "99_ending.svg").write_text(mini, encoding="utf-8")

        def fake_chrome(project: Path, template: str) -> None:
            del project, template

        original = postprocess.ensure_deck_chrome
        postprocess.ensure_deck_chrome = fake_chrome
        try:
            slides = mod.assemble(root, "cmint")
        finally:
            postprocess.ensure_deck_chrome = original
        names = [path.name for path in slides]
        self.assertEqual(
            names,
            ["s_cover.html", "s_01a_lit_toc.html", "c01.html", "s_end.html"],
        )
        for name in ("s_cover.html", "s_01a_lit_toc.html", "s_end.html"):
            self.assertTrue((html_dir / name).is_file())
            self.assertGreater((html_dir / name).stat().st_size, 0)
        import shutil

        shutil.rmtree(root)

    def test_purge_orphan_chrome_html_drops_stale_chapter(self) -> None:
        """换模板后无 SVG 的 s_*a_chapter.html 必须删掉，否则 cmit 会吃到 cmext 章节页。"""
        mod = load()
        root = Path(__file__).with_name("_tmp_purge_orphan_chrome")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        html_dir = root / "html_output"
        svg_dir = root / "svg_output"
        html_dir.mkdir(parents=True)
        svg_dir.mkdir(parents=True)
        (html_dir / "s_01a_chapter.html").write_text("<html>cmext脏页</html>", encoding="utf-8")
        (html_dir / "s_01a_lit_toc.html").write_text("<html>应保留</html>", encoding="utf-8")
        (html_dir / "s_00b_toc.html").write_text("<html>旧总目录</html>", encoding="utf-8")
        (svg_dir / "01a_lit_toc.svg").write_text("<svg/>", encoding="utf-8")
        removed = mod.purge_orphan_chrome_html(root)
        self.assertIn("s_01a_chapter.html", removed)
        self.assertIn("s_00b_toc.html", removed)
        self.assertFalse((html_dir / "s_01a_chapter.html").is_file())
        self.assertFalse((html_dir / "s_00b_toc.html").is_file())
        self.assertTrue((html_dir / "s_01a_lit_toc.html").is_file())
        import shutil

        shutil.rmtree(root)

    def test_export_retries_once(self) -> None:
        import subprocess

        mod = load()
        root = Path(__file__).with_name("_tmp_export_retry")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        calls = {"n": 0}

        def fail(cmd):
            calls["n"] += 1
            raise subprocess.CalledProcessError(1, cmd)

        with self.assertRaises(mod.ConvertFailed):
            mod.export(root, [], 9, runner=fail)
        self.assertEqual(calls["n"], 2)
        import shutil

        shutil.rmtree(root)

    def test_export_second_attempt_returns_pptx(self) -> None:
        import subprocess

        mod = load()
        root = Path(__file__).with_name("_tmp_export_ok")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        calls = {"n": 0}

        def once(cmd):
            calls["n"] += 1
            if calls["n"] == 1:
                raise subprocess.CalledProcessError(1, cmd)
            dest = Path(cmd[cmd.index("-o") + 1])
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(b"PK")

        final = mod.export(root, [], 9, runner=once)
        self.assertEqual(calls["n"], 2)
        self.assertEqual(final, mod.delivery_pptx_path(root))
        self.assertTrue(final.is_file())
        import shutil

        shutil.rmtree(root)

    def test_convert_failure_registers_html(self) -> None:
        import shutil

        mod = load()
        root = Path(__file__).with_name("_tmp_html_fallback")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        temp = root / "html_output" / "deck.tmp.pptx"
        temp.parent.mkdir()
        temp.write_bytes(b"PK")
        page = root / "html_output" / "c01.html"
        page.write_text("<html><body>甲</body></html>", encoding="utf-8")
        with self.assertRaises(mod.ConvertFailed):
            mod.publish_pptx(root, temp)
        dest = mod.deliver_html_fallback(root, [page], "转换报告缺失，转换未完成")
        self.assertEqual(dest.name, "index.html")
        payload = json.loads((root / ".temp" / "deliverables.json").read_text(encoding="utf-8"))
        self.assertEqual(payload["delivery"], "html")
        self.assertIn("PPT 未生成", payload["note"])
        issues = json.loads((root / ".temp" / "qa-issues.json").read_text(encoding="utf-8"))
        self.assertFalse(issues["blocked_delivery"])
        self.assertTrue(any("PPT 未生成" in item for item in issues["items"]))
        shutil.rmtree(root)


class TestPptxMergeGate(unittest.TestCase):
    def test_duplicate_slide_block_errors(self) -> None:
        mod = load()
        ok = [f"page-{i}" for i in range(10)]
        self.assertEqual(mod.duplicate_slide_block_errors(ok), [])
        bad = ["A", "B", "C", "D", "E"] * 3
        errs = mod.duplicate_slide_block_errors(bad)
        self.assertTrue(errs)
        self.assertTrue(any("重复页块" in item for item in errs))

    def test_merge_pptx_zip_appends_unique_slides(self) -> None:
        """ZIP 合并须保留各批不同页，不能变成末批×N。"""
        import tempfile

        mod = load()

        def mini_pptx(path: Path, texts: list[str]) -> None:
            """最小可被 python-pptx 打开的多页包（仅指纹用）。"""
            from pptx import Presentation
            from pptx.util import Inches, Pt

            prs = Presentation()
            prs.slide_width = Inches(13.333)
            prs.slide_height = Inches(7.5)
            blank = prs.slide_layouts[6]
            for text in texts:
                slide = prs.slides.add_slide(blank)
                box = slide.shapes.add_textbox(Inches(0.5), Inches(0.5), Inches(10), Inches(1))
                box.text_frame.paragraphs[0].text = text
                box.text_frame.paragraphs[0].font.size = Pt(24)
            prs.save(str(path))

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            a = root / "a.pptx"
            b = root / "b.pptx"
            c = root / "c.pptx"
            dest = root / "merged.pptx"
            mini_pptx(a, ["batch1-cover", "batch1-p2", "batch1-p3"])
            mini_pptx(b, ["batch2-p1", "batch2-p2", "batch2-p3"])
            mini_pptx(c, ["batch3-p1", "batch3-p2", "batch3-p3"])
            mod.merge_pptx_zip([a, b, c], dest)
            fps = mod.pptx_slide_text_fingerprints(dest)
            self.assertEqual(len(fps), 9)
            self.assertTrue(any("batch1" in item for item in fps))
            self.assertTrue(any("batch2" in item for item in fps))
            self.assertTrue(any("batch3" in item for item in fps))
            self.assertEqual(mod.duplicate_slide_block_errors(fps), [])


class TestSpotcheck(unittest.TestCase):
    def slides(self) -> list[Path]:
        return [Path("s_cover.html"), Path("c01.html"), Path("s_end.html")]

    def test_missing_soffice_still_records_undone(self) -> None:
        import check_render_backend

        mod = load()
        root = Path(__file__).with_name("_tmp_spot_missing")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        original = check_render_backend._candidates
        check_render_backend._candidates = lambda: []
        try:
            record = mod.run_spotcheck(root, root / "deck.pptx", self.slides())
        finally:
            check_render_backend._candidates = original
        self.assertEqual(record["status"], "未做")
        self.assertFalse(record["visual_pass"])
        self.assertTrue((root / ".temp" / "spotcheck.json").is_file())
        import shutil

        shutil.rmtree(root)

    def test_convert_failure_does_not_retry(self) -> None:
        import subprocess

        import check_render_backend

        mod = load()
        root = Path(__file__).with_name("_tmp_spot_fail")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        soffice = root / "soffice.exe"
        soffice.write_bytes(b"")
        calls = {"n": 0}

        def once(cmd, **_kwargs):
            calls["n"] += 1
            return subprocess.CompletedProcess(cmd, 1)

        original = check_render_backend._candidates
        old_run = subprocess.run
        check_render_backend._candidates = lambda: [soffice]
        subprocess.run = once
        try:
            record = mod.run_spotcheck(root, root / "deck.pptx", self.slides())
        finally:
            check_render_backend._candidates = original
            subprocess.run = old_run
        self.assertEqual(calls["n"], 1)
        self.assertEqual(record["status"], "未做")
        self.assertFalse(record["visual_pass"])
        import shutil

        shutil.rmtree(root)

    def test_pdf_marks_checked_pages(self) -> None:
        import subprocess

        import check_render_backend

        mod = load()
        root = Path(__file__).with_name("_tmp_spot_ok")
        if root.exists():
            import shutil

            shutil.rmtree(root)
        root.mkdir()
        soffice = root / "soffice.exe"
        soffice.write_bytes(b"")

        def write_pdf(cmd, **_kwargs):
            outdir = Path(cmd[cmd.index("--outdir") + 1])
            outdir.mkdir(parents=True, exist_ok=True)
            (outdir / "deck.pdf").write_bytes(b"%PDF-1.4")
            return subprocess.CompletedProcess(cmd, 0)

        original = check_render_backend._candidates
        old_run = subprocess.run
        check_render_backend._candidates = lambda: [soffice]
        subprocess.run = write_pdf
        try:
            record = mod.run_spotcheck(root, root / "deck.pptx", self.slides())
        finally:
            check_render_backend._candidates = original
            subprocess.run = old_run
        self.assertEqual(record["status"], "已抽检")
        self.assertFalse(record["visual_pass"])
        self.assertFalse(record["version_pinned"])
        self.assertEqual([item["role"] for item in record["pages"]], ["封面", "内容页", "尾页"])
        self.assertIn("不是钉死的", record["note"])
        import shutil

        shutil.rmtree(root)


class TestContentImageDataUri(unittest.TestCase):
    def test_content_images_become_data_uri_and_background_stays(self) -> None:
        import base64
        import re
        import shutil

        mod = load()
        root = Path(__file__).with_name("_tmp_content_image_data_uri")
        if root.exists():
            shutil.rmtree(root)
        png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
        )
        try:
            (root / "images").mkdir(parents=True)
            (root / "generated").mkdir()
            (root / "html_output").mkdir()
            (root / "images" / "a.png").write_bytes(png)
            (root / "generated" / "b.png").write_bytes(png)
            page = root / "html_output" / "c01.html"
            page.write_text(
                '<div style="background-image:url(../assets/cmit/slide_background.png)"></div>'
                '<img src="images/a.png">'
                '<img src="../generated/b.png">'
                '<img src="data:image/png;base64,AAAA">'
                '<img src="images/missing.png">',
                encoding="utf-8",
            )
            notes = mod.rewrite_content_image_uris(root)
            text = page.read_text(encoding="utf-8")
            found = re.findall(r'<img\b[^>]*\bsrc="([^"]+)"', text, re.I)
            self.assertEqual(notes, [])
            self.assertEqual(len(found), 4)
            self.assertTrue(found[0].startswith("data:image/png;base64,"))
            self.assertTrue(found[1].startswith("data:image/png;base64,"))
            self.assertNotIn("file://", text)
            self.assertEqual(base64.b64decode(found[0].split(",", 1)[1]), png)
            self.assertEqual(base64.b64decode(found[1].split(",", 1)[1]), png)
            self.assertEqual(found[2], "data:image/png;base64,AAAA")
            self.assertEqual(found[3], "images/missing.png")
            self.assertIn(
                "background-image:url(../assets/cmit/slide_background.png)",
                text,
            )
        finally:
            shutil.rmtree(root, ignore_errors=True)

    def test_html_delivery_registers_index_and_shell_bg(self) -> None:
        import shutil

        mod = load()
        root = Path(__file__).with_name("_tmp_html_shell_register")
        if root.exists():
            shutil.rmtree(root)
        png = b"\x89PNG\r\n\x1a\nfake-shell-bg"
        try:
            asset = root / "assets" / "cmit" / "slide_background.png"
            asset.parent.mkdir(parents=True)
            asset.write_bytes(png)
            page = root / "html_output" / "c01.html"
            page.parent.mkdir(parents=True)
            page.write_text(
                '<div style="background-image:url(../assets/cmit/slide_background.png)"></div>'
                '<img src="images/a.png">',
                encoding="utf-8",
            )
            dest = mod.publish_html_delivery(root, [page], "cmit")
            self.assertEqual(dest.name, "index.html")
            payload = json.loads((root / ".temp" / "deliverables.json").read_text(encoding="utf-8"))
            names = [Path(item).name for item in payload["files"]]
            self.assertEqual(payload["delivery"], "html")
            self.assertEqual(names, ["index.html", "shell-bg.png"])
            self.assertNotIn("note", payload)
            self.assertEqual((root / "shell-bg.png").read_bytes(), png)
            text = page.read_text(encoding="utf-8")
            self.assertIn("background-image:url(../shell-bg.png)", text)
            self.assertIn('src="images/a.png"', text)
            (root / "outline.json").write_text(
                json.dumps({"title": "产品规划方案大纲"}, ensure_ascii=False),
                encoding="utf-8",
            )
            deck = mod.delivery_pptx_path(root, today=date(2026, 6, 27))
            deck.write_bytes(b"PK")
            mod.write_deliverables(root, "pptx", deck)
            pptx_payload = json.loads(
                (root / ".temp" / "deliverables.json").read_text(encoding="utf-8")
            )
            self.assertEqual(
                [Path(item) for item in pptx_payload["files"]],
                [deck.resolve()],
            )
            self.assertEqual(deck.name, "产品规划方案0627.pptx")
        finally:
            shutil.rmtree(root, ignore_errors=True)


class TestVisualShots(unittest.TestCase):
    def test_reads_png_from_conversion_and_does_not_launch_browser(self) -> None:
        import shutil

        mod = load()
        root = Path(__file__).with_name("_tmp_visual_shots")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        try:
            (root / "outline.json").write_text(
                json.dumps({"pages": [{"title": "甲"}, {"title": "乙"}]}, ensure_ascii=False),
                encoding="utf-8",
            )
            shot = root / ".temp" / "shots" / "c01.png"
            shot.parent.mkdir(parents=True)
            shot.write_bytes(b"PNG")
            record = mod.write_visual_shots(root)
            self.assertEqual(record["status"], "部分截图")
            self.assertEqual(record["pages"][0]["status"], "已截图")
            self.assertEqual(record["pages"][1]["status"], "未截图")
            self.assertFalse(hasattr(mod, "browser_bin"))
        finally:
            shutil.rmtree(root, ignore_errors=True)


class TestDeliveryName(unittest.TestCase):
    def test_title_date_and_output_dir(self) -> None:
        import shutil

        mod = load()
        root = Path(__file__).with_name("_tmp_delivery_name")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        try:
            (root / "outline.json").write_text(
                json.dumps({"title": "产品/规划:方案大纲"}, ensure_ascii=False),
                encoding="utf-8",
            )
            path = mod.delivery_pptx_path(root, today=date(2026, 10, 25), platform="win32")
            self.assertEqual(path.parent.name, "产品规划方案_output")
            self.assertEqual(path.name, "产品规划方案1025.pptx")
            (root / "outline.json").write_text("{}", encoding="utf-8")
            empty = mod.delivery_pptx_path(root, today=date(2026, 1, 2))
            self.assertEqual(empty.name, "演示文稿0102.pptx")
            (root / "outline.json").write_text(
                json.dumps({"title": "产品/规划:方案*大纲"}, ensure_ascii=False),
                encoding="utf-8",
            )
            self.assertEqual(
                mod.delivery_task_name(root, platform="darwin"),
                "产品规划方案*",
            )
            self.assertEqual(
                mod.delivery_task_name(root, platform="linux"),
                "产品规划:方案*",
            )
            self.assertEqual(
                mod.delivery_task_name(root, platform="win32"),
                "产品规划方案",
            )
        finally:
            shutil.rmtree(root, ignore_errors=True)

    def test_publish_moves_report_out_of_output_dir(self) -> None:
        import shutil

        mod = load()
        root = Path(__file__).with_name("_tmp_delivery_report")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        try:
            (root / "outline.json").write_text(
                json.dumps({"title": "星辰培训"}, ensure_ascii=False),
                encoding="utf-8",
            )
            final = mod.delivery_pptx_path(root, today=date.today())
            final.write_bytes(b"PK")
            report = Path(str(final) + ".report.json")
            report.write_text("[]", encoding="utf-8")
            published = mod.publish_pptx(root, final)
            self.assertEqual(published, final)
            self.assertFalse(report.exists())
            self.assertTrue((root / ".temp" / report.name).is_file())
            names = [item.name for item in final.parent.iterdir()]
            self.assertEqual(names, [final.name])
        finally:
            shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()

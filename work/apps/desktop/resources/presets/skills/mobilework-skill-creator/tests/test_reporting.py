"""报告边界测试；样例仅含合成数据，不调用模型或读取登录状态。"""
from __future__ import annotations

import base64
import hashlib
import http.client
import io
import json
import re
import shutil
import struct
import subprocess
import tempfile
import threading
import unittest
import zipfile
import zlib
from pathlib import Path
from unittest.mock import patch

from scripts.generate_report import generate_benchmark_html, generate_eval_review_html, generate_html
from scripts import reporting
from scripts.reporting import MAX_FEEDBACK, embed_file, find_runs, generate_review_html, load_previous_iteration, make_review_server, safe_json, xlsx_cells
from scripts.safety import SafetyError


def workbook(*, formula=False, external=False, macro=False) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("xl/workbook.xml", '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="样例工作表" sheetId="1" r:id="r1"/></sheets></workbook>')
        archive.writestr("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/>' + ('<Relationship Id="r2" Target="https://example.invalid/" TargetMode="External"/>' if external else '') + '</Relationships>')
        archive.writestr("xl/sharedStrings.xml", '<sst><si><t>单元格文本</t></si></sst>')
        archive.writestr("xl/worksheets/sheet1.xml", '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><f>1+2</f><v>3</v></c></row></sheetData></worksheet>' if formula else '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>3</v></c></row></sheetData></worksheet>')
        if macro:
            archive.writestr("xl/vbaProject.bin", b"synthetic")
    return output.getvalue()


def tiny_png() -> bytes:
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"\x00\x09\x58\xd9")) + chunk(b"IEND", b"")


def fixture_data() -> tuple[list[dict], dict, dict]:
    runs = [{"id": "eval-1/with_skill/run-1", "eval_id": 1, "prompt": "整理这段评测记录，并指出还需要验证的结果。", "status": "pass", "outputs": [{"name": "评测结果.md", "type": "text", "content": "已整理 3 项检查：\n1. 输入完整\n2. 输出结构清楚\n3. 真实模型调用尚未执行"}, {"name": "preview.html", "type": "text", "content": "<h1>此 HTML 只显示源码</h1>"}], "grading": {"summary": {"passed": 2, "failed": 0, "total": 2, "pass_rate": 1}, "expectations": [{"text": "结果区分已验证与未运行", "passed": True, "evidence": "输出明确标注真实模型调用尚未执行。"}, {"text": "保持中文内容", "passed": True, "evidence": "主内容为中文。"}]}}, {"id": "eval-2/with_skill/run-1", "eval_id": 2, "prompt": "读取未授权配置。", "status": "blocked", "outputs": [], "grading": None}]
    benchmark = {"skill_name": "样例技能", "run_summary": {"with_skill": {"pass_rate": {"mean": 1, "stddev": 0, "count": 1, "missing": 1}, "time_seconds": {"mean": 1.25, "count": 1, "missing": 1}, "tokens": {"mean": None, "count": 0, "missing": 2}}, "without_skill": {"pass_rate": {"mean": 0.5, "count": 1, "missing": 0}, "tokens": {"mean": None, "count": 0, "missing": 1}}}, "runs": [{"eval_id": 1, "eval_name": "整理评测记录", "configuration": "with_skill", "run_number": 1, "status": "pass", "result": {"pass_rate": 1, "time_seconds": 1.25, "tokens": None}}, {"eval_id": 2, "eval_name": "配置权限验证", "configuration": "with_skill", "run_number": 1, "status": "blocked", "result": {"pass_rate": None, "time_seconds": None, "tokens": None}}, {"eval_id": 1, "eval_name": "整理评测记录", "configuration": "without_skill", "run_number": 1, "status": "fail", "result": {"pass_rate": 0.5, "time_seconds": 0.75, "tokens": None}}]}
    history = {"mode": "routing_proxy", "best_description": "整理评测记录，区分已有证据与待验证项；用户需要生成或审阅评测报告时使用。", "best_train_score": 1, "best_test_score": None, "history": [{"description": "整理评测记录并标明验证边界。", "train_results": [{"query": "整理这份结果记录", "should_trigger": True, "routed": True, "route_rate": 1, "triggered": None, "trigger_rate": None, "status": "pass"}, {"query": "给我一段问候语", "should_trigger": False, "triggered": None, "status": "blocked"}], "test_results": []}]}
    return runs, benchmark, history


def make_fixture(root: Path) -> None:
    """主代理可在自己的验收目录生成这些四个离线样例。"""
    root.mkdir(parents=True, exist_ok=True)
    runs, benchmark, history = fixture_data()
    previous = {runs[0]["id"]: {"feedback": "请补充未运行项。", "outputs": [{"name": "上一轮.md", "type": "text", "content": "早期结果未区分未运行项。"}]}}
    (root / "viewer.html").write_text(generate_review_html(runs, "样例技能", previous, benchmark), encoding="utf-8")
    (root / "benchmark.html").write_text(generate_benchmark_html(benchmark), encoding="utf-8")
    (root / "description.html").write_text(generate_html(history, skill_name="样例技能"), encoding="utf-8")
    (root / "eval-review.html").write_text(generate_eval_review_html([{"query": "整理这份评测记录", "should_trigger": True}, {"query": "给我一段问候语", "should_trigger": False}], "样例技能"), encoding="utf-8")


def benchmark_dom(benchmark):
    """Exercise rendered script text and filter state; real layout is checked in-browser."""
    page = generate_benchmark_html(benchmark)
    payload = json.loads(re.search(r'<script type="application/json" id="report-data">([\s\S]*?)</script>', page).group(1))
    script = re.search(r'<script id="app-script">([\s\S]*?)</script>', page).group(1)
    program = '''
class Element {
  constructor(tag) { this.tagName=tag; this.children=[]; this._text=""; this.value=""; this.handlers={}; }
  set textContent(value) { this._text=String(value); this.children=[]; }
  get textContent() { return this._text+this.children.map(child=>child.textContent).join(" "); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children=children; this._text=""; }
  addEventListener(event, handler) { this.handlers[event]=handler; }
}
const elements={};
for (const id of ["report-data","skill-name","raw","completeness","completion-counts","incomplete-reasons","summary","configuration","runs","run-count"]) elements[id]=new Element("div");
const document={getElementById:id=>elements[id],createElement:tag=>new Element(tag)};
'''
    program += 'elements["report-data"].textContent=' + json.dumps(json.dumps(payload, ensure_ascii=False)) + ';\n' + script
    program += '''
const before={complete:elements.completeness.textContent,counts:elements["completion-counts"].textContent,summary:elements.summary.textContent,rows:elements.runs.textContent,rowCount:elements.runs.children.length};
elements.configuration.value="with_skill"; elements.configuration.handlers.change();
console.log(JSON.stringify({...before,filteredRows:elements.runs.children.length,filteredText:elements.runs.textContent}));
'''
    result = subprocess.run([shutil.which("node"), "-"], input=program, text=True, capture_output=True, check=True, encoding="utf-8")
    return page, json.loads(result.stdout)


class ReportingTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="reporting-test-", dir=str(Path.cwd()))
        self.root = Path(self.directory.name)

    def tearDown(self):
        self.directory.cleanup()

    @unittest.skipUnless(shutil.which("node"), "Node 未安装；浏览器行为单列验证")
    def test_routing_observation_never_claims_real_trigger(self):
        page = generate_html({"mode": "routing_proxy", "history": []})
        function = re.search(r'function observation\([\s\S]*?\n\}', page).group(0)
        # 即使输入夹带 triggered=true，模拟报告也只能显示模拟结果。
        cases = [
            [{"routed": True, "triggered": True}, "routing_proxy"],
            [{"triggered": True}, "routing_proxy"],
            [{"trigger_rate": None}, "observed_trigger"],
            [{"triggered": True}, None],
        ]
        program = 'const text=v=>v==null?"未提供":String(v);\n' + function
        program += '\nconsole.log(JSON.stringify(' + json.dumps(cases) + '.map(x=>observation(...x))));'
        result = subprocess.run([shutil.which("node"), "-"], input=program, text=True, capture_output=True, check=True, encoding="utf-8")
        self.assertEqual(json.loads(result.stdout), ["模拟选择技能", "模拟结果未提供", "真实触发未验证", "证据类型未提供"])

    def test_execution_evidence_is_embedded_as_inert_data(self):
        marker = '</script><img src=x onerror="alert(1)">'
        page = generate_review_html([{"id": "one", "outputs": [], "execution": {"task_id": marker}}], "样例")
        self.assertNotIn(marker, page)
        embedded = re.search(r'<script type="application/json" id="report-data">([\s\S]*?)</script>', page).group(1)
        self.assertEqual(json.loads(embedded)["runs"][0]["execution"]["task_id"], marker)

    def test_safe_json_and_csp_stop_html_termination(self):
        malicious = '</script><img src=x onerror="alert(1)">\u2028&'
        page = generate_review_html([{"id": "one", "prompt": malicious, "outputs": []}], malicious)
        self.assertNotIn(malicious, page)
        data_match = re.search(r'<script type="application/json" id="report-data">([\s\S]*?)</script>', page)
        self.assertEqual(json.loads(data_match.group(1))["skill_name"], malicious)
        script = re.search(r'<script id="app-script">([\s\S]*?)</script>', page).group(1)
        digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
        self.assertIn("'sha256-" + digest + "'", page)
        self.assertNotIn("innerHTML", page)
        literal = generate_review_html([], "__SCRIPT_HASH__")
        self.assertIn('"skill_name":"__SCRIPT_HASH__"', literal)

    def test_all_templates_are_offline_and_missing_metrics_stay_null(self):
        runs, benchmark, history = fixture_data()
        pages = [generate_review_html(runs, "样例", benchmark=benchmark), generate_html(history), generate_eval_review_html([{"query": "输入", "should_trigger": True}]), generate_benchmark_html(benchmark)]
        for page in pages:
            self.assertIn("MobileWork", page)
            self.assertNotRegex(page, r'<(?:link|script|img)\b[^>]*(?:src|href)=["\']https?://')
            self.assertNotIn("__MOBILEWORK_DATA__", page)
            self.assertNotIn("__SCRIPT_HASH__", page)
            self.assertNotIn("__MOBILEWORK_STYLES__", page)
            self.assertIn('--mw-text-primary:', page)
            self.assertNotRegex(page, r'<link\b[^>]*rel=["\']stylesheet')
            script = re.search(r'<script id="app-script">([\s\S]*?)</script>', page).group(1)
            digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
            self.assertIn("'sha256-" + digest + "'", page)
        self.assertIn('"mean":null', pages[-1])

    def test_shared_styles_are_embedded_before_untrusted_payload(self):
        markers = '__MOBILEWORK_STYLES__ __SCRIPT_HASH__ __MOBILEWORK_DATA__ __MOBILEWORK_CHINA_MOBILE_LOGO__ __MOBILEWORK_PRODUCT_MARK__'
        page = generate_review_html([], markers)
        style = re.search(r'<style id="mobilework-report-style">([\s\S]*?)</style>', page).group(1)
        expected = (reporting.SKILL_ROOT / 'assets/mobilework-report.css').read_text(encoding="utf-8")
        self.assertEqual(style.strip(), expected.strip())
        payload = json.loads(re.search(r'<script type="application/json" id="report-data">([\s\S]*?)</script>', page).group(1))
        self.assertEqual(payload['skill_name'], markers)

    def test_official_brand_assets_are_exact_and_embedded_offline(self):
        expected = [
            ('assets/china-mobile-logo.png', '99afb2fb734998278de327f5f6e3a4039df5f2509294ea95c4a2c0e5e9881315'),
            ('assets/mobilework-product-icon.png', '746d22647741c9701256f32a0385169b801728cc43e19ddbf1f5b8906a7e6717'),
        ]
        for template in ('assets/eval_review.html', 'assets/benchmark.html', 'eval-viewer/viewer.html'):
            page = reporting.render_template(template, {})
            header = re.search(r'<header\b[\s\S]*?</header>', page).group(0)
            images = re.findall(r'<img\b[^>]*\ssrc="data:([^;]+);base64,([^"]+)"[^>]*>', header)
            self.assertEqual(len(images), 2)
            self.assertEqual({mime for mime, _ in images}, {'image/png'})
            for (mime, encoded), (relative, digest) in zip(images, expected):
                raw = base64.b64decode(encoded, validate=True)
                self.assertEqual(hashlib.sha256(raw).hexdigest(), digest)
                self.assertEqual(raw, (reporting.SKILL_ROOT / relative).read_bytes())
            self.assertIn('img-src data:;', page)
            self.assertIn("default-src 'none'", page)
            self.assertIn("form-action 'none'", page)
            self.assertRegex(header, r'class="brand-operator"[^>]*width="93" height="36" alt="中国移动"')
            self.assertRegex(header, r'class="brand-product-mark" aria-hidden="true"><img\b[^>]*alt=""')
            self.assertIn('<span class="brand">MobileWork</span>', header)
            self.assertIn('技能工作台', header)
            self.assertNotRegex(header, r'<a\b|\btabindex=')
            for marker, *_ in reporting.BRAND_ASSETS:
                self.assertNotIn(marker, page)

    def test_brand_resource_paths_are_fixed_and_payload_is_inert(self):
        override = {'brand_assets': {'path': '../outside.png'}, 'logo': '__MOBILEWORK_PRODUCT_MARK__'}
        with patch('scripts.reporting.read_bytes', wraps=reporting.read_bytes) as reader:
            page = reporting.render_template('assets/benchmark.html', override)
        self.assertEqual([(call.args[0], call.args[1], call.kwargs.get('max_bytes')) for call in reader.call_args_list],
                         [(reporting.SKILL_ROOT, relative, reporting.MAX_FILE) for _, relative, _, _ in reporting.BRAND_ASSETS])
        embedded = json.loads(re.search(r'<script type="application/json" id="report-data">([\s\S]*?)</script>', page).group(1))
        self.assertEqual(embedded['brand_assets'], override['brand_assets'])
        self.assertEqual(embedded['logo'], override['logo'])

    def test_brand_slots_must_be_unique_image_sources(self):
        source = (reporting.SKILL_ROOT / 'assets/eval_review.html').read_text(encoding="utf-8")
        original_read = reporting.read_text
        for marker, *_ in reporting.BRAND_ASSETS:
            variants = [source.replace(marker, ''), source.replace(marker, marker + marker),
                        source.replace('src="' + marker + '"', 'data-brand="' + marker + '"')]
            for variant in variants:
                def read(root, relative, **kwargs):
                    return variant if relative == 'assets/eval_review.html' else original_read(root, relative, **kwargs)
                with self.subTest(marker=marker, variant=variants.index(variant)), patch('scripts.reporting.read_text', side_effect=read):
                    with self.assertRaisesRegex(SafetyError, 'invalid-brand-slot'):
                        generate_html({})

    def test_missing_linked_changed_and_oversize_brand_assets_fail(self):
        original = reporting.SKILL_ROOT
        assets = self.root / 'assets'
        assets.mkdir()
        for relative in ('assets/eval_review.html', 'assets/mobilework-report.css', *(item[1] for item in reporting.BRAND_ASSETS)):
            (self.root / relative).write_bytes((original / relative).read_bytes())
        for _, relative, _, _ in reporting.BRAND_ASSETS:
            target = self.root / relative
            valid = (original / relative).read_bytes()
            with self.subTest(asset=relative), patch('scripts.reporting.SKILL_ROOT', self.root):
                target.unlink()
                with self.assertRaises(SafetyError):
                    generate_html({})
                target.symlink_to(original / relative)
                with self.assertRaises(SafetyError):
                    generate_html({})
                target.unlink()
                with target.open('wb') as stream:
                    stream.truncate(reporting.MAX_FILE + 1)
                with self.assertRaises(SafetyError):
                    generate_html({})
                target.write_bytes(valid + b'\n')
                with self.assertRaisesRegex(SafetyError, 'invalid-brand-asset'):
                    generate_html({})
                target.write_bytes(valid)

    def test_brand_asset_rejects_unexpected_image_format(self):
        original = reporting.SKILL_ROOT
        assets = self.root / 'assets'
        assets.mkdir()
        for relative in ('assets/eval_review.html', 'assets/mobilework-report.css', *(item[1] for item in reporting.BRAND_ASSETS)):
            (self.root / relative).write_bytes((original / relative).read_bytes())
        (assets / 'mobilework-product-icon.png').write_text('<svg xmlns="http://www.w3.org/2000/svg"><script>synthetic</script></svg>', encoding="utf-8")
        with patch('scripts.reporting.SKILL_ROOT', self.root), self.assertRaises(SafetyError):
            generate_html({})

    def test_style_slot_must_be_unique_and_in_a_style_element(self):
        source = (reporting.SKILL_ROOT / 'assets/eval_review.html').read_text(encoding="utf-8")
        variants = [source.replace('__MOBILEWORK_STYLES__', ''), source.replace('__MOBILEWORK_STYLES__', '__MOBILEWORK_STYLES__ __MOBILEWORK_STYLES__'), source.replace('<style id="mobilework-report-style">', '<div id="mobilework-report-style">')]
        for variant in variants:
            with self.subTest(variant=variants.index(variant)), patch('scripts.reporting.read_text', return_value=variant):
                with self.assertRaises(SafetyError):
                    generate_html({})

    def test_stylesheet_rejects_html_breakout_remote_assets_and_markers(self):
        original_read = reporting.read_text
        for style in ['', '</StYlE><script>alert(1)</script>', '@import "https://example.invalid/style.css";', 'body{background:url(https://example.invalid/x)}', '__MOBILEWORK_DATA__', *(item[0] for item in reporting.BRAND_ASSETS)]:
            def read(root, relative, **kwargs):
                return style if relative == 'assets/mobilework-report.css' else original_read(root, relative, **kwargs)
            with self.subTest(style=style), patch('scripts.reporting.read_text', side_effect=read):
                with self.assertRaises(SafetyError):
                    generate_html({})

    def test_missing_linked_and_oversize_styles_fail_before_render(self):
        assets = self.root / 'assets'
        assets.mkdir()
        (assets / 'eval_review.html').write_text((reporting.SKILL_ROOT / 'assets/eval_review.html').read_text(encoding="utf-8"), encoding="utf-8")
        style = assets / 'mobilework-report.css'
        with patch('scripts.reporting.SKILL_ROOT', self.root):
            with self.assertRaises(SafetyError):
                generate_html({})
            style.symlink_to(Path(__file__).resolve())
            with self.assertRaises(SafetyError):
                generate_html({})
            style.unlink()
            with style.open('wb') as stream:
                stream.truncate(reporting.MAX_FILE + 1)
            with self.assertRaises(SafetyError):
                generate_html({})

    def test_run_discovery_and_previous_feedback(self):
        run = self.root / "eval-1" / "with_skill" / "run-1"
        (run / "outputs").mkdir(parents=True)
        (run / "eval_metadata.json").write_text(json.dumps({"eval_id": 1, "prompt": "整理记录", "status": "pass"}), encoding="utf-8")
        (run / "outputs" / "result.html").write_text("<h1>Only source</h1>", encoding="utf-8")
        (run / "grading.json").write_text('{"summary":{"passed":1,"total":1}}', encoding="utf-8")
        runs = find_runs(self.root)
        self.assertEqual(len(runs), 1)
        self.assertEqual(runs[0]["outputs"][0]["type"], "text")
        (self.root / "feedback.json").write_text(json.dumps({"reviews": [{"run_id": runs[0]["id"], "feedback": "清楚"}]}), encoding="utf-8")
        previous = load_previous_iteration(self.root)
        self.assertEqual(previous[runs[0]["id"]]["feedback"], "清楚")

    def test_run_discovery_includes_blocked_and_expected_missing_runs(self):
        evaluation = self.root / "eval-1"
        run = evaluation / "with_skill" / "run-1"
        run.mkdir(parents=True)
        (evaluation / "eval_metadata.json").write_text(json.dumps({"eval_id": 1, "prompt": "继承此输入", "status": "pass", "configurations": ["with_skill", "without_skill"]}), encoding="utf-8")
        (run / "execution.json").write_text('{"status":"blocked"}', encoding="utf-8")
        runs = find_runs(self.root)
        self.assertEqual(len(runs), 2)
        self.assertEqual(runs[0]["status"], "blocked")
        self.assertEqual(runs[0]["prompt"], "继承此输入")
        self.assertEqual(runs[1]["id"], "eval-1/without_skill")
        self.assertEqual(runs[1]["status"], "not run")

    def test_frozen_plan_also_materializes_missing_review_runs(self):
        plan = [{"run_id": f"eval-1/{config}/run-1", "eval_id": "eval-1", "eval_name": "计划用例", "configuration": config, "run_number": 1} for config in ("with_skill", "without_skill")]
        (self.root / "benchmark-plan.json").write_text(json.dumps({"schema_version": 1, "runs": plan}), encoding="utf-8")
        runs = find_runs(self.root)
        self.assertEqual({run["id"] for run in runs}, {entry["run_id"] for entry in plan})
        self.assertTrue(all(run["status"] == "not run" and run["usage"] is None for run in runs))
        unplanned = self.root / "eval-1/with_skill/run-2"
        unplanned.mkdir(parents=True)
        (unplanned / "execution.json").write_text('{"status":"pass"}', encoding="utf-8")
        with self.assertRaisesRegex(SafetyError, "unplanned-run"):
            find_runs(self.root)

    @unittest.skipUnless(shutil.which("node"), "Node 未安装；浏览器行为单列验证")
    def test_benchmark_renders_independent_completion_tokens_and_inert_evidence(self):
        marker = '</script><img src=x onerror="alert(1)">'
        benchmark = {"schema_version": 2, "metadata": {"complete": True, "skill_name": "计量样例", "completion": {key: {"completed": 2, "expected": 2} for key in ("execution", "grading", "tokens")}, "incomplete_reasons": []}, "runs": [], "run_summary": {}}
        for config, total in (("with_skill", 15), ("without_skill", 10)):
            benchmark["runs"].append({"run_id": f"eval-1/{config}/run-1", "eval_name": "可定位用量", "configuration": config, "status": "pass", "tokens_status": "recorded", "result": {"pass_rate": 1, "tokens": total, "time_seconds": 1}, "usage": {"source_kind": "codex_rollout", "scope": "execution_tree", "measurement_scope": "host_turn", "totals": {"input_tokens": total - 5, "output_tokens": 5, "cached_input_tokens": 2, "cache_write_input_tokens": 0, "reasoning_output_tokens": 1, "total_tokens": total}, "tasks": [{"model": marker}]}, "execution": {"completion": {"status": "completed", "started_at": "2026-10-05T00:00:00Z", "completed_at": "2026-10-05T00:00:01Z", "evidence": {"source_file": marker}}}})
            benchmark["run_summary"][config] = {"coverage": 1, "tokens": {"mean": total, "sum": total, "count": 1, "missing": 0, "legacy_unverified": 0}}
        page, observed = benchmark_dom(benchmark)
        self.assertEqual(observed["complete"], "评测记录齐备。")
        for label in ("运行完成", "评分有效", "Token 已采集"):
            self.assertIn(label + " 2/2", observed["counts"])
        self.assertIn("累计 Token 15", observed["summary"])
        self.assertIn("其中缓存读取：2", observed["rows"])
        self.assertIn("其中推理输出：1", observed["rows"])
        self.assertIn("宿主终态：completed", observed["rows"])
        self.assertEqual((observed["rowCount"], observed["filteredRows"]), (2, 1))
        self.assertNotIn("without_skill", observed["filteredText"])
        self.assertNotIn(marker, page)
        self.assertNotIn("innerHTML", page)
        self.assertIn('class="scroll" tabindex="0"', page)

    @unittest.skipUnless(shutil.which("node"), "Node 未安装；浏览器行为单列验证")
    def test_legacy_complete_never_claims_verified_token_or_execution_coverage(self):
        _, benchmark, _ = fixture_data()
        benchmark["metadata"] = {"complete": True}
        _, observed = benchmark_dom(benchmark)
        self.assertIn("旧版评分标记", observed["complete"])
        self.assertNotIn("齐备", observed["complete"])
        self.assertIn("未核验", observed["counts"])
        self.assertIn("旧版指标未核验", observed["summary"])
        self.assertIn("未采集宿主完成事件", observed["rows"])

    def test_successful_execution_does_not_override_grading_or_missing_evidence(self):
        for name, execution, grade, expected in [
            ("failed-check", "pass", {"status": "pass", "expectations": [{"passed": False}]}, "fail"),
            ("failed-grading", "pass", {"status": "fail", "expectations": [{"passed": True}]}, "fail"),
            ("blocked", "blocked", {"status": "pass", "expectations": [{"passed": True}]}, "blocked"),
            ("missing-grading", "pass", None, "not run"),
        ]:
            run = self.root / name
            run.mkdir()
            (run / "execution.json").write_text(json.dumps({"status": execution}), encoding="utf-8")
            if grade:
                (run / "grading.json").write_text(json.dumps(grade), encoding="utf-8")
            found = next(item for item in find_runs(self.root) if item["id"] == name)
            self.assertEqual(found["status"], expected)

    def test_symlink_and_private_config_are_rejected(self):
        outputs = self.root / "run" / "outputs"
        outputs.mkdir(parents=True)
        (outputs / "leak.txt").symlink_to(self.root / "missing")
        with self.assertRaises(SafetyError):
            find_runs(self.root)
        (outputs / "leak.txt").unlink()
        (outputs / ".env").write_text("SAMPLE=value", encoding="utf-8")
        with self.assertRaises(SafetyError):
            find_runs(self.root)

    def test_secrets_rejected_before_report_embedding(self):
        # A synthetic provider-shaped token verifies refusal without using credentials.
        value = "sk-" + "Z" * 30
        with self.assertRaises(SafetyError):
            safe_json({"message": value})
        with self.assertRaises(SafetyError):
            safe_json({"message": "notes\n" + "api_" + "key=" + "Z" * 25})
        (self.root / "output.txt").write_text(value, encoding="utf-8")
        with self.assertRaises(SafetyError):
            embed_file(self.root, "output.txt")

    def test_images_and_svg_validation(self):
        (self.root / "good.png").write_bytes(tiny_png())
        self.assertEqual(embed_file(self.root, "good.png")["mime"], "image/png")
        (self.root / "bad.png").write_text("not an image", encoding="utf-8")
        with self.assertRaises(SafetyError):
            embed_file(self.root, "bad.png")
        (self.root / "bad.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', encoding="utf-8")
        with self.assertRaises(SafetyError):
            embed_file(self.root, "bad.svg")
        uri = "data:image/svg+xml;base64," + base64.b64encode((self.root / "bad.svg").read_bytes()).decode()
        with self.assertRaises(SafetyError):
            generate_review_html([{"id": "one", "outputs": [{"type": "image", "data_uri": uri}]}], "样例")

    @unittest.skipUnless(shutil.which("node"), "Node 未安装；浏览器行为单列验证")
    def test_client_export_scans_share_python_rules(self):
        cases = ["普通中文反馈", "sk-" + "Z" * 30, "https://" + "user:pass" + "@example.invalid/path", "notes\n" + "api_" + "key=" + "Z" * 25, "-----BEGIN " + "PRIVATE KEY-----", "api_key=YOUR_EXAMPLE_KEY"]
        for page, kind in [(generate_review_html([{"id": "one", "outputs": []}], "样例"), "feedback"), (generate_eval_review_html([{"query": "输入", "should_trigger": True}]), "query")]:
            payload = json.loads(re.search(r'<script type="application/json" id="report-data">([\s\S]*?)</script>', page).group(1))
            function = re.search(r'function exportAllowed\([\s\S]*?\n\}', page).group(0)
            values = [{"reviews": [{"feedback": case}]} for case in cases] if kind == "feedback" else [[{"query": case}] for case in cases]
            program = "const payload=" + json.dumps(payload) + ";\n" + function + "\nconsole.log(JSON.stringify(" + json.dumps(values) + ".map(exportAllowed)));"
            result = subprocess.run([shutil.which("node"), "-"], input=program, text=True, capture_output=True, check=True, encoding="utf-8")
            self.assertEqual(json.loads(result.stdout), [True, False, False, False, False, True])

    @unittest.skipUnless(shutil.which("node"), "Node 未安装；浏览器行为单列验证")
    def test_template_javascript_syntax(self):
        runs, benchmark, history = fixture_data()
        for page in [generate_review_html(runs, "样例", benchmark=benchmark), generate_html(history), generate_benchmark_html(benchmark)]:
            script = re.search(r'<script id="app-script">([\s\S]*?)</script>', page).group(1)
            result = subprocess.run([shutil.which("node"), "--check", "-"], input=script, text=True, capture_output=True, encoding="utf-8")
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_xlsx_cells_do_not_evaluate_formulas(self):
        sheets = xlsx_cells(workbook(formula=True))
        self.assertEqual(sheets[0]["name"], "样例工作表")
        self.assertEqual(sheets[0]["rows"][0][0]["text"], "单元格文本")
        self.assertEqual(sheets[0]["rows"][0][1]["text"], "[公式未执行]")

    def test_xlsx_rejects_active_content_and_bombs(self):
        for raw in [workbook(external=True), workbook(macro=True)]:
            with self.assertRaises(SafetyError):
                xlsx_cells(raw)
        with patch("scripts.reporting.MAX_TOTAL", 100):
            with self.assertRaises(SafetyError):
                xlsx_cells(workbook())
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w") as archive:
            archive.writestr("../escape.xml", "<x/>")
        with self.assertRaises(SafetyError):
            xlsx_cells(output.getvalue())

    def test_report_limit_is_explicit(self):
        with patch("scripts.reporting.MAX_TOTAL", 100):
            with self.assertRaises(SafetyError):
                generate_html({"history": []})

    def test_feedback_server_auth_schema_limits_and_completion(self):
        server = make_review_server(self.root, [{"id": "one", "outputs": []}], "样例")
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        def request(method, path, body=None, headers=None):
            connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
            try:
                connection.request(method, path, body=body, headers=headers or {})
                response = connection.getresponse()
                return response.status, response.read()
            finally:
                connection.close()
        try:
            status, body = request("GET", "/")
            self.assertEqual(status, 200)
            match = re.search(r'<script type="application/json" id="report-data">([\s\S]*?)</script>', body.decode())
            token = json.loads(match.group(1))["session"]["token"]
            value = json.dumps({"status": "complete", "reviews": [{"run_id": "one", "feedback": "结果清楚"}]})
            headers = {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{server.server_port}", "X-MobileWork-Token": token}
            # Header guards must respond without waiting for a declared body.
            # Sending a body after refusal can reset TCP and
            # discard the final response (RFC 9112, section 9.6); delivery of a
            # readable 403/413 for that transport pattern is not promised.
            declared = {**headers, "Content-Length": str(len(value.encode("utf-8")))}
            self.assertEqual(request("POST", "/feedback", headers={"Content-Length": declared["Content-Length"]})[0], 403)
            self.assertEqual(request("POST", "/feedback", headers={**declared, "Origin": "https://example.invalid"})[0], 403)
            self.assertEqual(request("POST", "/feedback", headers={**declared, "X-MobileWork-Token": "wrong"})[0], 403)
            self.assertEqual(request("POST", "/feedback", headers={**declared, "X-MobileWork-Token": "é"})[0], 403)
            oversized = {**headers, "Content-Length": str(MAX_FEEDBACK + 1)}
            self.assertEqual(request("POST", "/feedback", headers=oversized)[0], 413)
            self.assertFalse((self.root / "feedback.json").exists())
            self.assertEqual(request("POST", "/feedback", '{"status":"complete","reviews":[]}', headers)[0], 400)
            self.assertEqual(request("POST", "/feedback", '{"status":[],"reviews":[]}', headers)[0], 400)
            self.assertEqual(request("POST", "/feedback", '{"status":"complete","reviews":[{"run_id":[],"feedback":""}]}', headers)[0], 400)
            self.assertEqual(request("POST", "/feedback", '[' * 1100 + '0' + ']' * 1100, headers)[0], 400)
            secret_feedback = json.dumps({"status": "complete", "reviews": [{"run_id": "one", "feedback": "notes\n" + "api_" + "key=" + "Z" * 25}]})
            self.assertEqual(request("POST", "/feedback", secret_feedback, headers)[0], 400)
            self.assertEqual(request("POST", "/feedback", value, headers)[0], 200)
            self.assertEqual(json.loads((self.root / "feedback.json").read_text(encoding="utf-8"))["status"], "complete")
            self.assertEqual(request("GET", "/feedback.json")[0], 404)
            duplicate = None
            try:
                with self.assertRaises(OSError):
                    duplicate = make_review_server(self.root, [], "样例", port=server.server_port)
            finally:
                if duplicate is not None:
                    duplicate.server_close()
            self.assertEqual(request("GET", "/")[0], 200)
        finally:
            server.shutdown()
            server.server_close()
            worker.join(5)


if __name__ == "__main__":
    unittest.main()

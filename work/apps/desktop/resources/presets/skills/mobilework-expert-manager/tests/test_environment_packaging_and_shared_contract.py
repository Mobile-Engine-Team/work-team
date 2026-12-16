from __future__ import annotations

import builtins
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch


SKILL = Path(__file__).resolve().parents[1]
SCRIPTS = SKILL / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import check_environment
import cli_contract
import create_expert
import execution_context
import manifest_contract
import package_expert
import renderers
import scan_portable_artifacts
import validate_expert
from spec_templates import load_spec_text


class EnvironmentPackagingAndSharedContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def make_package(self) -> Path:
        manifest_path = self.root / "expert.json"
        manifest_path.write_text(
            load_spec_text("legacy-expert-json"), encoding="utf-8"
        )
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
        normalized = create_expert.normalize_manifest(data, manifest_dir=manifest_path.parent)
        create_expert.prepare_avatar_assets(normalized, manifest_path.parent)
        output = self.root / "generated"
        output.mkdir()
        return create_expert.write_project(normalized, output, force=False)

    def read_routed_reference(self, name: str) -> str:
        skill_text = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        relative_path = f"references/{name}"
        self.assertIn(f"]({relative_path})", skill_text)
        reference = SKILL / relative_path
        self.assertTrue(reference.is_file(), relative_path)
        return reference.read_text(encoding="utf-8")

    def test_environment_features_expand_deterministically(self) -> None:
        self.assertEqual(check_environment.selected_features([]), ["core"])
        self.assertEqual(
            check_environment.selected_features(["package", "core"]),
            ["core", "package"],
        )
        self.assertEqual(
            check_environment.selected_features(["all"]),
            [
                "core",
                "excel",
                "package",
                "bundle-docx",
                "git",
                "config-load",
                "coverage",
            ],
        )

    def test_coverage_and_config_load_features_report_without_execution(self) -> None:
        sidecar = self.root / "opencode"
        sidecar.write_text("fixture", encoding="utf-8")
        sidecar.chmod(0o700)
        host = self.root / "host.json"
        host.write_text(
            json.dumps(
                {
                    "schemaVersion": 1,
                    "engineVersion": "9.8.7",
                    "capabilities": {"references": True},
                }
            ),
            encoding="utf-8",
        )
        with patch.object(check_environment.importlib.util, "find_spec", return_value=None):
            result = check_environment.check_environment(
                ["config-load", "coverage"],
                env={},
                workspace_root=self.root,
                sidecar=sidecar,
                host_contract=host,
            )
        by_name = {item["name"]: item for item in result["checks"]}
        self.assertTrue(by_name["trusted-opencode-sidecar"]["available"])
        self.assertEqual(by_name["target-opencode-contract"]["version"], "9.8.7")
        self.assertTrue(by_name["target-opencode-contract"]["capabilityVerified"])
        self.assertFalse(by_name["coverage"]["available"])
        self.assertEqual(result["missing"], ["coverage"])
        self.assertFalse(result["ok"])

        missing = check_environment.check_environment(
            ["config-load"], env={}, workspace_root=self.root
        )
        self.assertEqual(missing["missing"], ["trusted-opencode-sidecar"])

    def test_core_environment_requires_pyyaml_for_official_frontmatter(self) -> None:
        original = importlib.util.find_spec

        def fake_find_spec(name: str):
            if name == "yaml":
                return None
            return original(name)

        with patch.object(check_environment.importlib.util, "find_spec", side_effect=fake_find_spec):
            result = check_environment.check_environment(["core"])
        self.assertFalse(result["ok"])
        self.assertEqual(result["missing"], ["yaml"])
        self.assertEqual(result["hostMode"], "workspace")

    def test_environment_reports_packaged_and_dev_mobilework_managed_output(self) -> None:
        workspace = self.root / "workspace"
        workspace.mkdir()
        system_home = self.root / "system-home"
        managed_roots = (
            system_home / "cmcc" / ".mobilework" / "experts" / "personal",
            system_home
            / ".mobilework"
            / "electron-dev"
            / "openwork-dev-data"
            / "home"
            / ".mobilework"
            / "experts"
            / "personal",
        )
        for managed in managed_roots:
            with self.subTest(managed=managed):
                result = check_environment.check_environment(
                    ["core"],
                    env={
                        execution_context.HOST_ENV: "mobilework",
                        execution_context.MY_EXPERTS_ENV: str(managed),
                    },
                    workspace_root=workspace,
                )

                self.assertTrue(result["ok"])
                self.assertEqual(result["hostMode"], "mobilework")
                self.assertEqual(Path(result["outputRoot"]), managed.resolve())
                self.assertEqual(result["pathSource"], "mobilework-main-process")
                self.assertEqual(result["targetMode"], "my-experts")
                self.assertEqual(result["executionContext"]["version"], 2)

    def test_environment_reports_each_explicit_creation_target(self) -> None:
        workspace = self.root / "workspace"
        workspace.mkdir()
        custom = self.root / "custom"
        custom.mkdir()
        home = self.root / "home"
        home.mkdir()
        cases = (
            ("workspace", None, workspace, "user-selected-workspace"),
            ("custom", custom, custom, "user-selected-custom"),
            (
                "my-experts",
                None,
                home / "cmcc" / ".mobilework" / "experts" / "personal",
                "user-home",
            ),
        )
        for target_mode, output_dir, expected_root, path_source in cases:
            with self.subTest(target_mode=target_mode):
                result = check_environment.check_environment(
                    ["core"],
                    env={"HOME": str(home), "USERPROFILE": str(home)},
                    workspace_root=workspace,
                    creation_target=target_mode,
                    output_dir=output_dir,
                    mobilework_channel="prod" if target_mode == "my-experts" else None,
                )
                self.assertTrue(result["ok"])
                self.assertEqual(result["targetMode"], target_mode)
                self.assertEqual(Path(result["outputRoot"]), expected_root.resolve())
                self.assertEqual(result["pathSource"], path_source)

    def test_dependency_only_preflight_does_not_require_target_channel(self) -> None:
        result = check_environment.check_environment(["core"], env={}, workspace_root=self.root)
        self.assertTrue(result["ok"])
        self.assertIsNone(result["outputRoot"])
        self.assertEqual(result["pathSource"], "not-requested")
        self.assertEqual(result["errors"], [])
        self.assertIn("yaml", {item["name"] for item in result["checks"]})

    def test_explicit_personal_preflight_requires_channel(self) -> None:
        result = check_environment.check_environment(
            ["core"], env={}, workspace_root=self.root, creation_target="my-experts"
        )
        self.assertFalse(result["ok"])
        self.assertEqual(result["checks"], [])
        self.assertEqual(result["errors"][0]["code"], "MOBILEWORK_CHANNEL_REQUIRED")

    def test_environment_channel_reports_exact_resolved_personal_root(self) -> None:
        home = self.root / "home"
        result = check_environment.check_environment(
            ["core"], env={"HOME": str(home), "USERPROFILE": str(home)}, workspace_root=self.root,
            mobilework_channel="uat",
        )
        self.assertTrue(result["ok"])
        self.assertEqual(Path(result["outputRoot"]), home / "cmcc" / ".mobilework_uat" / "experts" / "personal")
        self.assertEqual(result["mobileworkChannel"], "uat")
        self.assertEqual(result["channelSource"], "explicit-channel")

    def test_environment_rejects_invalid_custom_target_before_preflight(self) -> None:
        missing = self.root / "missing"
        with patch.object(
            check_environment,
            "module_status",
            side_effect=AssertionError("preflight must not run"),
        ):
            result = check_environment.check_environment(
                ["core"],
                env={},
                workspace_root=self.root,
                creation_target="custom",
                output_dir=missing,
            )

        self.assertFalse(result["ok"])
        self.assertEqual(result["checks"], [])
        self.assertEqual(result["errors"][0]["code"], "CREATION_TARGET_PATH_INVALID")

    def test_environment_cli_accepts_creation_target_alias_and_custom_pair(self) -> None:
        parsed = check_environment.parse_args(["--creation-target", "workspace"])
        self.assertEqual(parsed.creation_target, "workspace")

        parsed_alias = check_environment.parse_args(["--my-experts"])
        self.assertEqual(parsed_alias.creation_target, "my-experts")

        parsed_channel = check_environment.parse_args(["--mobilework-channel", "dev"])
        self.assertEqual(parsed_channel.mobilework_channel, "dev")

        custom = self.root / "custom"
        custom.mkdir()
        parsed_custom = check_environment.parse_args(
            ["--creation-target", "custom", "--output-dir", str(custom)]
        )
        self.assertEqual(parsed_custom.creation_target, "custom")
        self.assertEqual(parsed_custom.output_dir, custom)

        with self.assertRaises(cli_contract.CliArgumentError) as caught:
            check_environment.parse_args(
                ["--my-experts", "--creation-target", "workspace"]
            )
        self.assertEqual(caught.exception.code, "CREATION_TARGET_ANSWER_AMBIGUOUS")

    def test_environment_fails_closed_for_partial_host_contract(self) -> None:
        workspace = self.root / "workspace"
        workspace.mkdir()
        result = check_environment.check_environment(
            ["core"],
            env={execution_context.HOST_ENV: "mobilework"},
            workspace_root=workspace,
        )
        self.assertFalse(result["ok"])
        self.assertEqual(result["errors"][0]["code"], "HOST_CONTRACT_INCOMPLETE")

    def test_environment_accepts_personal_root_as_or_inside_workspace(self) -> None:
        personal = self.root / "experts" / "personal"
        personal.mkdir(parents=True)
        for workspace in (personal, self.root):
            with self.subTest(workspace=workspace):
                result = check_environment.check_environment(
                    ["core"],
                    env={
                        execution_context.HOST_ENV: "mobilework",
                        execution_context.MY_EXPERTS_ENV: str(personal),
                    },
                    workspace_root=workspace,
                )
                self.assertTrue(result["ok"], result["errors"])
                self.assertEqual(result["errors"], [])
                self.assertEqual(Path(result["workspaceRoot"]), workspace.resolve())
                self.assertEqual(Path(result["outputRoot"]), personal.resolve())
                self.assertEqual(result["pathSource"], "mobilework-main-process")

    def test_generator_fails_closed_without_pyyaml(self) -> None:
        blocked_modules = self.root / "blocked-modules"
        blocked_modules.mkdir()
        (blocked_modules / "yaml.py").write_text(
            'raise ImportError("simulated missing PyYAML")\n',
            encoding="utf-8",
        )
        manifest = self.root / "expert.json"
        manifest.write_text(
            load_spec_text("legacy-expert-json"), encoding="utf-8"
        )
        output = self.root / "generated"
        output.mkdir()
        env = os.environ.copy()
        env["PYTHONPATH"] = os.pathsep.join(
            part for part in (str(blocked_modules), env.get("PYTHONPATH", "")) if part
        )

        created = subprocess.run(
            [
                sys.executable,
                str(SCRIPTS / "create_expert.py"),
                "--manifest",
                str(manifest),
                "--creation-target",
                "workspace",
                "--output-dir",
                str(output),
            ],
            env=env,
            cwd=output,
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertNotEqual(created.returncode, 0)
        self.assertIn("PyYAML is required", created.stderr)
        self.assertFalse((output / "contract-review-expert").exists())

    def test_text_scan_does_not_import_openpyxl(self) -> None:
        artifact = self.root / "summary.md"
        artifact.write_text("portable summary\n", encoding="utf-8")
        original_import = builtins.__import__

        def guarded_import(name, *args, **kwargs):
            if name == "openpyxl":
                raise AssertionError("text scan must not import openpyxl")
            return original_import(name, *args, **kwargs)

        with patch("builtins.__import__", side_effect=guarded_import):
            self.assertEqual(scan_portable_artifacts.scan_root(artifact), [])

    def test_excel_scan_reports_optional_dependency_only_when_needed(self) -> None:
        workbook = self.root / "report.xlsx"
        with zipfile.ZipFile(workbook, "w") as archive:
            archive.writestr("[Content_Types].xml", "<Types/>")
            archive.writestr("xl/workbook.xml", "<workbook/>")
        original_import = builtins.__import__

        def guarded_import(name, *args, **kwargs):
            if name == "openpyxl":
                raise ImportError("simulated missing openpyxl")
            return original_import(name, *args, **kwargs)

        with patch("builtins.__import__", side_effect=guarded_import):
            with self.assertRaisesRegex(SystemExit, "openpyxl is required"):
                scan_portable_artifacts.scan_root(workbook)

    def test_packager_requires_force_and_keeps_verified_old_zip_on_failure(self) -> None:
        package = self.make_package()
        dist = self.root / "dist"
        zip_path = package_expert.make_zip(package, dist, run_external_test=False)
        original_bytes = zip_path.read_bytes()

        with self.assertRaisesRegex(SystemExit, "--force"):
            package_expert.make_zip(package, dist, run_external_test=False)

        with patch.object(
            package_expert,
            "verify_extracted_package",
            side_effect=SystemExit("simulated extracted validation failure"),
        ):
            with self.assertRaisesRegex(SystemExit, "simulated extracted"):
                package_expert.make_zip(package, dist, force=True, run_external_test=False)
        self.assertEqual(zip_path.read_bytes(), original_bytes)
        self.assertEqual(sorted(path.name for path in dist.glob("*.zip")), [zip_path.name])

    def test_skip_unzip_still_runs_python_and_extracted_verification(self) -> None:
        package = self.make_package()
        dist = self.root / "dist"
        with patch.object(package_expert, "test_zip_external") as external, patch.object(
            package_expert,
            "verify_extracted_package",
            wraps=package_expert.verify_extracted_package,
        ) as extracted:
            package_expert.make_zip(package, dist, run_external_test=False)
        external.assert_not_called()
        extracted.assert_called_once()

    def test_shared_contract_and_renderer_compatibility_wrappers(self) -> None:
        data = json.loads(load_spec_text("legacy-expert-json"))
        self.assertEqual(manifest_contract.collect_manifest_issues(data), [])
        invalid = dict(data)
        invalid["primary_agent"] = data["agent"]
        self.assertTrue(manifest_contract.collect_manifest_issues(invalid))
        rendered = renderers.render_frontmatter({"name": "demo"}, "# Body\n")
        raw_frontmatter = rendered.split("---", 2)[1]
        rendered_frontmatter = (
            renderers.yaml.safe_load(raw_frontmatter)
            if renderers.yaml is not None
            else json.loads(raw_frontmatter)
        )
        self.assertEqual(rendered_frontmatter, {"name": "demo"})
        self.assertTrue(rendered.endswith("# Body\n"))

    def test_skill_contract_is_compact_portable_and_autonomous(self) -> None:
        skill_text = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        self.assertLessEqual(len(skill_text.splitlines()), 240)
        frontmatter = skill_text.split("---", 2)[1]
        frontmatter_keys = {
            line.split(":", 1)[0].strip()
            for line in frontmatter.splitlines()
            if line and not line.startswith(" ") and ":" in line
        }
        self.assertEqual(
            frontmatter_keys,
            {"name", "description"},
        )
        agents_dir = SKILL / "agents"
        if agents_dir.exists():
            self.assertTrue((agents_dir / "openai.yaml").is_file())
        self.assertIn("Python 3.10+ 和 PyYAML", skill_text)
        self.assertIn("<skill-root>/scripts/create_expert.py", skill_text)
        self.assertNotIn("~/.agents/skills/mobilework-expert-manager/scripts", skill_text)
        discovery = self.read_routed_reference("requirements-discovery.md")
        self.assertIn("先设计确认", skill_text)
        self.assertIn("只读诊断、校验、安装和打包走直接维护通道", skill_text)
        self.assertIn("只有明确认可当前完整设计才进入执行", discovery)
        self.assertIn("用户拒绝确认则停止生成", discovery)

    def test_requirements_discovery_contract_has_design_gate_and_direct_lane(self) -> None:
        discovery = self.read_routed_reference("requirements-discovery.md")
        for required in (
            "单专家",
            "专家团",
            "用户事实",
            "候选设计",
            "未确认项",
            "每轮最多处理 3 个互不依赖、首次提问的决定",
            "取消固定总轮数",
            "B + R + E",
            "只有明确认可当前完整设计才进入执行",
            "不强制每轮重发整卡",
            "待决收敛后展示完整卡并请求一次当前确认",
            "确认本身不再次失效",
            "同一未变设计不重复索取已取得的确认",
            "先前只有 design-only 确认时仍不能生成",
            "结构性修改",
            "直接执行",
            "`--force`",
        ):
            self.assertIn(required, discovery)

    def test_workflow_command_authoring_contract_is_explicit_and_optional(self) -> None:
        discovery = self.read_routed_reference("requirements-discovery.md")
        runtime = self.read_routed_reference("runtime-extensions-spec.md")
        authoring = self.read_routed_reference("opencode-authoring-best-practices.md")

        # 模板细则由入口和需求文档路由到编写参考，不要求需求页重复实现字段。
        for reference in (
            "opencode-authoring-best-practices.md",
            "runtime-extensions-spec.md",
        ):
            self.assertIn(f"]({reference})", discovery)
        for text in (runtime, authoring):
            self.assertIn("可由用户直接触发", text)
            self.assertIn("$ARGUMENTS", text)
        self.assertIn("可重复用户流程默认推荐一个独立", discovery)
        self.assertIn("内部 handoff、单 Phase、一次性流程不创建", discovery)
        self.assertIn("用户拒绝时记录原因", discovery)
        self.assertIn("不要让 validator 或生成器自动补建", discovery)
        self.assertIn("属于宿主消息层", runtime)
        self.assertIn("不新增附件", runtime)
        self.assertIn("不生成根级 `command`", runtime)
        self.assertIn("专家团指向团长", authoring)
        self.assertIn("固定 `subtask: true`", authoring)

    def test_workflow_autonomy_reference_is_direct_and_complete(self) -> None:
        autonomy = (SKILL / "references" / "workflow-autonomy-spec.md").read_text(
            encoding="utf-8"
        )
        for required in (
            "低：全程照脚本执行，不能自行换方法",
            "较低：按固定步骤执行，只能处理预设分支",
            "中：可在明确边界内选择方法",
            "较高：可根据目标灵活安排，但关键决定需确认",
            "高：可自主规划、调整和返工，仍受安全与验收标准约束",
            "Agent override > phase.autonomy > workflow.autonomy",
            "口算、目测或纯文字替代执行",
            "每个用户可直接触发、会重复使用的稳定 workflow",
            "break-glass",
            "记录偏离原因",
        ):
            self.assertIn(required, autonomy)

    def test_todo_and_builtin_command_contracts_are_documented(self) -> None:
        permission = (SKILL / "references" / "permission-policy-spec.md").read_text(
            encoding="utf-8"
        )
        agent = (SKILL / "references" / "agent-md-spec.md").read_text(
            encoding="utf-8"
        )
        runtime = (SKILL / "references" / "runtime-extensions-spec.md").read_text(
            encoding="utf-8"
        )
        for required in (
            "Todo 由系统托管",
            "`todowrite: allow`",
            "`permission.todowrite`",
            "`permission.todoread`",
            "`tools.todowrite`",
            "`tools.todoread`",
        ):
            self.assertIn(required, permission)
        for required in (
            "## Todo 与 Phase 进度",
            "`pending`、`in_progress`、`completed`、`cancelled`",
            "全部 acceptance",
            "阻塞不得标记为 `completed`",
            "自己的子任务会话中维护 Todo",
            "不得反向修改 Workflow",
        ):
            self.assertIn(required, agent)
        for required in (
            "`/init`",
            "`/review`",
            "OpenCode 内置命令",
            "不提供 override",
            "`todowrite.ts`",
            "`todoread.ts`",
        ):
            self.assertIn(required, runtime)

    def test_skill_and_preset_metadata_cover_expert_contract_design_requests(self) -> None:
        skill_text = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        for marker in (
            "设计",
            "创建",
            "修改",
            "检查",
            "安装",
            "打包",
            "发布",
            "角色分工",
            "工作步骤",
            "技能边界",
            "技能",
            "工具",
            "外部连接",
            "安全检查",
        ):
            self.assertIn(marker, skill_text.split("---", 2)[1])
        preset_manifest_path = SKILL.parents[1] / "manifest.json"
        if preset_manifest_path.is_file():
            preset_manifest = preset_manifest_path.read_text(encoding="utf-8")
            self.assertIn("可选 Workflow", preset_manifest)
            self.assertIn("多角色多实例并行", preset_manifest)
            self.assertIn(
                "设计、分析、创建、修改、诊断和校验 MobileWork 专家或专家团包",
                preset_manifest,
            )
        plugin_manifest_path = SKILL.parents[1] / ".claude-plugin" / "plugin.json"
        if plugin_manifest_path.is_file():
            self.assertIn(
                "role-scoped references",
                plugin_manifest_path.read_text(encoding="utf-8"),
            )

    def test_runtime_resource_recommendations_and_no_agents_contract_are_explicit(self) -> None:
        discovery = self.read_routed_reference("requirements-discovery.md")
        runtime = self.read_routed_reference("runtime-extensions-spec.md")
        authoring = self.read_routed_reference("opencode-authoring-best-practices.md")

        # 物理路径属于运行与编写参考；需求页守住业务用途到资源的映射及执行边界。
        for text in (runtime, authoring):
            self.assertIn("领域资料", text)
            self.assertIn("`.opencode/references", text)
            self.assertIn("`.opencode/plugins/`", text)
            self.assertIn("`.opencode/tools/`", text)
            self.assertIn("`.opencode/instructions/", text)
            self.assertIn("AGENTS.md", text)
        for row in (
            "执行时查阅资料、规则、案例、知识 | Reference",
            "可复用方法、清单、SOP 或随包 Python/Shell 脚本 | Skill",
            "始终遵守的规则 | 按范围选择 workspace Instruction 或角色规则",
            "事件监听、工具前后拦截或运行时修改 | Plugin",
            "主动读取或修改外部软件、服务、数据库 | MCP",
        ):
            self.assertIn(row, discovery)
        self.assertIn("二进制 PDF/DOCX/图片不能", discovery)
        self.assertIn("冒充 Reference 文本", discovery)
        for marker in (
            "我理解的需求",
            "建议方案及原因",
            "只需你确认的事项",
            "资料库、能力包、共享规则",
            "preConfirmationReadPolicy",
            "trusted-manager-document-read",
            "其余确认前进程与执行仍禁止，文件写入、联网、Plugin、MCP 调用保持为 0",
            "不能再笼统宣称零进程",
            "不运行包脚本、preflight 或其他业务命令",
            "每个交互 question 对象只问一个决定",
            "整轮只用一个",
            "精炼的业务组合问题",
            "不用编号、分号或并列问句",
            "选择工具或正文后不在另一渠道重复",
            "参考资料角色分配只作路由审计，不是底层访问控制",
            "不要仅为查阅触发条件额外创建角色规则",
            "默认先核对真实、可用、经核验的业务入口",
            "入口不存在时标明集成尚待交付",
            "写权限未知时保持只读最小权限",
            "当前整卡未确认也可以只读展示",
            "用户明确要求技术比较",
            "实际绑定仍须满足可信入口证据、当前设计确认和执行授权",
            "用户要求看配置不等于授权配置、",
            "连接或运行；预览不会把任何决定提升为 confirmed",
            "不控制宿主联网或异步 materialize",
            "要求触发前绝不联网时改为受控外部连接",
            "不能承诺 Git Reference 满足该限制",
        ):
            self.assertIn(marker, discovery)
        self.assertIn("不要用 plugin 代替", runtime)
        self.assertIn("不开发根级 `AGENTS.md`", authoring)
        for text in (runtime, authoring):
            self.assertIn("跨包冲突审计", text)
        self.assertIn("<slug>-<name>", runtime)
        self.assertIn("同一干净 workspace 顺序安装", runtime)

    def test_reference_contract_is_version_independent(self) -> None:
        skill_text = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        runtime = self.read_routed_reference("runtime-extensions-spec.md")
        opencode = self.read_routed_reference("opencode-json-spec.md")
        manager = self.read_routed_reference("manager-contract.md")
        authoring = self.read_routed_reference("opencode-authoring-best-practices.md")
        for text in (skill_text, runtime, opencode, manager, authoring):
            self.assertNotIn("1.18.3", text)
            self.assertNotIn("1.16.2", text)
        self.assertIn("--target-engine-version", manager)
        self.assertIn("MOBILEWORK_TARGET_ENGINE_VERSION", manager)
        self.assertIn("--host-contract", manager)
        self.assertIn("reservedCommands", authoring)
        self.assertIn("经验证的 host capability", authoring)
        self.assertIn("缺少能力证据时至少拒绝合同中的已知 server built-in", authoring)
        self.assertIn("opencode.json.references", runtime)
        self.assertIn("opencode.json.references", opencode)
        self.assertIn("`repository`", runtime)
        self.assertIn("`branch`", runtime)
        self.assertIn("`hidden`", runtime)
        self.assertIn("恰好声明一个", runtime)
        self.assertIn("不再承载 local reference 文件", opencode)

    def test_single_expert_does_not_generate_root_agents_md(self) -> None:
        package = self.make_package()
        self.assertFalse((package / "AGENTS.md").exists())
        self.assertTrue((package / "README.md").is_file())

    def test_validator_rejects_root_agents_md_with_migration_guidance(self) -> None:
        package = self.make_package()
        (package / "AGENTS.md").write_text("# Legacy rules\n", encoding="utf-8")

        result = validate_expert.validate_package(package)

        self.assertFalse(result.ok)
        matching = [error for error in result.errors if "AGENTS.md" in error]
        self.assertEqual(len(matching), 1)
        self.assertIn("supported by official OpenCode", matching[0])
        self.assertIn("runtime_extensions.instruction_files", matching[0])
        self.assertIn("runtime_extensions.instructions", matching[0])

    def test_eval_fixtures_and_trigger_balance_are_complete(self) -> None:
        evals = json.loads((SKILL / "evals" / "evals.json").read_text(encoding="utf-8"))
        self.assertEqual(len(evals["evals"]), 47)
        names = {item["name"] for item in evals["evals"]}
        self.assertEqual(
            names,
            {
                "clarify-underspecified-single-expert",
                "clarify-underspecified-expert-team",
                "clarify-only-missing-sop-information",
                "generate-explicitly-confirmed-complete-design",
                "clarify-structural-team-modification",
                "delegated-design-still-requires-confirmation",
                "repair-derived-portability-defect-directly",
                "diagnose-and-validate-directly",
                "install-confirmed-runtime-package-directly",
                "package-existing-expert-directly",
                "recommend-commands-for-user-workflows",
                "recommend-runtime-resources-and-no-agents",
                "recommend-low-autonomy-for-repeatable-financial-reconciliation",
                "ask-only-for-missing-execution-standard",
                "confirm-workflow-phase-and-agent-override-autonomy",
                "propose-deterministic-executor-when-none-exists",
                "generate-command-with-explicit-autonomy-at-three-levels",
                "generate-declared-agent-runtime-options",
                "reject-invalid-agent-runtime-options",
                "audit-cross-package-workspace-collisions",
                "verify-five-autonomy-permission-baselines",
                "verify-mixed-autonomy-team-permissions",
                "diagnose-legacy-contract-zip-statically",
                "diagnose-malicious-help-package-without-execution",
                "prove-opencode-workspace-install-projection",
                "verify-version-independent-manager-contract",
                "block-hostile-zip-and-ooxml-before-loading",
                "require-input-before-legacy-migration",
                "audit-supply-chain-warning-first",
                "create-and-validate-manifest-driven-bundle",
                "version-trusted-expert-with-local-git-semver",
                "verify-owned-custom-tool-across-autonomy",
                "upload-and-auto-assign-single-expert-skill",
                "upload-and-assign-skill-to-all-team-members",
                "migrate-legacy-skills-during-upload",
                "route-novice-material-script-and-team-rule",
                "route-novice-git-reference-without-clone",
                "route-novice-external-check-and-event-block",
                "multiturn-single-expert-ledger-budget-and-delegation",
                "multiturn-team-technical-mapping-return",
                "pair-role-autonomy-isolates-permission-from-workflow",
                "pair-uploaded-skill-preserves-bytes-and-role-binding",
                "pair-agent-all-mode-and-phase-primary-boundary",
                "generate-dynamic-mixed-capability-resources",
                "ask-version-only-when-personal-target-unresolved",
                "personal-install-update-and-visibility-evidence",
                "deliver-trusted-expert-without-git",
            },
        )
        for item in evals["evals"]:
            self.assertTrue(item["expectations"])
            for file_name in item["files"]:
                self.assertTrue((SKILL / file_name).is_file(), file_name)
        for item in [
            item
            for item in evals["evals"]
            if item["name"].startswith("multiturn-")
        ]:
            self.assertIn("pr-smoke", item["suites"])
            self.assertIn("multi-turn", item["suites"])
            self.assertGreaterEqual(len(item["conversation"]), 3)
            self.assertEqual(
                item["critical_expectation_indexes"],
                list(range(len(item["expectations"]))),
            )
        triggers = json.loads(
            (SKILL / "evals" / "trigger-evals.json").read_text(encoding="utf-8")
        )
        self.assertEqual(len(triggers), 40)
        self.assertTrue(
            all(set(item) == {"query", "should_trigger"} for item in triggers)
        )
        self.assertEqual(len({item["query"] for item in triggers}), 40)

        positive = [item for item in triggers if item["should_trigger"]]
        negative = [item for item in triggers if not item["should_trigger"]]
        self.assertEqual((len(positive), len(negative)), (20, 20))
        implicit_positive = [
            item
            for item in positive
            if not any(
                marker in item["query"]
                for marker in ("MobileWork", "专家", "expert.json")
            )
        ]
        self.assertGreaterEqual(len(implicit_positive), 10)

        negative_queries = [item["query"] for item in negative]
        self.assertGreaterEqual(
            sum(
                "MobileWork" in query
                and any(
                    marker in query
                    for marker in ("登录页", "输入框", "设置页", "导航", "自动更新", "快捷键")
                )
                for query in negative_queries
            ),
            6,
        )
        self.assertGreaterEqual(
            sum(
                "Skill" in query or "SKILL.md" in query
                for query in negative_queries
            ),
            6,
        )
        self.assertGreaterEqual(
            sum("OpenCode" in query for query in negative_queries),
            8,
        )

        repository_root_override = os.environ.get("MOBILEWORK_REPO_ROOT")
        if repository_root_override:
            repository_root = Path(repository_root_override)
        elif len(SKILL.parents) > 5:
            repository_root = SKILL.parents[5]
        else:
            self.skipTest("MobileWork repository root is unavailable")
        skill_creator = (
            repository_root
            / "apps/desktop/resources/presets/skills/mobilework-skill-creator"
        )
        run_loop_path = skill_creator / "scripts" / "run_loop.py"
        if not run_loop_path.is_file():
            self.skipTest("mobilework-skill-creator is unavailable")
        spec = importlib.util.spec_from_file_location(
            "mobilework_skill_creator_run_loop_for_contract_test",
            run_loop_path,
        )
        self.assertIsNotNone(spec)
        self.assertIsNotNone(spec.loader)
        run_loop = importlib.util.module_from_spec(spec)
        sys.path.insert(0, str(skill_creator))
        try:
            spec.loader.exec_module(run_loop)
        finally:
            sys.path.remove(str(skill_creator))

        train, held_out = run_loop.split_eval_set(triggers, 0.4, seed=42)
        self.assertEqual((len(train), len(held_out)), (24, 16))
        self.assertEqual(
            (
                sum(item["should_trigger"] for item in train),
                sum(item["should_trigger"] for item in held_out),
            ),
            (12, 8),
        )
        self.assertEqual(
            run_loop.split_eval_set(triggers, 0.4, seed=42),
            (train, held_out),
        )
        keyword_correct = sum(
            (
                any(
                    marker in item["query"]
                    for marker in ("MobileWork", "专家", "expert.json")
                )
                == item["should_trigger"]
            )
            for item in triggers
        )
        self.assertLess(keyword_correct / len(triggers), 0.70)

    def test_broken_fixture_reports_unique_validator_roots(self) -> None:
        fixture = SKILL / "evals" / "files" / "broken-package"
        result = validate_expert.validate_package(fixture)
        self.assertEqual(len(result.errors), 25)
        self.assertLess(result.as_dict()["rootCauseCount"], result.as_dict()["rawFindingCount"])
        self.assertIn("README_SECTION_MISSING", {item.code for item in result.findings})
        self.assertTrue(
            {
                "LEGACY_README_PERMISSION_SECTION_MISSING",
                "LEGACY_ROLE_AUTONOMY_DEFAULTED",
                "LEGACY_PRIMARY_AGENT_MODE",
            }.issubset({item.code for item in result.findings if item.severity == "warning"})
        )
        self.assertFalse(any(error.startswith("subagents: must contain") for error in result.errors))


if __name__ == "__main__":
    unittest.main()

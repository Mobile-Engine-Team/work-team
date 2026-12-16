from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path


SKILL_ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = SKILL_ROOT / "scripts"
OUTPUTS = Path(tempfile.gettempdir()).resolve()
sys.path.insert(0, str(SCRIPTS))

import create_expert


def file_hashes(root: Path) -> dict[str, str]:
    return {
        path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(root.rglob("*")) if path.is_file()
    }


class OptionalGitCliTests(unittest.TestCase):
    def setUp(self) -> None:
        OUTPUTS.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix="expert-optional-git-", dir=OUTPUTS)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.output = self.root / "生成目录 with spaces"
        self.package = self.output / "optional-git-expert"
        self.empty_path = self.root / "empty-path"
        self.home = self.root / "home"
        self.temporary = self.root / "temporary"
        for directory in (self.empty_path, self.home, self.temporary):
            directory.mkdir()
        self.git = shutil.which("git")
        self.env = {
            key: value for key, value in os.environ.items()
            if key.upper() != "PATH" and not key.upper().startswith("GIT_")
        }
        self.env.pop("MOBILEWORK_EXPERT_MANAGER_TARGET", None)
        self.env.update({
            "PATH": str(self.empty_path),
            "HOME": str(self.home), "USERPROFILE": str(self.home),
            "TEMP": str(self.temporary), "TMP": str(self.temporary), "TMPDIR": str(self.temporary),
            "PYTHONDONTWRITEBYTECODE": "1", "PYTHONIOENCODING": "utf-8",
            "PYTHONUTF8": "1", "PYTHONNOUSERSITE": "1",
            "MOBILEWORK_EXPERT_MANAGER_HOST": "mobilework",
            "MOBILEWORK_MY_EXPERTS_DIR": str(self.output),
            "GIT_CONFIG_GLOBAL": str(self.root / "empty.gitconfig"),
            "GIT_CONFIG_NOSYSTEM": "1",
        })
        Path(self.env["GIT_CONFIG_GLOBAL"]).write_text("", encoding="utf-8")
        self.git_env = {**self.env, "PATH": os.environ.get("PATH", "")}
        self.source = self.root / "expert.json"
        self.source.write_text(json.dumps({
            "slug": self.package.name, "type": "expert", "name": "无需 Git 的专家",
            "description": "验证未安装 Git 时的完整专家交付。",
            "skills": [],
            "agent": {
                "id": "optional-reviewer", "mode": "all", "autonomy": "bounded",
                "description": "读取用户材料并输出有依据的结论。", "skills": [],
            },
        }, ensure_ascii=False), encoding="utf-8")
        probe = subprocess.run(
            [sys.executable, "-B", "-c", "import shutil; assert shutil.which('git') is None"],
            cwd=self.root, env=self.env, capture_output=True, text=True, encoding="utf-8", check=False,
        )
        self.assertEqual(probe.returncode, 0, probe.stderr)

    def cli(self, script: str, *args: object, env: dict[str, str] | None = None):
        return subprocess.run(
            [sys.executable, "-B", str(SCRIPTS / script), *(str(arg) for arg in args)],
            cwd=self.root, env=self.env if env is None else env,
            text=True, encoding="utf-8", capture_output=True, check=False,
        )

    def success(self, result: subprocess.CompletedProcess[str]) -> None:
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def generate(self, *, update: bool = False, env: dict[str, str] | None = None):
        environment = dict(self.env if env is None else env)
        args: list[object] = ["--manifest", self.source, "--output-dir", self.output]
        if update:
            environment["MOBILEWORK_EXPERT_MANAGER_TARGET"] = str(self.package)
            args.extend(["--force", "--expected-revision", create_expert.calculate_package_revision(self.package)])
        result = self.cli("create_expert.py", *args, env=environment)
        self.success(result)
        self.assertEqual(result.stdout.strip(), str(self.package))
        if environment["PATH"] == str(self.empty_path):
            self.assertNotIn("VERSION_PENDING", result.stdout + result.stderr)
            self.assertEqual(json.loads(result.stderr), {"vcs": {"changed": True, "status": "git-unavailable"}})
        return result

    def update_manifest(self) -> None:
        manifest = json.loads((self.package / "expert.json").read_text(encoding="utf-8"))
        manifest["name"] = "无需 Git 也能修改的专家"
        self.source.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")

    def import_resources(self) -> tuple[Path, Path]:
        skill = self.root / "uploads" / "review-checklist"
        skill.mkdir(parents=True)
        (skill / "SKILL.md").write_text(
            "---\nname: review-checklist\ndescription: 审查用户提供的材料并输出依据。\n---\n\n"
            "# 审查清单\n\n逐项检查材料，记录支持结论的证据。\n", encoding="utf-8",
        )
        reference = self.root / "review-guidance.md"
        reference.write_text("# 审查指南\n仅使用用户提供的材料。\n", encoding="utf-8")
        for result in (
            self.cli("import_skill.py", "--package-dir", self.package, "--skill", skill),
            self.cli("import_reference.py", "--package-dir", self.package, "--source", reference,
                     "--alias", "review-guidance", "--description", "审查材料时使用", "--confirm"),
        ):
            self.success(result)
            payload = json.loads(result.stdout)
            self.assertTrue(payload["ok"], payload)
            self.assertEqual(payload["data"]["vcs"], {"changed": True, "status": "git-unavailable"})
            self.assertNotIn("VERSION_PENDING", result.stdout + result.stderr)
        return skill, reference

    def test_core_preflight_succeeds_but_explicit_git_feature_fails(self) -> None:
        self.success(self.cli("check_environment.py", "--feature", "core"))
        required = self.cli("check_environment.py", "--feature", "git")
        self.assertEqual(required.returncode, 2, required.stdout + required.stderr)
        payload = json.loads(required.stdout)
        self.assertFalse(payload["ok"])
        self.assertIn("git", payload["data"]["missing"])

    def test_generate_import_validate_package_and_install_without_git(self) -> None:
        self.generate()
        self.assertFalse((self.package / ".git").exists())
        original_revision = create_expert.calculate_package_revision(self.package)
        self.update_manifest()
        self.generate(update=True)
        self.assertNotEqual(create_expert.calculate_package_revision(self.package), original_revision)
        skill, reference = self.import_resources()
        manifest = json.loads((self.package / "expert.json").read_text(encoding="utf-8"))
        self.assertIn("review-checklist", manifest["agent"]["skills"])
        self.assertIn("review-guidance", manifest["agent"]["references"])

        before_repeat = file_hashes(self.package)
        for repeated in (
            self.cli("import_skill.py", "--package-dir", self.package, "--skill", skill),
            self.cli("import_reference.py", "--package-dir", self.package, "--source", reference,
                     "--alias", "review-guidance", "--description", "审查材料时使用", "--confirm", "--replace"),
        ):
            self.success(repeated)
            self.assertEqual(json.loads(repeated.stdout)["data"]["vcs"], {"changed": False, "status": "unchanged"})
        self.assertEqual(file_hashes(self.package), before_repeat)
        self.success(self.cli("validate_expert.py", self.package, "--format", "json"))
        packed = self.cli("package_expert.py", "--package-dir", self.package,
                          "--output-dir", self.root / "dist", "--skip-unzip-test")
        self.success(packed)
        archive = Path(json.loads(packed.stdout)["data"]["zip_path"])
        extracted_root = self.root / "extracted"
        with zipfile.ZipFile(archive) as zipped:
            self.assertIsNone(zipped.testzip())
            self.assertFalse(any(".git" in Path(name).parts for name in zipped.namelist()))
            zipped.extractall(extracted_root)
        extracted = extracted_root / self.package.name
        self.assertEqual(file_hashes(extracted), file_hashes(self.package))
        self.success(self.cli("validate_expert.py", extracted, "--format", "json"))

        installed_root = self.root / "installed-personal"
        install_env = {**self.env, "MOBILEWORK_MY_EXPERTS_DIR": str(installed_root)}
        installed = self.cli("install_my_expert.py", "--package-dir", extracted, env=install_env)
        self.success(installed)
        payload = json.loads(installed.stdout)
        installation = payload["data"]["installation"]
        self.assertEqual(installation["readback"], "passed")
        self.assertEqual(installation["status"], "installed")
        self.assertEqual(file_hashes(Path(installation["packageDir"])), file_hashes(self.package))
        self.assertFalse((self.package / ".git").exists())
        self.assertFalse((Path(installation["packageDir"]) / ".git").exists())

    def test_version_preview_and_confirmation_without_git_preserve_source(self) -> None:
        self.generate()
        before = file_hashes(self.package)
        for options in ((), ("--version", "1.0.0", "--confirm")):
            with self.subTest(options=options):
                result = self.cli("version_expert.py", "--package-dir", self.package, *options)
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn("Git is required", result.stdout)
                self.assertFalse(json.loads(result.stdout)["ok"])
                self.assertEqual(file_hashes(self.package), before)
                self.assertFalse((self.package / ".git").exists())

    def test_existing_history_is_preserved_during_changes_without_git(self) -> None:
        if self.git is None:
            self.skipTest("需要可用 Git 建立真实历史夹具；无 Git 的交付测试独立运行")
        self.generate(env=self.git_env)
        for key, value in (("user.name", "Fixture User"), ("user.email", "fixture@example.invalid")):
            configured = subprocess.run(
                [self.git, "-C", str(self.package), "config", key, value],
                cwd=self.root, env=self.git_env, text=True, encoding="utf-8", capture_output=True, check=False,
            )
            self.success(configured)
        self.success(self.cli("version_expert.py", "--package-dir", self.package,
                              "--version", "1.0.0", "--confirm", env=self.git_env))
        history = self.package / ".git"
        before = file_hashes(history)
        history_inode = history.stat().st_ino
        self.update_manifest()
        self.generate(update=True)
        self.import_resources()
        self.assertEqual(file_hashes(history), before)
        self.assertEqual(history.stat().st_ino, history_inode)
        restored = self.cli("version_expert.py", "--package-dir", self.package, env=self.git_env)
        self.success(restored)
        self.assertIn("proposal", json.loads(restored.stdout)["data"])
        tag = subprocess.run(
            [self.git, "-C", str(self.package), "tag", "--list"], cwd=self.root,
            env=self.git_env, text=True, encoding="utf-8", capture_output=True, check=False,
        )
        self.success(tag)
        self.assertEqual(tag.stdout.strip(), "v1.0.0")

    def test_restored_git_initializes_only_after_a_real_source_change(self) -> None:
        if self.git is None:
            self.skipTest("需要可用 Git 验证恢复依赖后的首次建仓")
        self.generate()
        skill, reference = self.import_resources()
        unchanged = self.cli("import_skill.py", "--package-dir", self.package, "--skill", skill, env=self.git_env)
        self.success(unchanged)
        self.assertEqual(json.loads(unchanged.stdout)["data"]["vcs"], {"changed": False, "status": "unchanged"})
        self.assertNotIn("VERSION_PENDING", unchanged.stderr)
        self.assertFalse((self.package / ".git").exists())
        reference.write_text("# 审查指南\n逐项记录材料依据与限制。\n", encoding="utf-8")
        changed = self.cli(
            "import_reference.py", "--package-dir", self.package, "--source", reference,
            "--alias", "review-guidance", "--description", "审查材料时使用", "--confirm", "--replace", env=self.git_env,
        )
        self.success(changed)
        self.assertTrue(json.loads(changed.stdout)["data"]["vcs"]["initialized"])
        self.assertTrue(json.loads(changed.stdout)["data"]["vcs"]["versionPending"])
        self.assertTrue((self.package / ".git").is_dir())
        for arguments, expected_code, expected_output in (
            (["rev-parse", "--show-toplevel"], 0, self.package.as_posix()),
            (["rev-parse", "--verify", "HEAD"], 128, ""),
            (["tag", "--list"], 0, ""),
            (["remote"], 0, ""),
        ):
            with self.subTest(arguments=arguments):
                result = subprocess.run(
                    [self.git, "-C", str(self.package), *arguments],
                    cwd=self.root, env=self.git_env, text=True, encoding="utf-8", capture_output=True, check=False,
                )
                self.assertEqual(result.returncode, expected_code, result.stderr)
                self.assertEqual(result.stdout.strip(), expected_output)


if __name__ == "__main__":
    unittest.main()

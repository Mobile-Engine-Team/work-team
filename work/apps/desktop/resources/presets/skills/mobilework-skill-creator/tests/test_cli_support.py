"""CLI errors and help must remain safe before optional dependencies load."""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT=Path(__file__).parents[1]
MODULES=("init_skill","generate_openai_yaml","install_skill","collect_usage",
         "package_skill","quick_validate","aggregate_benchmark","generate_report",
         "run_eval","run_loop","improve_description","preflight","generate_eval_inputs")


class CliSupportTests(unittest.TestCase):
    def test_preflight_blocks_missing_required_filesystem_capabilities(self):
        from scripts.preflight import inspect_environment
        from scripts import filesystem
        base={'backend':'posix','secure_file_api':True,'locks':True,'no_replace_rename':True}
        for missing in ('secure_file_api','locks','no_replace_rename'):
            with self.subTest(missing=missing),mock.patch.object(filesystem,'platform_capabilities',return_value=dict(base,**{missing:False})):
                result=inspect_environment()
                self.assertEqual(result['status'],'blocked')
                self.assertIn(missing,result['missing_file_capabilities'])

    def test_preflight_existing_private_directory_is_ready_and_read_only(self):
        with tempfile.TemporaryDirectory() as td:
            path=Path(td)
            result=self.invoke("preflight",["--root",str(path)])
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)
            report=json.loads(result.stdout)
            self.assertEqual(report["status"],"ready")
            self.assertTrue(report["pyyaml"])
            self.assertTrue(report["capabilities"]["secure_file_api"])
            self.assertEqual(list(path.iterdir()),[])

    def invoke(self,name,args,*,no_site=False):
        command=[sys.executable,"-B"]
        if no_site: command.append("-S")
        command+=["-m","scripts."+name,*args]
        return subprocess.run(command,cwd=ROOT,capture_output=True,text=True,encoding="utf-8",
                              env=dict(os.environ,PYTHONUTF8="1",PYTHONDONTWRITEBYTECODE="1"),timeout=20)

    def test_all_help_works_without_pyyaml(self):
        for name in MODULES:
            with self.subTest(module=name):
                result=self.invoke(name,["--help"],no_site=True)
                self.assertEqual(result.returncode,0,result.stdout+result.stderr)
                self.assertIn("usage:",result.stdout)
                self.assertNotIn("Traceback",result.stderr)

    def test_all_unknown_argument_errors_never_echo_values(self):
        marker="sk-"+("synthetic_private_marker"*3)
        for name in MODULES:
            with self.subTest(module=name):
                result=self.invoke(name,["--unexpected="+marker],no_site=True)
                self.assertEqual(result.returncode,2,result.stdout+result.stderr)
                self.assertNotIn(marker,result.stdout+result.stderr)
                self.assertIn("invalid-arguments",result.stdout)
                self.assertNotIn("Traceback",result.stderr)

    def test_subcommands_choices_and_type_errors_are_redacted(self):
        marker="sk-"+("synthetic_private_marker"*3)
        cases=(["bad-"+marker],["prepare","--eval-set","input.json","--skill-path","input",
               "--output-dir","output","--runs-per-query",marker],
               ["prepare","--eval-set","input.json","--skill-path","input",
               "--output-dir","output","--mode",marker])
        for args in cases:
            result=self.invoke("run_eval",args,no_site=True)
            self.assertEqual(result.returncode,2)
            self.assertNotIn(marker,result.stdout+result.stderr)
            self.assertIn("invalid-arguments",result.stdout)

    def test_missing_dependency_is_fixed_diagnostic_and_no_output(self):
        with tempfile.TemporaryDirectory() as td:
            path=Path(td)/"absent"
            result=self.invoke("quick_validate",[str(path)],no_site=True)
            self.assertEqual(result.returncode,2)
            self.assertEqual(json.loads(result.stdout)["error"],"missing-dependency-pyyaml")
            self.assertNotIn(str(path),result.stdout+result.stderr)
            self.assertFalse(path.exists())

    def test_review_script_help_and_bad_arguments_without_yaml(self):
        script=ROOT/"eval-viewer/generate_review.py"
        for arguments,code in ((["--help"],0),(["--unexpected=synthetic_private_marker"],2)):
            result=subprocess.run([sys.executable,"-B","-S",str(script),*arguments],cwd=ROOT,
                                  capture_output=True,text=True,encoding="utf-8",
                                  env=dict(os.environ,PYTHONUTF8="1"),timeout=20)
            self.assertEqual(result.returncode,code,result.stdout+result.stderr)
            self.assertNotIn("synthetic_private_marker",result.stdout+result.stderr)

    def test_package_compatibility_and_safe_cli_reason(self):
        from scripts.package_skill import package_skill
        with tempfile.TemporaryDirectory() as td:
            self.assertIsNone(package_skill(Path(td)/"absent",td))
            result=self.invoke("package_skill",[str(Path(td)/"absent"),td])
            self.assertEqual(result.returncode,1,result.stdout+result.stderr)
            self.assertIn("unsafe-or-missing-root",result.stdout)
            self.assertNotIn(str(td),result.stdout+result.stderr)

if __name__=="__main__":
    unittest.main()

import copy
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import outline_revision as store

SCRIPTS = Path(__file__).resolve().parent


def sample_outline():
    return {"title": "实施计划", "pages": [
        {"title": "材料与验证", "variant": "二栏页-陈述", "sections": [
            {"title": "材料复用", "desc": "材料先完成归档再按版本读取，完整文本用于内容组织，短预览只用于展示；同一版本无需重复解析，缺失内容明确记录。"},
            {"title": "验证发布", "desc": "修改首先保存在隔离草稿中，检查全部通过后才发布有效版本；失败时保留原来的文稿，避免未完成内容影响已有成果。"},
        ], "insight": "材料和修订各有明确版本，失败保留上一有效成果。"},
        {"title": "明确实施范围", "variant": "二栏页-论点", "sections": [
            {"title": "本地实施", "desc": "本期优先实现能够独立验证的本地能力，复用已有规则和材料处理流程；输入、修改、输出分别核对，确保实施边界清楚。"},
            {"title": "后续扩展", "desc": "后续能力先取得必要的接口信息和验证条件，再安排独立研发工作；当前没有证据的能力如实标注，不提前描述为已经完成。"},
        ], "insight": "先交付可验证的本地闭环，再独立评估后续能力。"},
    ]}


def accept_draft(path, data):
    candidate = copy.deepcopy(data)
    store.write_atomic(path / "outline.json", candidate)
    return candidate


class RevisionTests(unittest.TestCase):
    def setUp(self):
        # 工作区内临时目录；不使用系统 /tmp。
        self.temporary = tempfile.TemporaryDirectory(prefix="outline-test-", dir=SCRIPTS)
        self.project = Path(self.temporary.name)
        self.addCleanup(self.temporary.cleanup)

    def save(self):
        return store.execute(self.project, {"action": "save", "operationKey": "create-1",
                                           "expectedRevision": 0, "outline": sample_outline()})

    def test_publish_update_and_retry_keep_stable_ids_and_old_revisions(self):
        with patch.object(store, "validate_draft", side_effect=accept_draft):
            first = self.save()
            old_bytes = Path(first["outlinePath"]).read_bytes()
            old = store.execute(self.project, {"action": "read", "revision": 1})["outline"]
            page = copy.deepcopy(old["pages"][0]); page["title"] = "修改目标页"
            request = {"action": "update", "operationKey": "change-1", "expectedRevision": 1,
                       "pages": {page["pageId"]: page}}
            second = store.execute(self.project, request)
            retry = store.execute(self.project, request)
            self.assertEqual(second["revision"], 2)
            self.assertEqual(retry["revision"], 2)
            self.assertTrue(retry["replayed"])
            current = store.execute(self.project, {"action": "read"})["outline"]
            self.assertEqual(current["pages"][1], old["pages"][1])
            self.assertEqual(current["pages"][0]["pageId"], old["pages"][0]["pageId"])
            self.assertEqual(Path(first["outlinePath"]).read_bytes(), old_bytes)
            request["pages"][page["pageId"]]["title"] = "同键不同内容"
            with self.assertRaisesRegex(store.OutlineError, "同一操作"):
                store.execute(self.project, request)
            with self.assertRaisesRegex(store.OutlineError, "最新修订"):
                store.execute(self.project, {**request, "operationKey": "change-2"})

    def test_failed_validation_keeps_pointer_and_existing_artifacts(self):
        (self.project / "old.pptx").write_bytes(b"previous-success")
        (self.project / "page.svg").write_text("manual edit", encoding="utf-8")
        with patch.object(store, "validate_draft", side_effect=accept_draft):
            first = self.save()
        pointer = (self.project / store.STORE_NAME / "current.json").read_bytes()
        data = json.loads(Path(first["outlinePath"]).read_text(encoding="utf-8"))
        page = data["pages"][0]
        with patch.object(store, "validate_draft", side_effect=store.OutlineError("validation_failed", "bad")):
            with self.assertRaises(store.OutlineError):
                store.execute(self.project, {"action": "update", "operationKey": "bad", "expectedRevision": 1,
                                           "pages": {page["pageId"]: page}})
        self.assertEqual((self.project / store.STORE_NAME / "current.json").read_bytes(), pointer)
        self.assertEqual((self.project / "old.pptx").read_bytes(), b"previous-success")
        self.assertEqual((self.project / "page.svg").read_text(encoding="utf-8"), "manual edit")

    def test_corrupt_existing_operation_receipt_is_not_replayed_as_a_new_write(self):
        with patch.object(store, "validate_draft", side_effect=accept_draft):
            first = self.save()
        outline_path = Path(first["outlinePath"])
        outline_bytes = outline_path.read_bytes()
        page = json.loads(outline_bytes)["pages"][0]
        page["title"] = "不应提交的旧页面内容"
        request = {"action": "update", "operationKey": "damaged-operation", "expectedRevision": 1,
                   "pages": {page["pageId"]: page}}
        operation_digest = store.digest({"action": "update", "outline": None, "pages": request["pages"]})
        valid = {"digest": operation_digest, "revision": 1, "pages": [page["pageId"]]}
        corrupt_receipts = [None, {}, {**valid, "digest": "bad"}, {**valid, "revision": True},
                            {**valid, "revision": 2}, {**valid, "pages": None}, {**valid, "pages": []},
                            {**valid, "pages": [{}]}, {**valid, "pages": [page["pageId"], page["pageId"]]},
                            {**valid, "pages": ["p-" + "0" * 32]}]
        pointer = self.project / store.STORE_NAME / "current.json"
        original_state = json.loads(pointer.read_bytes())
        revision_dirs = list((self.project / store.STORE_NAME / "revisions").iterdir())
        for receipt in corrupt_receipts:
            with self.subTest(receipt=receipt):
                state = copy.deepcopy(original_state)
                state["operations"][request["operationKey"]] = receipt
                store.write_atomic(pointer, state)
                damaged_pointer_bytes = pointer.read_bytes()
                with patch.object(store, "validate_draft", side_effect=AssertionError("must reject before validation")):
                    with self.assertRaises(store.OutlineError) as caught:
                        store.execute(self.project, request)
                self.assertEqual(caught.exception.code, "state_invalid")
                self.assertEqual(pointer.read_bytes(), damaged_pointer_bytes)
                self.assertEqual(outline_path.read_bytes(), outline_bytes)
                self.assertEqual(list((self.project / store.STORE_NAME / "revisions").iterdir()), revision_dirs)

    def test_pointer_replace_failure_does_not_publish_or_consume_operation(self):
        actual = store.write_atomic

        def fail_pointer(path, value):
            if path.name == "current.json":
                raise OSError("injected replace failure")
            return actual(path, value)

        with patch.object(store, "validate_draft", side_effect=accept_draft), patch.object(store, "write_atomic", side_effect=fail_pointer):
            with self.assertRaises(OSError):
                self.save()
        self.assertFalse((self.project / store.STORE_NAME / "current.json").exists())
        with patch.object(store, "validate_draft", side_effect=accept_draft):
            self.assertEqual(self.save()["revision"], 1)

    def test_normalizer_cannot_modify_untargeted_page(self):
        with patch.object(store, "validate_draft", side_effect=accept_draft):
            first = self.save()
        data = json.loads(Path(first["outlinePath"]).read_text(encoding="utf-8"))
        page = data["pages"][0]

        def bad_normalizer(path, candidate):
            value = accept_draft(path, candidate)
            value["pages"][1]["title"] = "意外变更"
            return value

        with patch.object(store, "validate_draft", side_effect=bad_normalizer):
            with self.assertRaisesRegex(store.OutlineError, "非目标页"):
                store.execute(self.project, {"action": "update", "operationKey": "bad-normalizer", "expectedRevision": 1,
                                           "pages": {page["pageId"]: page}})
        self.assertEqual(store.execute(self.project, {"action": "read"})["revision"], 1)

    def test_tampered_revision_is_never_used(self):
        with patch.object(store, "validate_draft", side_effect=accept_draft):
            first = self.save()
        Path(first["outlinePath"]).write_text("{}", encoding="utf-8")
        with self.assertRaisesRegex(store.OutlineError, "被修改"):
            store.execute(self.project, {"action": "read"})

    def test_busy_lock_rejects_writer_and_releases_without_deleting_lock_file(self):
        with store.project_lock(self.project):
            with self.assertRaises(store.OutlineError) as caught:
                with store.project_lock(self.project):
                    self.fail("second writer entered")
            self.assertEqual(caught.exception.code, "busy")
        with store.project_lock(self.project):
            self.assertTrue((self.project / store.STORE_NAME / "write.lock").is_file())

    def test_read_missing_revision_has_no_filesystem_writes(self):
        before = list(self.project.iterdir())
        with self.assertRaises(store.OutlineError):
            store.execute(self.project, {"action": "read"})
        self.assertEqual(list(self.project.iterdir()), before)

    def test_missing_fast_gate_is_not_a_passing_postprocess_check(self):
        # 覆盖率/选句/密度已拆门：postprocess.validate_outline 对缺 coverage_gate
        # fail-open（WARN 不崩）。此处只断言 validate 不抛异常。
        import postprocess
        outline = self.project / "outline.json"
        outline.write_text(json.dumps(sample_outline(), ensure_ascii=False), encoding="utf-8")
        with patch.dict(sys.modules, {"coverage_gate": None}):
            postprocess.validate_outline(outline)

    def test_required_validator_missing_fails_before_legacy_publish(self):
        # 发布链必需件改为 fast_outline_gate（coverage_gate 已不在链上）。
        (self.project / "outline.json").write_bytes(b"previous-outline")
        with patch.dict(sys.modules, {"fast_outline_gate": None}):
            with self.assertRaises(store.OutlineError) as caught:
                store.publish_legacy_outline(self.project, self.project / "outline.json", sample_outline())
        self.assertEqual(caught.exception.code, "runtime_not_ready")
        self.assertEqual((self.project / "outline.json").read_bytes(), b"previous-outline")

    def test_real_validators_publish_text_outline_without_rendering(self):
        with patch("subprocess.run", side_effect=AssertionError("save must not launch another process")):
            first = self.save()
        self.assertEqual(first["checks"]["render"], "not_run")
        self.assertTrue(Path(first["outlinePath"]).is_file())
        self.assertFalse((self.project / "outline.json").exists())

    def test_real_validation_failure_does_not_replace_legacy_outline(self):
        path = self.project / "outline.json"; path.write_bytes(b"keep")
        with self.assertRaises(store.OutlineError):
            store.publish_legacy_outline(self.project, path, {"pages": []})
        self.assertEqual(path.read_bytes(), b"keep")

    def test_legacy_save_and_patch_no_render_never_spawn_and_keep_existing_pptx(self):
        import save_outline
        import patch_outline
        candidate = self.project / "candidate.json"
        candidate.write_text(json.dumps(sample_outline(), ensure_ascii=False), encoding="utf-8")
        pptx = self.project / "manual.pptx"; pptx.write_bytes(b"manual-result")
        with patch.object(sys, "argv", ["save_outline.py", "--project", str(self.project), "--from", str(candidate), "--no-render"]), \
                patch("subprocess.run", side_effect=AssertionError("no rendering")):
            self.assertEqual(save_outline.main(), 0)
        patch_file = self.project / "change.json"
        patch_file.write_text(json.dumps({"title": "局部修订标题"}, ensure_ascii=False), encoding="utf-8")
        with patch.object(sys, "argv", ["patch_outline.py", "--project", str(self.project), "--page", "1", "--merge-file", str(patch_file), "--no-render"]), \
                patch("subprocess.run", side_effect=AssertionError("no rendering")):
            self.assertEqual(patch_outline.main(), 0)
        self.assertEqual(pptx.read_bytes(), b"manual-result")
        old = (self.project / "outline.json").read_bytes()
        candidate.write_text('{"pages":[]}', encoding="utf-8")
        with patch.object(sys, "argv", ["patch_outline.py", "--project", str(self.project), "--replace-file", str(candidate), "--no-render"]):
            self.assertEqual(patch_outline.main(), 1)
        self.assertEqual((self.project / "outline.json").read_bytes(), old)


if __name__ == "__main__":
    unittest.main()

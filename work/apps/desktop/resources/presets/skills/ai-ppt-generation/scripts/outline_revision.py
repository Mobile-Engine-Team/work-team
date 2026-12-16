"""受管大纲修订：隔离校验后发布；不调用模型、挂图或出片。"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import shutil
import uuid
from contextlib import contextmanager
from pathlib import Path

from outline_schema import canonicalize_pages_key, get_outline_pages
from pipeline_state import stamp_outline

STORE_NAME = ".outline-revisions"
INPUT_FILES = (
    "source.txt", "source_map.txt", "input.txt", "search_results.txt", "excerpts.json",
    "tables.json", "template.txt", "img_desc.json", "image_names.txt",
    "user_constraints.json",
)


class OutlineError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def json_bytes(value: object) -> bytes:
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                       allow_nan=False) + "\n").encode("utf-8")


def derive_outline_md(pages: list) -> str:
    """从 outline.json pages 派生可读 markdown（唯一事实源=outline.json）。

    模型只写 outline.json；outline.md 由脚本在发布时派生，
    供质量档 assemble 前置检查（quality_outline_completeness_errors）与
    人工核对使用。格式：每页一节，含 title/variant/chapter 与全部文本字段。
    """
    lines: list[str] = ["# 大纲（由 outline.json 派生，请勿手改）", ""]
    idx = 0
    for page in pages:
        if not isinstance(page, dict):
            continue
        idx += 1
        title = str(page.get("title") or "").strip() or f"（无标题 P{idx}）"
        chrome = " [装饰页]" if str(page.get("type") or page.get("page_type") or "").lower() in ("cover", "toc", "ending") else ""
        lines.append(f"## 第{idx}页 {title}{chrome}")
        variant = str(page.get("chrome") or page.get("variant") or page.get("layout") or "").strip()
        if variant:
            lines.append(f"- 版式：{variant}")
        chapter = page.get("chapter")
        if chapter:
            lines.append(f"- 章号：{chapter}")
        for sec in page.get("sections") or []:
            if not isinstance(sec, dict):
                continue
            st = str(sec.get("section_title") or sec.get("title") or "").strip()
            if st:
                lines.append(f"### {st}")
            desc = str(sec.get("desc") or "").strip()
            if desc:
                lines.append(f"{desc}")
            for p in sec.get("points") or []:
                lines.append(f"- {p}")
            for s in sec.get("steps") or []:
                lines.append(f"- {s}" if not isinstance(s, dict) else f"- {s.get('title') or s.get('desc') or ''}")
            for t in sec.get("tags") or []:
                lines.append(f"  - #{t}")
        for p in page.get("points") or []:
            lines.append(f"- {p}")
        lines.append("")
    return "\n".join(lines)


def write_derived_outline_md(project: Path, pages: list) -> Path | None:
    """发布时派生 .temp/outline.md（不覆盖模型/人工维护的根 outline.md）。"""
    try:
        temp = project / ".temp"
        temp.mkdir(parents=True, exist_ok=True)
        target = temp / "outline.md"
        target.write_text(derive_outline_md(pages), encoding="utf-8")
        return target
    except OSError:
        return None


def digest(value: object) -> str:
    return hashlib.sha256(json_bytes(value)).hexdigest()


def write_atomic(path: Path, value: object) -> None:
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        with temporary.open("xb") as stream:
            stream.write(json_bytes(value))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _is_junction(path: Path) -> bool:
    # Path.is_junction() 仅 3.12+；技能声明 Python 3.10+。
    checker = getattr(path, "is_junction", None)
    return bool(checker()) if callable(checker) else False


def _safe_child(root: Path, path: Path) -> None:
    if path.is_symlink() or _is_junction(path) or not path.resolve().is_relative_to(root.resolve()):
        raise OutlineError("access_denied", "工程输入不能通过链接指向其他目录")


def create_draft(project: Path) -> Path:
    store = project / STORE_NAME
    _safe_child(project, store)
    store.mkdir(exist_ok=True)
    drafts = store / "drafts"
    _safe_child(project, drafts)
    drafts.mkdir(exist_ok=True)
    draft = drafts / uuid.uuid4().hex
    draft.mkdir()
    for name in INPUT_FILES:
        source = project / name
        _safe_child(project, source)
        if source.is_file():
            shutil.copyfile(source, draft / name)
    images = project / "images"
    _safe_child(project, images)
    if images.is_dir():
        for source in images.rglob("*"):
            _safe_child(project, source)
        shutil.copytree(images, draft / "images")
    return draft


def validate_draft(draft: Path, data: dict) -> dict:
    """调用既有规则；所有写入、归一化和诊断都限定在草稿。

    快速档（user_constraints.mode=fast）：跳过 SVG 照片槽/密度/选句/表格洞察门，
    改验 pptxgen 导出契约（见 fast_outline_gate）。覆盖率同样不跑（写作指引）。

    质量/网页：挂图槽与表格形态（论点/薄单元格/总览）→ Soft WARN，
    **不挡发布**；仅缺 table_data / table_headers 等真表结构仍 Hard。
    覆盖率/选句/密度一律写作指引，不设脚本门——内容取舍由模型全权。
    """
    try:
        from save_outline import _precheck_outline
        from fast_outline_gate import (
            fast_export_contract_errors,
            fast_export_contract_warns,
        )
        from postprocess import (
            _table_page_errors,
            expand_variant,
            outline_publish_soft_notes,
            photo_slot_coverage_errors,
            split_table_page_gate,
            sync_layout_raw,
        )
        from user_constraints import load_user_constraints, resolve_mode
        from variant_util import is_chrome_page
    except Exception as exc:
        raise OutlineError("runtime_not_ready", "大纲必需校验组件不可用") from exc

    candidate = copy.deepcopy(data)
    canonicalize_pages_key(candidate)
    pages = get_outline_pages(candidate)
    if not pages or any(not isinstance(page, dict) for page in pages):
        raise OutlineError("validation_failed", "大纲必须包含非空页面对象列表")
    write_atomic(draft / "outline.json", candidate)
    try:
        # create_draft 已拷贝 user_constraints.json；档位判定统一走 resolve_mode
        # （显式 mode 优先，style_recipe 只在缺 mode 时兜底）
        constraints = load_user_constraints(draft)
        fast = resolve_mode(constraints, candidate) == "fast"
        # 相邻同版式的拦法随档位而变（快速档看 motif），故先定 fast 再做 precheck
        errors = _precheck_outline(candidate, fast=fast)

        if fast:
            preference = str(constraints.get("presentation_preference") or "")
            image_option = str(constraints.get("image_option") or "")
            errors.extend(
                fast_export_contract_errors(
                    candidate,
                    preference=preference,
                    image_option=image_option,
                )
            )
            for w in fast_export_contract_warns(candidate):
                print(f"WARN: fast-copy {w}")
            # 覆盖率/选句/密度：写作指引，不设脚本门。
        else:
            # 质量/网页：成片优先；挂图槽+表格形态 Soft
            template_file = draft / "template.txt"
            template = (
                template_file.read_text(encoding="utf-8").strip()
                if template_file.exists()
                else None
            )
            photo_errs: list[str] = []
            table_all: list[str] = []
            for index, page in enumerate(get_outline_pages(candidate), 1):
                if is_chrome_page(page):
                    continue
                variant = expand_variant(
                    str(page.get("variant") or page.get("layout") or ""), template
                )
                label = f"P{index}"
                photo_errs.extend(photo_slot_coverage_errors(page, variant, label))
                if "表格" in variant:
                    table_all.extend(_table_page_errors(variant, page, label))
            hard_table, _soft_table = split_table_page_gate(table_all)
            for note in outline_publish_soft_notes(
                photo_errs=photo_errs, table_errs=table_all
            ):
                print(f"WARN: {note}")
                print(
                    "ACT=Soft 不挡发布：禁 rewrite 整本；写页/配图期再改点名页",
                )
            errors.extend(hard_table)
            # P0-2：质量/网页发布前钳制 page_preset 计页，超档禁止进写页
            try:
                from user_constraints import user_constraint_errors

                budget_errs = user_constraint_errors(
                    draft, candidate, template=template or ""
                )
                if budget_errs:
                    errors.extend(budget_errs)
                    print(
                        "ACT=DECK_SCOPE：合并内容页使计页落入 page_preset 后再 "
                        "save_outline --from --replace-ok；禁止先写 HTML",
                    )
            except Exception as budget_exc:  # noqa: BLE001
                print(f"WARN: page-budget gate unavailable: {budget_exc}")
            # 章序 Hard：质量轻约束曾跳过 validate_outline，导致非连续 chapter
            # 仍发布 → lit_toc 尾部空挂「第五/六章」。此处与厚门同口径硬拦。
            try:
                from postprocess import _chapter_structure_errors
                from user_constraints import compact_chrome as _uc_compact

                ch_errs, ch_warns = _chapter_structure_errors(
                    candidate, compact_chrome=_uc_compact(draft)
                )
                errors.extend(ch_errs)
                for w in ch_warns:
                    print(f"WARN: {w}")
                if ch_errs:
                    print(
                        "ACT=CHAPTER：把 pages[].chapter 改成连续 1..N 各一段；"
                        "禁止回跳；禁止 chapters 用「结束/封底」；再 "
                        "save_outline --from --replace-ok",
                    )
            except Exception as ch_exc:  # noqa: BLE001
                print(f"WARN: chapter gate unavailable: {ch_exc}")
            # coverage / 选句 / 密度：默认静默（AIPPT_LEGACY_OUTLINE_GATES=1 才恢复）
        # 快速档同样硬拦章序（避免 lit_toc 空挂）
        if fast:
            try:
                from postprocess import _chapter_structure_errors
                from user_constraints import compact_chrome as _uc_compact

                ch_errs, ch_warns = _chapter_structure_errors(
                    candidate, compact_chrome=_uc_compact(draft)
                )
                errors.extend(ch_errs)
                for w in ch_warns:
                    print(f"WARN: {w}")
            except Exception as ch_exc:  # noqa: BLE001
                print(f"WARN: chapter gate unavailable: {ch_exc}")
        if errors:
            raise OutlineError("validation_failed", "\n".join(errors)[:12000])
        stamp_outline(candidate, "save_outline")
        write_atomic(draft / "outline.json", candidate)
        sync_layout_raw(draft, candidate)
        # 前置门已经检查的是此份内容；禁止后置校验再自动改写内容绕过前置门。
        # tip 调用 validate_outline(..., normalize=False)。校验期禁用 autofix，
        # 对齐 tip 语义（选句门已拆，无回写必要）。
        #
        # 快速档：导出契约已硬拦；validate_outline 仍按 SVG 厚覆盖/选句计 ERROR，
        # 短要点成片必然 coverage 失败——跳过硬拦，仅跑结构同步。
        if fast:
            print("OK: fast mode — skip validate_outline hard gate（大纲轻约束）")
        else:
            # 轻约束：不再二次跑 validate_outline 厚门（避免选句/密度打回）
            print("OK: quality mode — skip validate_outline thick gates（大纲轻约束）")
            candidate = json.loads((draft / "outline.json").read_text(encoding="utf-8"))
            stamp_outline(candidate, "save_outline")
            write_atomic(draft / "outline.json", candidate)
            sync_layout_raw(draft, candidate)
        return candidate
    except OutlineError:
        raise
    except Exception as exc:
        raise OutlineError("runtime_not_ready", "大纲校验器执行失败，未发布修订") from exc


def publish_legacy_outline(project: Path, path: Path, data: dict) -> dict:
    """旧 CLI 兼容入口：不改已有 SVG/PPTX，校验失败仅留下隔离草稿。"""
    with project_lock(project):
        draft = create_draft(project)
        candidate = validate_draft(draft, data)
        # outline 是旧工程的唯一内容源；layout_raw 是可重建的派生文件。
        # 新受管工程使用下方原子 current.json，不依赖这两个兼容文件的跨文件事务。
        write_atomic(path, candidate)
        from postprocess import sync_layout_raw
        sync_layout_raw(project, candidate)
        # outline.md 由发布链自动派生到 .temp/，模型只写 outline.json。
        pages = get_outline_pages(candidate)
        if isinstance(pages, list):
            md_path = write_derived_outline_md(project, pages)
            if md_path is not None:
                print(f"OK: derived {md_path.relative_to(project)}（outline.md 由 outline.json 派生）")
        return candidate


@contextmanager
def project_lock(project: Path):
    """无等待锁；宿主决定冲突处理，进程退出由操作系统释放。"""
    store = project / STORE_NAME
    _safe_child(project, store)
    store.mkdir(exist_ok=True)
    lock_path = store / "write.lock"
    _safe_child(project, lock_path)
    with lock_path.open("a+b") as stream:
        if stream.tell() == 0:
            stream.write(b"0")
            stream.flush()
        stream.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise OutlineError("busy", "大纲正在由其他操作更新") from exc
        try:
            yield
        finally:
            stream.seek(0)
            if os.name == "nt":
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream.fileno(), fcntl.LOCK_UN)


def _state(project: Path) -> dict:
    path = project / STORE_NAME / "current.json"
    _safe_child(project, path)
    if not path.exists():
        return {"schemaVersion": 1, "revision": 0, "revisions": [], "operations": {}}
    value = json.loads(path.read_text(encoding="utf-8"))
    if (not isinstance(value, dict) or value.get("schemaVersion") != 1
            or not isinstance(value.get("revisions"), list) or not isinstance(value.get("operations"), dict)
            or value.get("revision") != len(value["revisions"])):
        raise OutlineError("state_invalid", "大纲修订记录损坏，不能重置")
    return value


def _read_revision(project: Path, state: dict, revision: int) -> tuple[dict, dict]:
    if type(revision) is not int or revision < 1 or revision > state["revision"]:
        raise OutlineError("revision_not_found", "请求的大纲修订不存在")
    item = state["revisions"][revision - 1]
    path = project / STORE_NAME / "revisions" / item["id"] / "outline.json"
    _safe_child(project, path)
    value = json.loads(path.read_text(encoding="utf-8"))
    if digest(value) != item["digest"]:
        raise OutlineError("revision_changed", "已发布大纲修订被修改")
    return value, {"revision": revision, "outlinePath": str(path), "outlineDigest": item["digest"]}


def execute(project: Path, request: dict) -> dict:
    action = request.get("action")
    if action == "read":
        state = _state(project)
        data, result = _read_revision(project, state, request.get("revision", state["revision"]))
        return {**result, "outline": data, "committed": False}
    if action not in {"save", "update"}:
        raise OutlineError("invalid_request", "仅支持 save、update、read；出片需单独调用")
    key = request.get("operationKey")
    expected = request.get("expectedRevision")
    if not isinstance(key, str) or not key.strip() or len(key) > 200 or type(expected) is not int or expected < 0:
        raise OutlineError("invalid_request", "写入需要 operationKey 和非负 expectedRevision")
    semantic = {"action": action, "outline": request.get("outline"), "pages": request.get("pages")}
    operation_digest = digest(semantic)
    with project_lock(project):
        state = _state(project)
        if key in state["operations"]:
            previous = state["operations"][key]
            if (not isinstance(previous, dict)
                    or not isinstance(previous.get("digest"), str)
                    or len(previous["digest"]) != 64
                    or any(char not in "0123456789abcdef" for char in previous["digest"])
                    or type(previous.get("revision")) is not int
                    or not 1 <= previous["revision"] <= state["revision"]
                    or not isinstance(previous.get("pages"), list) or not previous["pages"]
                    or any(not isinstance(page_id, str) or len(page_id) != 34
                           or not page_id.startswith("p-")
                           or any(char not in "0123456789abcdef" for char in page_id[2:])
                           for page_id in previous["pages"])
                    or len(set(previous["pages"])) != len(previous["pages"])):
                raise OutlineError("state_invalid", "既有操作回执损坏，不能作为新操作重放")
            recorded_outline, result = _read_revision(project, state, previous["revision"])
            if not set(previous["pages"]).issubset({page["pageId"] for page in recorded_outline["pages"]}):
                raise OutlineError("state_invalid", "操作回执引用的页面不存在")
            if previous["digest"] != operation_digest:
                raise OutlineError("operation_conflict", "同一操作标识不能提交不同内容")
            return {**result, "committed": True, "replayed": True, "changedPageIds": previous["pages"],
                    "checks": {"outline": "passed", "render": "not_run"}}
        if state["revision"] != expected:
            raise OutlineError("revision_conflict", "大纲已更新，请基于最新修订修改")
        if action == "save":
            if expected != 0:
                raise OutlineError("invalid_request", "已发布大纲只能通过指定页面更新")
            data = copy.deepcopy(request.get("outline"))
            if not isinstance(data, dict):
                raise OutlineError("invalid_request", "outline 必须是对象")
            canonicalize_pages_key(data)
            for page in get_outline_pages(data):
                if isinstance(page, dict):
                    page["pageId"] = f"p-{uuid.uuid4().hex}"
            changed = [page["pageId"] for page in get_outline_pages(data) if isinstance(page, dict)]
            untouched = {}
        else:
            data, _ = _read_revision(project, state, expected)
            changes = request.get("pages")
            if not isinstance(changes, dict) or not changes:
                raise OutlineError("invalid_request", "pages 必须按稳定 pageId 指定完整页面内容")
            known = {page["pageId"] for page in data["pages"]}
            if not set(changes).issubset(known):
                raise OutlineError("page_not_found", "目标 pageId 不存在")
            untouched = {p["pageId"]: copy.deepcopy(p) for p in data["pages"] if p["pageId"] not in changes}
            for index, page in enumerate(data["pages"]):
                page_id = page["pageId"]
                if page_id in changes:
                    replacement = copy.deepcopy(changes[page_id])
                    if not isinstance(replacement, dict) or replacement.get("pageId", page_id) != page_id:
                        raise OutlineError("invalid_request", "页面替换不能改变 pageId")
                    replacement["pageId"] = page_id
                    data["pages"][index] = replacement
            changed = list(changes)
        draft = create_draft(project)
        candidate = validate_draft(draft, data)
        after = {p["pageId"]: p for p in candidate["pages"]}
        if set(after) != {p["pageId"] for p in data["pages"]} or len(after) != len(candidate["pages"]):
            raise OutlineError("page_identity_changed", "校验改变了页面身份集合，未发布修订")
        if any(after.get(page_id) != value for page_id, value in untouched.items()):
            raise OutlineError("untouched_page_changed", "归一化改变了非目标页，未发布修订")
        revisions = project / STORE_NAME / "revisions"
        _safe_child(project, revisions)
        revisions.mkdir(exist_ok=True)
        revision_id = uuid.uuid4().hex
        os.replace(draft, revisions / revision_id)
        revision = state["revision"] + 1
        state["revision"] = revision
        state["revisions"].append({"id": revision_id, "digest": digest(candidate)})
        state["operations"][key] = {"digest": operation_digest, "revision": revision, "pages": changed}
        write_atomic(project / STORE_NAME / "current.json", state)
        _, result = _read_revision(project, state, revision)
        return {**result, "committed": True, "replayed": False, "changedPageIds": changed,
                "checks": {"outline": "passed", "render": "not_run"}}

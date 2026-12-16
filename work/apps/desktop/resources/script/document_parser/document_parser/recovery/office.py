"""Office 文档的检查和修复。

先在受限内存中读取 ZIP/XML，查清失效引用，再由策略修改副本。检查和修复共用
同一套路径、命名空间工具，集中放在这里，避免为了小功能拆出多个模块。
本模块不解压到磁盘、不访问外部关系，也不会通过放宽 XML 语法来强行解析。
"""

from __future__ import annotations

import copy
import importlib
import posixpath
import re
import struct
from io import BytesIO
from urllib.parse import unquote, urlsplit
from zipfile import BadZipFile, ZipFile

from document_parser.engine.errors import DependencyUnavailableError
from document_parser.recovery.model import (
    AffectedReference, Deadline, ErrorCategory, MissingReference, PackageDiagnosis,
    RepairAction, RepairContext, RepairResult, error_info,
)


class _LazyEtree:
    """首次执行 Office XML 操作时才加载 lxml，避免拖垮其他格式。"""

    _module = None

    def __getattr__(self, name: str):
        if self._module is None:
            try:
                self._module = importlib.import_module("lxml.etree")
            except (ImportError, OSError) as exc:
                raise DependencyUnavailableError(
                    "Office 检查与恢复所需的 lxml 不可用"
                ) from exc
        return getattr(self._module, name)


etree = _LazyEtree()

# 固定的恢复安全限制，不再要求业务调用方配置。修改时需要同步边界测试。
MAX_ZIP_ENTRIES = 10_000
MAX_TOTAL_UNCOMPRESSED_BYTES = 512 * 1024 * 1024
MAX_ENTRY_BYTES = 64 * 1024 * 1024
MAX_XML_BYTES = 16 * 1024 * 1024

# Office 的 XML 使用不同命名空间；同时识别常见格式与 Strict 格式。
REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
OFFICE_REL_NS = {
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "http://purl.oclc.org/ooxml/officeDocument/relationships",
}
IMAGE_TYPES = {f"{ns}/image" for ns in OFFICE_REL_NS}
OFFICE_TYPES = {f"{ns}/officeDocument" for ns in OFFICE_REL_NS}
DRAWING_NS = {
    "http://schemas.openxmlformats.org/drawingml/2006/main",
    "http://purl.oclc.org/ooxml/drawingml/main",
}
WORD_NS = {
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "http://purl.oclc.org/ooxml/wordprocessingml/main",
}
VML_NS = "urn:schemas-microsoft-com:vml"


class PackageProblem(Exception):
    """包检查中能明确归类的问题，不携带可能泄露用户信息的异常原文。"""

    def __init__(self, category: ErrorCategory):
        """保存分类，供上层转换成统一的安全摘要。"""

        self.category = category
        super().__init__(category.value)


def safe_part(name: str) -> str:
    """检查 ZIP 内部路径，拒绝绝对路径、目录越界和含糊的成员名。"""

    # ZIP 成员名本身必须规范；关系中的合法 .. 由 resolve_target 单独处理。
    if (not name or name.startswith("/") or "\\" in name or ":" in name
            or any(ord(c) < 32 for c in name)
            or any(p in {"", ".", ".."} for p in name.rstrip("/").split("/"))):
        raise PackageProblem(ErrorCategory.SECURITY_LIMIT)
    return name


def resolve_target(source: str, target: str) -> str:
    """按关系所属 XML 的目录解释目标地址，不把它当作磁盘路径。"""

    uri = urlsplit(target)
    if uri.scheme or uri.netloc or uri.query or "\\" in target:
        raise PackageProblem(ErrorCategory.SECURITY_LIMIT)
    path = unquote(uri.path)
    # NULL 是无效目标标记，而不是需要到外部寻找的文件。
    if not path or path.rstrip("/").split("/")[-1].upper() == "NULL":
        return ""
    if path.startswith("/"):
        normalized = posixpath.normpath(path[1:])
    else:
        normalized = posixpath.normpath(posixpath.join(posixpath.dirname(source), path))
    return safe_part(normalized)


def source_for_rels(name: str) -> str:
    """把 word/_rels/document.xml.rels 映射回 word/document.xml。"""

    if name == "_rels/.rels":
        return ""
    parent, filename = posixpath.split(name)
    if posixpath.basename(parent) != "_rels" or not filename.endswith(".rels"):
        raise PackageProblem(ErrorCategory.STRUCTURE_DAMAGED)
    return posixpath.join(posixpath.dirname(parent), filename[:-5])


def image_relationship_ids(node: etree._Element) -> list[str]:
    """只提取 DrawingML/VML 图片引用，避免将超链接等其他关系误当图片。"""

    if not isinstance(node.tag, str):
        return []
    qname = etree.QName(node)
    attributes = ("embed", "link") if (qname.namespace in DRAWING_NS and qname.localname == "blip") else (
        ("id",) if node.tag == f"{{{VML_NS}}}imagedata" else ()
    )
    return [node.get(f"{{{ns}}}{attr}") for ns in OFFICE_REL_NS for attr in attributes
            if node.get(f"{{{ns}}}{attr}") is not None]


def safe_relationship_id(value: str) -> str:
    """限制日志中的关系 ID 形式，不回传异常文档塞入的任意字符串。"""

    return value if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]{0,127}", value) else "<invalid-id>"


class DocumentPreprocessor:
    """失败后才调用的只读检查器，负责发现问题，不负责修改文档。"""

    def inspect(self, content: bytes, extension: str, deadline: Deadline) -> PackageDiagnosis:
        """检查 Office 包和内部引用，返回诊断证据；不支持的格式直接跳过。"""

        diagnosis = PackageDiagnosis(supported=extension in {".docx", ".pptx", ".xlsx"})
        if not diagnosis.supported:
            return diagnosis
        try:
            deadline.remaining()
            if content.startswith(bytes.fromhex("D0CF11E0A1B11AE1")):
                # OLE 头本身不能证明加密，只有明确的加密流才作为证据。
                try:
                    import olefile
                    with olefile.OleFileIO(BytesIO(content)) as ole:
                        if ole.exists("EncryptedPackage") and ole.exists("EncryptionInfo"):
                            raise PackageProblem(ErrorCategory.ENCRYPTED)
                except ImportError:
                    pass
                raise PackageProblem(ErrorCategory.STRUCTURE_DAMAGED)
            self._read_package(content, diagnosis, deadline)
            self._inspect_relationships(diagnosis, extension, deadline)
        except PackageProblem as exc:
            diagnosis.error = error_info(exc.category)
        except (BadZipFile, etree.XMLSyntaxError, ValueError, KeyError, EOFError, OSError):
            diagnosis.error = error_info(ErrorCategory.STRUCTURE_DAMAGED)
        return diagnosis


    def _read_package(self, content: bytes, diagnosis: PackageDiagnosis,
                      deadline: Deadline) -> None:
        """在固定大小限制内读取成员和 XML，同时检查 CRC、路径与重复条目。"""

        with ZipFile(BytesIO(content)) as archive:
            infos = archive.infolist()
            if len(infos) > MAX_ZIP_ENTRIES:
                raise PackageProblem(ErrorCategory.SECURITY_LIMIT)
            names = set()
            total = 0
            # 先审查目录元数据，再读取任何成员。
            for info in infos:
                deadline.remaining()
                # Windows 的 zipfile 会规范化 filename，原始名称仍需独立审查。
                safe_part(info.orig_filename)
                safe_part(info.filename)
                if info.filename in names:
                    raise PackageProblem(ErrorCategory.SECURITY_LIMIT)
                names.add(info.filename)
                if info.flag_bits & 1:
                    raise PackageProblem(ErrorCategory.ENCRYPTED)
                if (info.external_attr >> 16) & 0o170000 == 0o120000:
                    raise PackageProblem(ErrorCategory.SECURITY_LIMIT)
                total += info.file_size
                is_xml = info.filename.endswith((".xml", ".rels"))
                limit = min(MAX_XML_BYTES, MAX_ENTRY_BYTES) if is_xml else MAX_ENTRY_BYTES
                if info.file_size > limit or total > MAX_TOTAL_UNCOMPRESSED_BYTES:
                    raise PackageProblem(ErrorCategory.SECURITY_LIMIT)
            actual_total = 0
            # 元数据声明的大小可能不可信，所以分块读取时再次核对实际大小。
            for info in infos:
                deadline.remaining()
                if info.is_dir():
                    continue
                is_xml = info.filename.endswith((".xml", ".rels"))
                limit = min(MAX_XML_BYTES, MAX_ENTRY_BYTES) if is_xml else MAX_ENTRY_BYTES
                data = bytearray()
                with archive.open(info) as stream:
                    while True:
                        deadline.remaining()
                        chunk = stream.read(min(65536, limit - len(data) + 1))
                        if not chunk:
                            break
                        data.extend(chunk)
                        actual_total += len(chunk)
                        if len(data) > limit or actual_total > MAX_TOTAL_UNCOMPRESSED_BYTES:
                            raise PackageProblem(ErrorCategory.SECURITY_LIMIT)
                diagnosis.entries[info.filename] = bytes(data)
                if is_xml:
                    # 不加载 DTD、不展开实体、不联网，也不启用宽松 XML 修复。
                    parser = etree.XMLParser(resolve_entities=False, load_dtd=False,
                                             no_network=True, recover=False, huge_tree=False)
                    root = etree.fromstring(bytes(data), parser=parser)
                    deadline.remaining()
                    if root.getroottree().docinfo.doctype:
                        raise PackageProblem(ErrorCategory.SECURITY_LIMIT)
                    diagnosis.roots[info.filename] = root

    def _inspect_relationships(self, diagnosis: PackageDiagnosis,
                               extension: str, deadline: Deadline) -> None:
        """先检查核心部件，再查失效图片关系和图片引用不存在的关系 ID。"""

        entries, roots = diagnosis.entries, diagnosis.roots
        content_types = roots.get("[Content_Types].xml")
        if (content_types is None or content_types.tag !=
                "{http://schemas.openxmlformats.org/package/2006/content-types}Types"
                or "_rels/.rels" not in roots):
            raise PackageProblem(ErrorCategory.STRUCTURE_DAMAGED)
        relationships: dict[str, tuple[str, dict[str, etree._Element]]] = {}
        main_parts = []
        for name, root in roots.items():
            deadline.remaining()
            if not name.endswith(".rels"):
                continue
            if root.tag != f"{{{REL_NS}}}Relationships":
                raise PackageProblem(ErrorCategory.STRUCTURE_DAMAGED)
            source = source_for_rels(name)
            if source and source not in entries:
                raise PackageProblem(ErrorCategory.STRUCTURE_DAMAGED)
            by_id = {}
            for relationship in root:
                deadline.remaining()
                if not isinstance(relationship.tag, str):
                    continue
                rid = relationship.get("Id")
                if relationship.tag != f"{{{REL_NS}}}Relationship" or not rid or rid in by_id:
                    raise PackageProblem(ErrorCategory.STRUCTURE_DAMAGED)
                by_id[rid] = relationship
                mode = relationship.get("TargetMode", "Internal")
                if mode == "External":
                    # 外部地址不是压缩包成员；既不访问，也不作为缺失资源删除。
                    continue
                if mode != "Internal":
                    raise PackageProblem(ErrorCategory.STRUCTURE_DAMAGED)
                target = resolve_target(source, relationship.get("Target", ""))
                if not source and relationship.get("Type") in OFFICE_TYPES:
                    main_parts.append(target)
                if not target or target not in entries:
                    diagnosis.missing.append(MissingReference(
                        part=source, rels_part=name, relationship_id=rid,
                        is_image=relationship.get("Type") in IMAGE_TYPES,
                    ))
            relationships[source] = (name, by_id)
        expected_root = {".docx": "document", ".pptx": "presentation", ".xlsx": "workbook"}[extension]
        if (len(main_parts) != 1 or main_parts[0] not in roots
                or etree.QName(roots[main_parts[0]]).localname != expected_root):
            raise PackageProblem(ErrorCategory.STRUCTURE_DAMAGED)
        # 丢失的非图片部件没有安全修复策略，不以删引用的方式忽略它。
        if any(not ref.is_image for ref in diagnosis.missing):
            raise PackageProblem(ErrorCategory.STRUCTURE_DAMAGED)
        seen = {(ref.part, ref.relationship_id) for ref in diagnosis.missing}
        # 关系文件本身还可能漏了一条记录，需要反向检查图片节点上的 r:id/r:embed。
        for part, root in roots.items():
            if part.endswith(".rels"):
                continue
            rels_part, by_id = relationships.get(part, (None, {}))
            for node in root.iter():
                deadline.remaining()
                for rid in image_relationship_ids(node):
                    key = (part, rid)
                    if rid not in by_id and key not in seen:
                        diagnosis.missing.append(MissingReference(part, rels_part, rid, True))
                        seen.add(key)


def rebuild_truncated_eocd(content: bytes) -> bytes | None:
    """仅补全可由完整中央目录严格反推的 ZIP 尾记录。"""

    signature = b"PK\x05\x06"
    position = content.rfind(signature)
    if position < 0:
        return None
    tail = content[position:]
    if not 16 <= len(tail) < 22:
        return None
    try:
        marker, disk, start_disk, disk_entries, total_entries, central_size = (
            struct.unpack_from("<4s4HI", tail, 0)
        )
    except struct.error:
        return None
    if marker != signature or disk or start_disk or disk_entries != total_entries:
        return None
    central_offset = position - central_size
    if central_offset < 0 or content[central_offset:central_offset + 4] != b"PK\x01\x02":
        return None
    cursor = central_offset
    for _ in range(total_entries):
        if cursor + 46 > position or content[cursor:cursor + 4] != b"PK\x01\x02":
            return None
        name_size, extra_size, comment_size = struct.unpack_from(
            "<HHH", content, cursor + 28
        )
        cursor += 46 + name_size + extra_size + comment_size
    if cursor != position:
        return None
    complete = struct.pack(
        "<4s4H2IH", signature, disk, start_disk, disk_entries, total_entries,
        central_size, central_offset, 0,
    )
    # 只补缺失字节，已保留的尾记录必须与推导结果逐字节一致。
    if tail != complete[:len(tail)]:
        return None
    return content[:position] + complete


class TruncatedOoxmlEocdRepairStrategy:
    """修复中央目录完整、仅 EOCD 尾部少量截断的 OOXML 副本。"""

    strategy_id = "truncated_ooxml_eocd_repair"
    supported_extensions = frozenset({".docx", ".pptx", ".xlsx"})

    def supports(self, context: RepairContext) -> bool:
        return (
            context.extension in self.supported_extensions
            and context.error.category is ErrorCategory.STRUCTURE_DAMAGED
            and rebuild_truncated_eocd(context.request.content) is not None
        )

    def repair(self, context: RepairContext) -> RepairResult:
        repaired = rebuild_truncated_eocd(context.request.content)
        if repaired is None:
            raise ValueError("OOXML 尾记录不满足可安全修复条件")
        return RepairResult(
            content=repaired,
            action=RepairAction(
                strategy=self.strategy_id,
                status="applied",
                modified_count=1,
                message="已补全截断的 OOXML ZIP 尾记录",
            ),
            warnings=["仅在临时副本中补全了可验证的 ZIP 尾记录"],
        )


class UnsafeImageRepair(Exception):
    """引用无法限定到独立图片，整次策略不产生修改。"""


class DocxRelationshipRepairStrategy:
    """修复能安全隔离的 DOCX 缺失图片，不修改原文件或其他有效内容。"""

    strategy_id = "docx_relationship_repair"
    supported_extensions = frozenset({".docx"})

    def supports(self, context: RepairContext) -> bool:
        """只有检查已确认缺图、且没有其他结构错误的 DOCX 才适用。"""

        return (context.extension == ".docx"
                and context.error.category is ErrorCategory.RESOURCE_MISSING
                and context.diagnosis.error is None
                and bool(context.diagnosis.missing)
                and all(ref.is_image for ref in context.diagnosis.missing))

    def repair(self, context: RepairContext) -> RepairResult:
        """尝试修复副本；图片与其他对象混合时返回拒绝结果，不做部分删除。"""

        try:
            return self._repair(context)
        except UnsafeImageRepair:
            return RepairResult(context.request.content, RepairAction(
                strategy=self.strategy_id, status="refused",
                message="失效引用涉及复杂对象或非图片内容，无法安全限定修改范围",
            ))

    def _repair(self, context: RepairContext) -> RepairResult:
        """定位失效图片、清理引用，并重新打包；所有修改都发生在内存副本上。"""

        # 拷贝待修改 XML；检查/原请求始终保持不变。
        roots = {}
        for ref in context.diagnosis.missing:
            for part in (ref.part, ref.rels_part):
                if part and part in context.diagnosis.roots and part not in roots:
                    context.deadline.remaining()
                    roots[part] = copy.deepcopy(context.diagnosis.roots[part])
        containers: set[etree._Element] = set()
        references = []
        touched = set()
        removed_relationships = 0
        for ref in context.diagnosis.missing:
            context.deadline.remaining()
            # 相同的关系 ID 在不同 XML 部件中意义不同，必须按所属部件查找。
            root = roots.get(ref.part)
            found: set[etree._Element] = set()
            bad_ids = {r.relationship_id for r in context.diagnosis.missing if r.part == ref.part}
            if root is not None:
                for node in root.iter():
                    context.deadline.remaining()
                    if not isinstance(node.tag, str):
                        continue
                    matching = [name for name, value in node.attrib.items()
                                if value == ref.relationship_id
                                and etree.QName(name).namespace in OFFICE_REL_NS]
                    if not matching:
                        continue
                    if ref.relationship_id not in image_relationship_ids(node):
                        raise UnsafeImageRepair()
                    container = self._isolated_image(node, bad_ids)
                    found.add(container)
                containers.update(found)
                if found:
                    touched.add(ref.part)
            references.append(AffectedReference(
                part=ref.part or "_rels/.rels",
                relationship_id=safe_relationship_id(ref.relationship_id),
                removed_images=len(found),
            ))
            if ref.rels_part is not None:
                rels_root = roots[ref.rels_part]
                for relationship in list(rels_root):
                    if relationship.get("Id") == ref.relationship_id:
                        rels_root.remove(relationship)
                        removed_relationships += 1
                        touched.add(ref.rels_part)
        for container in containers:
            # 只有所有引用都确认可安全删除之后，才真正修改副本中的图片节点。
            context.deadline.remaining()
            parent = container.getparent()
            # 保留 XML 尾部文本（通常是缩进），绝不删除所在的 w:r 或 w:p。
            if container.tail:
                previous = container.getprevious()
                if previous is not None:
                    previous.tail = (previous.tail or "") + container.tail
                else:
                    parent.text = (parent.text or "") + container.tail
            parent.remove(container)
        if not touched:
            return RepairResult(context.request.content, RepairAction(
                strategy=self.strategy_id, status="no_change", message="未找到可修改的图片引用",
            ))
        replacements = {}
        for part in touched:
            context.deadline.remaining()
            replacements[part] = etree.tostring(
                roots[part], encoding="UTF-8", xml_declaration=True,
                standalone=roots[part].getroottree().docinfo.standalone,
            )
        output = BytesIO()
        # 未修改成员逐项沿用原内容，不重建整个文档，也不落盘解压。
        with ZipFile(BytesIO(context.request.content)) as source, ZipFile(output, "w") as destination:
            destination.comment = source.comment
            for info in source.infolist():
                context.deadline.remaining()
                data = replacements.get(info.filename, context.diagnosis.entries.get(info.filename, b""))
                with destination.open(copy.copy(info), "w") as stream:
                    for offset in range(0, len(data), 65536):
                        context.deadline.remaining()
                        stream.write(data[offset:offset + 65536])
        context.deadline.remaining()
        removed_images = len(containers)
        return RepairResult(
            content=output.getvalue(),
            action=RepairAction(
                strategy=self.strategy_id, status="applied",
                modified_count=removed_images + removed_relationships,
                removed_images=removed_images,
                references=references,
                message=f"移除 {removed_images} 处失效图片和 {removed_relationships} 条失效关系",
            ),
            warnings=[f"源文档中 {removed_images} 处图片资源缺失，解析时已跳过，无法恢复图片内容"]
                     if removed_images else ["已移除源文档中未使用的失效图片关系"],
        )

    def _isolated_image(self, node: etree._Element, bad_ids: set[str]) -> etree._Element:
        """确认引用只属于一张独立图片，返回可以删除的 drawing/pict 容器。"""

        container = None
        for ancestor in node.iterancestors():
            if isinstance(ancestor.tag, str):
                tag = etree.QName(ancestor)
                if tag.namespace in WORD_NS and tag.localname in {"drawing", "pict"}:
                    container = ancestor
                    break
        if container is None or container.getparent() is None:
            raise UnsafeImageRepair()
        parent = etree.QName(container.getparent())
        if parent.namespace not in WORD_NS or parent.localname != "r":
            raise UnsafeImageRepair()
        container_kind = etree.QName(container).localname
        # 一张 VML 图片之外的矢量形状也属于有效内容，不能随 pict 一起删除。
        if container_kind == "pict":
            if any(isinstance(e.tag, str) and e.tag not in {f"{{{VML_NS}}}shape", f"{{{VML_NS}}}shapetype"}
                   for e in container):
                raise UnsafeImageRepair()
            allowed_vml = {"shape", "shapetype", "imagedata", "path", "formulas", "f",
                           "handles", "h", "fill", "stroke", "shadow", "extrusion"}
            if any(isinstance(e.tag, str) and etree.QName(e).namespace == VML_NS
                   and etree.QName(e).localname not in allowed_vml for e in container.iter()):
                raise UnsafeImageRepair()
        else:
            # graphicData 只能包含单一 pic；拒绝混合图形、表格或未知扩展对象。
            graphic_data = [e for e in container.iter() if isinstance(e.tag, str)
                            and etree.QName(e).namespace in DRAWING_NS
                            and etree.QName(e).localname == "graphicData"]
            if len(graphic_data) != 1:
                raise UnsafeImageRepair()
            children = [e for e in graphic_data[0] if isinstance(e.tag, str)]
            picture_ns = {"http://schemas.openxmlformats.org/drawingml/2006/picture",
                          "http://purl.oclc.org/ooxml/drawingml/picture"}
            if (len(children) != 1 or etree.QName(children[0]).namespace not in picture_ns
                    or etree.QName(children[0]).localname != "pic"):
                raise UnsafeImageRepair()
        # 不触碰组合形状、文本框、多图混合对象或带有效备用资源的对象。
        pictures = 0
        image_nodes = 0
        for descendant in container.iter():
            if not isinstance(descendant.tag, str):
                continue
            tag = etree.QName(descendant)
            if tag.localname in {"txbxContent", "textbox", "txBody", "grpSp", "group", "AlternateContent", "sp", "graphicFrame"}:
                raise UnsafeImageRepair()
            if tag.localname == "t" and (tag.namespace in WORD_NS or tag.namespace in DRAWING_NS):
                raise UnsafeImageRepair()
            if tag.localname == "pic" or descendant.tag == f"{{{VML_NS}}}shape":
                pictures += 1
            if image_relationship_ids(descendant):
                image_nodes += 1
            for attribute, value in descendant.attrib.items():
                if etree.QName(attribute).namespace in OFFICE_REL_NS and value not in bad_ids:
                    raise UnsafeImageRepair()
        if pictures != 1 or image_nodes != 1:
            raise UnsafeImageRepair()
        return container

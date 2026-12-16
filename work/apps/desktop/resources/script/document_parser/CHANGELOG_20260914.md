# 2026-09-14 优化清单

## 代码与兼容性

- 从 `document_parser_20260831` 完整复制出新目录，原目录不做修改。
- 公开数据模型、配置和恢复报告由 Pydantic 改为标准库 `dataclass`。
- 新增共享严格校验、JSON 序列化、`model_dump()` 和 `model_copy()` 兼容实现。
- 新增 `magika_compat.py`，Magika/ONNX Runtime 无法导入时自动使用纯 Python 文件类型检测。
- 新增 `cryptography_compat.py`，为 pdfminer 提供最小 AES 兼容接口。
- MarkItDown 子进程在导入第三方包前加载兼容层，支持 `auto|always|never` 策略。
- PDF 主链路不可用时回退到 `pdfminer.six` 基础文本提取，并记录实际后端。
- 解析返回值和 CLI JSON 新增 `warnings` 数组，用于提示 Magika/cryptography
  兼容层接管、PDF 回退和文档自动恢复。
- Office 恢复模块将 `lxml.etree` 改为延迟导入。
- 融入 OOXML 尾部截断修复：DOCX、PPTX、XLSX 仅在中央目录完整且残留 EOCD
  可严格验证时补全尾字节；只修改解析用临时副本，并通过 `warnings` 返回恢复提示。
- 文件日志改为控制台 `print`，移除 `concurrent-log-handler` 依赖，保留原函数协议。

## 依赖与部署

- 移除 `pydantic`，因此不再需要 `pydantic-core` wheel。
- Python 3.13 目标环境固定 `numpy==2.2.6`、`Pillow==11.3.0`、`pandas==2.3.2`。
- 保留普通安装的平台化 `cryptography` 版本。
- 交付版不包含打包脚本和单元测试目录；这些工具不参与 App 运行。

## 验证结果

- 17 项单元测试全部通过。
- 32 个 Python 文件通过 AST 语法检查。
- Magika 兼容层自测通过。
- cryptography 兼容层 AES-128/192/256 CBC、ECB 自测通过。
- 使用临时安装的 MarkItDown 0.1.6 通过 Markdown 交付案例检查。
- 强制启用两个兼容层后，项目内真实 PDF 解析成功，输出 8,837 个 Markdown 字符。
- 在独立 Python 3.13.9 环境中按 `requirements.txt` 完整安装并通过 `pip check`；
  MarkItDown、Magika、ONNX Runtime、cryptography、PDFium 等原生依赖均可导入。
- 固定随机种子 `20260915` 端到端抽测 40 篇：DOCX 5/5、PDF 20/20、PPTX 5/5、
  XLS 5/5、XLSX 4/5 成功；唯一未解析文件经 OLE 流确认是无密码不可解密的 XLSX。
- 将真实 DOCX 尾部截去 6 字节后进行专项测试，成功触发
  `truncated_ooxml_eocd_repair`、生成 Markdown，并返回恢复警告。

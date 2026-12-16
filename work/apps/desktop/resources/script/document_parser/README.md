# Document Parser

本地文档解析工具，使用 Microsoft MarkItDown 将单个文档转换为 Markdown。

## 1. 目录结构

```text
document_parser_项目目录/
├─ document_parser/          # 核心代码包
│  ├─ __init__.py            # Python API 公开入口
│  ├─ __main__.py            # 命令行入口
│  ├─ app/                   # 配置、运行流程、CLI、结果写入
│  ├─ common/                # 日志等通用工具
│  ├─ engine/                # 数据模型、格式检查和统一调度
│  ├─ parsers/               # 具体解析器
│  └─ recovery/              # 按需文档检查、异常分类、修复策略和重试
├─ config/
│  └─ parser_config.json     # 解析和日志配置
├─ CHANGELOG_20260914.md     # 本版本改动和验证记录
├─ README.md
└─ requirements.txt
```

后续通用工具放入 `document_parser/common/`，新增解析器放入
`document_parser/parsers/`。

## 2. 构建与打包

最终用户使用打包好的 App，不需要安装 Python 包或执行
`requirements.txt`。下面命令只供开发和打包人员使用。

目标运行环境为 Python 3.13+。普通 Windows、macOS 或 Linux 的完整版构建：

```powershell
python -m pip install -r requirements.txt
```

`requirements.txt` 只安装 DOCX、PPTX、XLS、XLSX、PDF 所需的格式依赖，不使用
`markitdown[all]`。Python 3.13 环境统一固定 `numpy==2.2.6`、`Pillow==11.3.0`和
`pandas==2.3.2`。项目已移除 Pydantic 和 `concurrent-log-handler`，数据模型使用
标准库 `dataclass`，日志使用 `print`。

信创 Linux/老版 macOS 打包时可不携带 ONNX Runtime、`cryptography` 和 PDFium，
相关功能由兼容层或 PDF 文本回退链路承接。该选择由构建流程处理，
最终用户无需操作。

### 2.1 Windows、macOS 和信创 Linux 的二进制依赖

`requirements.txt` 将 `lxml` 固定为 **`6.0.4`**，不再使用 `>=5,<7` 的范围。
范围表达式本身是合法的；锁定版本是为了让三个目标平台使用同一个已验证版本，避免安装时
自动选到不同版本。是否能直接安装还取决于 Python 版本、CPU 架构和所用软件源。

恢复模块已将 `lxml.etree` 改为延迟导入：普通启动和不需要 Office XML 恢复时
不会加载它；实际进入 DOCX/PPTX 恢复时仍需要对应平台的 `lxml` wheel。

已核对 [lxml 6.0.4 的 PyPI 发布文件](https://pypi.org/project/lxml/6.0.4/#files)。
以下是本次以 **CPython 3.13（普通 GIL 版本）** 为目标的 wheel 下载验证组合：

| 平台 | pip 目标平台 | 对应预编译包 |
|---|---|---|
| Windows x64 | `win_amd64` | `lxml-6.0.4-cp313-cp313-win_amd64.whl` |
| Mac Intel | `macosx_10_13_x86_64` | `lxml-6.0.4-cp313-cp313-macosx_10_13_x86_64.whl` |
| Mac Apple Silicon | `macosx_11_0_arm64` | `lxml-6.0.4-cp313-cp313-macosx_10_13_universal2.whl` |

`universal2` 包包含 Intel 和 ARM64 两种架构；Apple Silicon 实际要求 macOS 11 或更新。
表中的系统版本是 wheel 标签，不代表完整应用的最低系统要求；后者还受 Python 和其他
依赖限制。若改用其他 Python 版本、架构或自由线程构建，应重新核对相应 wheel。

在 Windows、macOS 和信创 Linux 各自的构建环境中安装，不跨平台共用虚拟环境、
`site-packages` 或 wheel 文件：

```text
python -m pip install --only-binary=lxml,cryptography -r requirements.txt
```

该参数要求 `lxml` 和 `cryptography` 使用预编译包，不会在缺少 wheel 时退回本机
编译；若目标环境不匹配，会明确报错。信创 Linux 还需要确认 wheel 所需 glibc 不高于
目标系统版本。若公司镜像缺包，应将对应平台的 wheel 同步到内部离线包仓库。

构建机可以先执行以下命令检查当前环境是否有匹配包，而不安装任何依赖：

```text
python -m pip download --only-binary=:all: --dest wheel-check -r requirements.txt
```

下载和打包命令必须分别在三个目标平台执行，让 pip 选择对应操作系统、CPU、Python 和
glibc 的二进制包。固定 Python 包版本不表示二进制文件可以跨平台复制，完整应用仍需在
Windows、macOS 和信创 Linux 分别验收。

标准安装仍会按平台安装 `cryptography`以支持 PDF 加密解密。便携安装会
跳过该原生扩展，由 `cryptography_compat.py` 提供 pdfminer 所需的最小 AES 接口。
这不是通用 `cryptography` 替代品，也不应用于文档解析以外的密码学业务。

## 3. 配置

配置文件位于 `config/parser_config.json`：

```json
{
  "parse_timeout_seconds": 300,
  "recovery": {
    "enabled": true,
    "max_repair_attempts": 1
  },
  "logging": {
    "enabled": false,
    "directory": "logs",
    "level": "INFO",
    "retention_days": 30
  }
}
```

- `parse_timeout_seconds`：首次解析、诊断、修复和重试共用的总时间预算；每次重试只获得剩余时间。
- `recovery.enabled`：是否在解析失败后尝试诊断和修复，默认 `true`。
- `recovery.max_repair_attempts`：是否允许执行一次修复，默认 `1`，范围 `0～1`。`0` 表示只诊断、不修复；`enabled=false` 完全旁路恢复组件。
- `logging`：为兼容旧配置保留；当前日志统一由 `print` 输出，不写文件。

旧配置如果只有 `parse_timeout_seconds` 也可以继续使用，此时默认启用恢复、不写日志。
恢复配置采用严格校验，不接受拼错的字段、字符串形式的数字或超过上限的重试次数。
配置中只保留上述两项；ZIP/XML 大小等安全限制改为 `recovery/office.py` 内部常量，
业务侧无需配置。若使用首版六字段配置，请移除其余四项，避免严格校验报错。

## 4. 命令行调用

```powershell
python -m document_parser --input "D:\文档\输入文件.docx" --output ".\outputs"
```

默认使用源文件主名称生成 `.md`。也可以指定输出名：

```powershell
python -m document_parser --input "D:\文档\输入文件.docx" --output ".\outputs" --output-filename "result.md"
```

可以只为本次调用覆盖 Recovery 开关；不填写时继续使用配置文件：

```powershell
python -m document_parser --input "D:\文档\输入文件.docx" --output ".\outputs" --recovery-enabled false
```

终端会输出一行 JSON 摘要。退出码 `0` 表示成功，其他退出码表示不同错误。
摘要中的 `warnings` 是字符串数组；空数组表示未发生降级。当 pdfplumber、
Pillow 或 pypdfium2 等 PDF 链路报错但 pdfminer 回退成功时，`status` 仍为
`success`，具体降级原因和可能丢失的内容会写入 `warnings`。

## 5. Python 调用

```python
from document_parser import ExecutionStatus, parse_document

result = parse_document(
    r"D:\文档\输入文件.docx",
    r".\outputs",
    recovery_enabled=False,  # True/False 覆盖本次调用；None 沿用配置文件
)

if result.status is ExecutionStatus.SUCCESS:
    print(result.output_path)
else:
    print(result.status, result.message)

# 成功但发生兼容层接管、PDF 回退或文档修复时会返回警告。
for warning in result.warnings:
    print("WARNING:", warning)

# 无论日志是否开启，恢复报告都可以通过接口查看。
if result.recovery is not None:
    print(result.recovery.model_dump(mode="json"))
```

调用过程为：

```text
document_parser/__main__.py 或公开 Python API
  → app/cli.py（仅命令行调用）
  → app/run.py（校验、运行日志和结果写入）
  → engine/gateway.py（检查格式并选择解析器）
  → recovery/handler.py（包裹原解析调用；仅失败后检查和修复）
  → parsers/markitdown.py（跨平台兼容层、MarkItDown 转换和 PDF 回退）
```

## 6. 运行日志

运行日志已统一改为 `print(message)` 输出，不创建日志文件，也不再依赖
`concurrent-log-handler`。为兼容旧配置，`logging` 节点和原日志函数签名仍保留，
但 `directory`、`level`和 `retention_days` 不再控制文件写入。

## 7. 状态说明

| status | 说明 |
|---|---|
| `success` | 成功 |
| `configuration_error` | 配置错误 |
| `invalid_input` | 输入或输出参数错误 |
| `unsupported_format` | 不支持的格式 |
| `dependency_error` | 依赖缺失 |
| `timeout` | 解析超时 |
| `parse_error` | 解析失败 |
| `output_error` | 输出失败 |
| `internal_error` | 未分类内部错误 |

## 8. 交付检查

交付目录不包含开发用 `scripts/`、`tests/` 或 `examples/`。本版本的真实文件抽测结果、
依赖验证和恢复专项测试记录在 `CHANGELOG_20260914.md`；打包流水线应继续在每个目标
操作系统分别执行依赖导入和端到端验收。

## 9. 支持格式

`.pdf`、`.docx`、`.pptx`、`.xlsx`、`.xls`、`.md`、`.txt`、`.html`、
`.csv`、`.json`、`.xml`、`.zip`、`.epub`。

不支持旧版 `.doc`、`.ppt`，不调用 LibreOffice、Word 或 PowerPoint。

## 10. 文档异常恢复与返回协议

### 10.1 行为与边界

```text
配置关闭或无该格式策略 → 直接调用原解析器，recovery=null
存在该格式策略 → 首次调用原解析器 ──成功──→ 正常返回，recovery=null
                         ↓ 失败
                  异常分类和按需检查
                         ↓ 匹配策略
                  生成发生变化的内存副本
                         ↓ 验证通过
                  使用同一解析器重试一次
```

当前提供两类有限修复：

- DOCX 缺失图片引用：包括 `NULL`、`../NULL`、空目标、不存在的图片文件，以及
  图片节点引用不存在的关系 ID。同时移除失效图片节点和对应关系，不仅修改 `.rels`；
  保留同段文字、有效图片、表格和其他未修改资源。
- DOCX、PPTX、XLSX 的 ZIP 尾记录截断：仅当中央目录完整、尾部已保留 16～21 字节且
  所有已保留字节都能与严格反推的 EOCD 记录逐字节匹配时，补全缺失尾字节。

Markdown 跳过已缺失图片，**不插入占位提示**。成功仍返回 `status=success` 和
`message=解析成功`；成功不代表缺失图片内容已经找回，内容损失通过 `recovery.message`
说明。`ParsedDocument`、provenance 和 Markdown 不重复加入恢复报告。

所有修改仅作用于解析用副本；原始文件名、类型和选项保留，用户文件不变。
副本继续通过原 MarkItDown 适配器的临时文件机制解析，完成或失败后清理。

无法安全隔离的组合图片、文本框、混合内容对象不修复；不会删除整段正文或核心部件
来换取解析成功。除上述可严格验证的尾部截断外，ZIP/XML 损坏、核心部件缺失、加密、
安全限制等只诊断并透传原始解析错误。XLS 和 PDF 没有 Office 修复策略；PDF 的解析器
兼容回退属于独立链路，不由 recovery 自动修正文档。

恢复检查不联网、不读取外部关系指向的本地资源、不调用 Office、不解压到原文档目录。
合法的包内 `../` 会按关系所属部件解析，外部关系不会被当作包内缺失资源删除。
拒绝越出包根目录、重复 ZIP 条目、符号链接、DTD/外部实体和超出内部限额的包。

时间预算在阶段切换和分块读取/写入时检查，解析子进程由现有超时机制终止。
检查与 XML 操作受大小限额及阶段预算约束，不是独立进程的硬实时隔离。
内部安全限制保持为：10,000 个 ZIP 条目、累计解压 512 MiB、单条目 64 MiB、单 XML 16 MiB。
这些限制仅保护恢复阶段，不替代原解析器对不可信文档的完整安全沙箱。

### 10.2 recovery 字段

`ParseExecutionResult` 和 CLI JSON 摘要中的 `recovery` 只保留 **5 个扁平字段**。
首次解析成功、恢复关闭、没有对应格式修复策略，或输入/格式在解析前被拒绝时为 `null`。
进入恢复诊断后，无论策略是否适用、最终是否成功，都返回这五项。

| 字段 | 说明 |
|---|---|
| `recovered` | 是否经过修复并重试解析成功 |
| `repair_attempts` | 实际执行修复的次数；没有执行策略时为 0 |
| `error_category` | 触发恢复的首次错误类别，不会被重试后的错误覆盖 |
| `strategy` | 最后执行的策略名称；未执行策略时为 `null` |
| `message` | 恢复结果摘要，成功时说明跳过的图片，失败时说明最终原因 |

成功示例（省略原有文件、正文和耗时字段）：

```json
{
  "status": "success",
  "message": "解析成功",
  "recovery": {
    "recovered": true,
    "repair_attempts": 1,
    "error_category": "resource_missing",
    "strategy": "docx_relationship_repair",
    "message": "恢复解析成功；源文档中 1 处图片资源缺失，解析时已跳过，无法恢复图片内容"
  }
}
```

无法修复示例：

```json
{
  "status": "parse_error",
  "message": "MarkItDown 转换失败（退出码 21）：<原始解析器错误>",
  "recovery": {
    "recovered": false,
    "repair_attempts": 0,
    "error_category": "structure_damaged",
    "strategy": null,
    "message": "恢复未成功；文档压缩包、XML 或核心部件结构损坏；终止原因：invalid_package"
  }
}
```

`error_category` 的取值为 `structure_damaged`、`resource_missing`、`encrypted`、
`unsupported_format`、`dependency_missing`、`parser_compatibility`、`timeout`、
`resource_exhausted`、`security_limit`、`unknown`。

如果首次缺图、修复后又遇到解析器兼容问题，`error_category` 仍是 `resource_missing`，
最终不兼容原因体现在 `recovery.message` 和顶层错误字段中。输出文件写入失败时，
`recovered` 仍描述文档转换阶段的恢复结果，整个请求以顶层 `status` 为准。

报告不包含原始异常、绝对路径或文档正文。详细的策略执行记录、修改数量、包内部件和
关系 ID 留在内部记录中，启用日志后写入日志；日志关闭不影响五项摘要的返回。
正常成功状态、错误状态和 CLI 退出码不变，Markdown 不插入恢复提示。

首版报告中的 `initial_error`、`final_error`、`actions`、`content_modified`、`warnings`、
`stop_reason` 不再作为接口子字段输出。已有调用方应改读上述五项，详细定位时开启日志。

直接使用低层 Gateway 时仍返回原有 `ParsedDocument`，回调收到内部过程记录，
可调用 `to_report()` 得到与高层接口相同的精简报告：

```python
from pathlib import Path
from document_parser import DocumentParserGateway

reports = []
gateway = DocumentParserGateway()
document = gateway.parse_file(
    Path(r"D:\文档\输入文件.docx"),
    timeout_seconds=300,
    on_recovery=lambda trace: reports.append(trace.to_report()),
)
# 恢复失败时，异常抛出前也会调用回调；正常文件不会调用。
```

### 10.3 模块与扩展策略

`recovery/` 包含一个轻量协议文件和三个实现文件，以及仅含模块说明的 `__init__.py`：

| 文件 | 职责 |
|---|---|
| `model.py` | 两项配置、五项公开报告、内部记录和时间预算 |
| `base.py` | 不依赖具体格式的 recovery 和修复策略协议 |
| `handler.py` | 异常分类、策略注册器、恢复和重试调度 |
| `office.py` | Office 包检查、路径/XML 工具、OOXML 尾部截断和 DOCX 图片关系修复 |

异常分类器合并进调度模块，检查器和修复策略共用的工具合并进 Office 模块。
保留安全检查、验证和有限重试，避免简化文件结构时降低修复安全性。
内部数据、配置和公开报告均使用标准库 dataclass，并保留严格手工校验。

新增策略实现 `strategy_id`、`supported_extensions`、`supports(context)` 和
`repair(context)`，返回
`RepairResult(content, action, warnings)`。不能修改原请求，不直接调用解析器，
不得在记录中放入原始异常或正文；执行过程中检查 `context.deadline.remaining()`。
注册顺序即优先级，同名策略不能重复注册，同一个策略一次请求中最多执行一次。

Gateway 仅在注册表声明支持当前扩展名时调用 recovery。调用方也可以通过公开的
`RecoveryHandler` 协议注入自定义组件；未注入时由配置决定使用默认 OOXML recovery
还是直接调用解析器。恢复报告回调属于旁路能力，回调异常不会改变解析结果。

```python
from document_parser import DocumentParserGateway
from document_parser.recovery.handler import DocumentRecoveryHandler, RepairStrategyRegistry
from document_parser.recovery.office import DocxRelationshipRepairStrategy

registry = RepairStrategyRegistry([DocxRelationshipRepairStrategy()])
# registry.register(MyRepairStrategy())
gateway = DocumentParserGateway(
    recovery_handler=DocumentRecoveryHandler(registry=registry),
)
```

应用默认策略在 `DocumentRecoveryHandler` 的默认注册器中注册；新增错误识别规则集中
维护在 `handler.py` 的 `ParseErrorClassifier` 中，不在具体解析器里增加字符串判断。

## 11. 测试与优化记录

### 11.1 验收命令

交付目录已删除开发用 `scripts/`、`tests/` 和 `examples/`。2026-09-15 使用外部基准库
固定随机种子抽取 40 篇真实文档进行端到端验收，结果见本版本变更清单；输出写入独立
验收目录，不覆盖源文档。另对真实 DOCX 人工截去 6 个尾字节，验证恢复、警告返回和
Markdown 输出的完整链路。

### 11.2 2026-08-31：新增文档异常恢复与诊断

- 从 `document_parser_20260819` 完整复制为同级 `document_parser_20260831`，只修改新目录。
- 三份故障文件 ZIP 校验正常，但图片关系指向不存在的 `../NULL`：端侧运行时安全引擎
  文档为 `rId20`，Token 用量概览 V2.0 管理端为 `rId7`，V2.1 为 `rId14`。
- 原错误为 `DocxConverter` 读取 `word/../NULL` 时触发 `KeyError`，前面的 ffmpeg
  警告不是本次失败原因。
- 新增外围恢复模块和首个 DOCX 图片关系修复策略；原 MarkItDown 适配器文件保持不变。
- 成功响应新增 `recovery` 诊断字段，正常文件为 `null`；恢复失败通过原错误字段及
  `recovery` 共同定位，状态枚举和 CLI 退出码保持兼容。
- 修复成功跳过缺失图片，不加占位提示，通过报告说明内容缺失；原始文件及旧项目不修改。
- 日志继续默认关闭；开启后写恢复摘要，关闭时仍返回接口报告。
- 新增可配置的有限重试、共用时间预算、受限 ZIP/XML 检查和回归测试。

本次交付验收结果：

- 在 Python 3.13、MarkItDown 0.1.6、lxml 6.0.4 环境执行完整测试集，33 项测试全部通过。
- 三份故障 DOCX 均恢复成功，每份移除 1 处失效图片和 1 条关系；两份正常 DOCX、
  PDF 及 Markdown 解析成功，正常文档的 `recovery` 为 `null`。
- 原有 `examples/check_cases.py` 全部通过，包括可选日志依赖已安装时的多进程日志检查。
- 已核对旧项目 72 个文件的 SHA-256 与复制前一致；新旧 MarkItDown 适配器文件一致；
  复制的示例文档、示例输出和历史日志未被测试修改。
- 新增代码通过 Python 3.10 语法兼容检查；实际运行验收使用 Python 3.13。

### 11.3 2026-08-31：精简恢复配置、报告和模块

- 配置 `recovery` 从六项精简为 `enabled`、`max_repair_attempts` 两项，安全限额改为内部常量。
- 接口 `recovery` 精简为五项扁平字段：`recovered`、`repair_attempts`、`error_category`、
  `strategy`、`message`；首次错误类别保留，最终原因和内容损失写入说明。
- 详细策略记录及引用位置不再输出到接口，保留在内部并在日志开启时记录。
- 五个实现文件合并为三个：`model.py`、`handler.py`、`office.py`，移除原独立的
  `classifier.py`、`preprocessor.py`、`strategies.py`，扩展策略请使用第 10.3 节的新导入路径。
- 移除对内部记录的公开导出及多余数据模型。（2026-09-14 后已全部改为 dataclass。）
- 所有模块、类和函数补充中文说明，并按现有项目风格注释关键步骤和安全边界。
- 保持原 MarkItDown 适配器、原始文档、旧项目不变；日志仍默认关闭。
- 本次精简后完整测试集 34 项全部通过，原有交付检查全部通过；三份故障 DOCX
  仍恢复成功，两份正常 DOCX、PDF、Markdown 解析保持正常。已再次核对旧项目 72 个
  文件及 MarkItDown 适配器哈希不变，并检查所有恢复模块的类、函数均有中文说明。

### 11.4 2026-08-31：固定 Windows / macOS 共用的 lxml 版本

- 查明 lxml 不仅由 recovery 使用，也是现有 MarkItDown DOCX 和 PPTX 解析链路的依赖；
  单独改写 recovery 无法消除完整服务的该项依赖。
- 将 `lxml>=5,<7` 改为 `lxml==6.0.4`，保留现有解析与安全检查实现。
- 核对 PyPI 发布文件，并以 CPython 3.13 验证 Windows x64、Mac Intel、Mac Apple
  Silicon 三种目标的预编译包下载；补充只使用 wheel 的安装方式及软件源注意事项。
- 只调整新版本的依赖清单和说明文档，不修改旧项目、原始文档或解析器代码。

### 11.5 2026-09-14：跨平台依赖优化

- 所有 Pydantic 模型改为标准库 dataclass，保留严格校验、`model_dump()` 和
  `model_copy()` 兼容接口，不再需要验证 `pydantic-core` wheel。
- 新增 `magika_compat.py` 和 `cryptography_compat.py`，在真实原生依赖不可用时自动接管。
- PDF 的 pdfplumber/Pillow/PDFium/MarkItDown 链路失败时，回退到 `pdfminer.six`
  提取文本；回退不保证复杂排版和图片保真。
- `lxml` 改为按需导入；NumPy 和 Pillow 分别固定为 `2.2.6` 和 `11.3.0`。
- 日志改为 `print`，移除多进程日志依赖；新增便携安装和环境预检脚本。

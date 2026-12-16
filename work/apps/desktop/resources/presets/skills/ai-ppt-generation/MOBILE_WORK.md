# Mobile Work（mobile-coder）安装与执行

本包是 **ai-ppt-generation** 的可移植技能包，供 **Mobile Work / mobile-coder** 加载：Agent 读 `SKILL.md`，用 `scripts/` 生成 SVG 并导出可编辑 PPTX。

## 安装位置（任选其一）

| 范围 | 路径 |
|------|------|
| 项目级（推荐） | `<项目>/.mobile-coder/skills/ai-ppt-generation/` |
| 全局 | `~/.config/mobile-coder/skills/ai-ppt-generation/` |
| 兼容 | `~/.claude/skills/ai-ppt-generation/` 或 `<项目>/.claude/skills/ai-ppt-generation/` |

步骤：

1. 解压 `ai-ppt-generation-mobile-work.zip`
2. 将其中的 `ai-ppt-generation/` 文件夹整体拷到上表目录（保证存在 `…/ai-ppt-generation/SKILL.md`，且文件夹名与 `SKILL.md` 的 `name` 一致）
3. 重启 Mobile Work / 刷新技能列表；对话中可用 `/ai-ppt-generation` 或自然语言触发

也可在设置 → **技能 → 安装技能** 导入本地 zip（若客户端支持本地包）。

> 说明：技能规范要求文件夹名与 `SKILL.md` 顶部 YAML 的 `name` 同为 kebab-case（`ai-ppt-generation`）。

## 环境依赖

### ⚠ Python / pip 必须同一解释器（Hard · 别绕弯）

Mobile Work 里常见陷阱：

| 命令 | 实际指向（常见） |
|------|------------------|
| `python` | **Mobile Work 内置** Python（如 3.13） |
| `pip` / 系统 `pip` | **另一套**系统 Python（如 3.10） |

用错一边会出现：`pip install httpx` 成功，但 `python …/parse_all` 仍报 `No module named httpx`。

**硬规则**：装依赖、跑脚本，始终用**同一条** `python`（先 `python -c "import sys; print(sys.executable)"` 确认路径）。

```bash
# ✅ 正确（装到当前 python 上）
python -m pip install -r requirements.txt
python -m pip install httpx

# ❌ 错误（常装到系统 3.10，MW 的 3.13 仍缺包）
pip install httpx
pip install -r requirements.txt
```

缺 `httpx`（联网抓取 / PDF 下载）时，直接：

```bash
python -m pip install httpx
# 或整包：
python -m pip install -r <skill>/requirements.txt
```

建议每次 Python 调用前设置：

```bash
# Windows PowerShell
$env:PYTHONIOENCODING = "utf-8"
# Git Bash / macOS / Linux
export PYTHONIOENCODING=utf-8
```

图片图意：公众版用宿主 **Read** 直接看 `images/*`（模型自带多模态）；`parse_all` / `ensure_img_desc` 只写文件名+尺寸 stub，不调任何 VL 网关，也不需要 `JUZHI_*` / `QWEN_VL_*`。

**禁止**因宿主不能看图而询问用户图片内容：一律读 `img_desc.json` / `IMAGE_DESC_BLOCK` 继续写大纲。

### 改 outline.json：勿用编辑器局部替换

若出现 `Could not find oldString in the file…`：说明 StrReplace 因空白/换行对不上。对大纲 **不要**局部字符串替换——用整文件覆盖，或：

```bash
python <skill>/scripts/patch_outline.py --project <project> --page 3 --merge-file page3.json
```

详见 `SKILL.md`「改 outline.json：禁止精确字符串替换」。

### 宿主工具失败：一次绕行（禁空转）

| 失败 | 立刻换（勿重试） |
|------|------------------|
| 宿主浏览器工具 404 / 失败 | `parse_all` URL/HTML，或 `ingest_source --text`；两项目共用拷 `source.txt` |
| Write aborted | `write_utf8.py --b64-file`，或 `parse_all` / `ingest_source` |
| outline `oldString` 找不到 | `patch_outline.py` / 整文件 Write |
| 多国内 URL 串行慢 | `fetch_urls.py --urls "…,…"`（≤4，并行；勿为并行多开） |
| `parse_all` / `ingest_source` 非零退出 | 不是工具坏了——解析契约报「全部来源失败/零产出」（stdout JSON `failed_sources` 列明细）：换源或补材料；`partial=true` 时好源已保留，继续即可 |

原则：失败按上表换既定路径，不重试同一工具、不新开浏览器、不重复盘图/装饰生图、不二次 convert、**不新写解析/拼接脚本**。
**效果绝对优先**：绕行只换工具，不得少写大纲字段、跳过 validate、降 dense 或留空配图。见 `SKILL.md`「宿主工具失败：一次绕行」与「速度」。

### 联网补全：优先国内站点

Agent 执行本技能时使用 `mobilework_search`，**优先国内来源**，禁止 Google；同一会话逐条搜索，读完结果再发下一条。已有 2–4 个真实国内 URL 可用 `scripts/fetch_urls.py` 并行抓取正文写入 `search_results.txt`，不得用脚本或浏览器绕过搜索失败或日期限制。搜索参数、失败处理和完整站点表见 `references/from-source.md`「搜索调用规则」与「优先国内站点」，优先于上文通用工具失败绕行。

**路径一律用正斜杠**（`D:/project/...`）。写中文 JSON/SVG：**禁止** PowerShell 管道与 `python -c` 塞正文；用编辑器 Write，或 `write_utf8.py --b64` / `--b64-file`。弯引号 `“”` 合法，**不要**改成 `\u201c` 转义。

## 引擎侧最小调用

技能根目录记为 `<skill>`（含 `SKILL.md` 的那一层）。

```bash
python <skill>/scripts/postprocess.py --action init_project --project <project> --template <cmit|simple|tech|beta|cmext|cmint>
python <skill>/scripts/parse_all.py --input "<sources>" --output <project>
# …写 outline.json / layout …
python <skill>/scripts/assemble_html_deck.py --project <project> --template <template> --mode quality
python <skill>/scripts/handoff_pack.py --project <project> --dest <交付目录>
```

完整流程与硬约束见 `SKILL.md`（含「convert 失败 / 空壳」与「速度 · 效果绝对优先」）；视觉质量见 `references/visual-quality.md`。

## 包内包含 / 不包含

| 包含 | 不包含 |
|------|--------|
| `SKILL.md` + `references/` + `planning.md` | `examples/**/exports`、`svg_output` |
| `scripts/`（含 `html2pptx/`；`svg_to_pptx` 已删除） | 模板镜像目录（运行不需要） |
| `themes/` `templates/` `recipes/` `assets/` | `__pycache__`、生成的 `.pptx`、样例工程 |

## 打包事项

| 项 | 口径 |
|----|------|
| **版本号** | 根目录 `VERSION`（当前 **1.0**）；zip 名带 `-v1.0`；升版改 `VERSION` 或 `--version 1.1` |
| **默认包** | `python scripts/pack_mobile_work.py` → `dist/ai-ppt-generation-mobile-work-v1.0.zip` |
| **分支 + 时间戳（推荐）** | `dist/branches/<branch-slug>/<yyyyMMdd-HHmmss>/ai-ppt-generation-mobile-work-v1.0.zip` —— **每次新建日期时间文件夹**，旧包保留不覆盖 |
| **branch-slug** | 分支名 `/` → `-`（如 `feature/f25-enrichment-migration` → `feature-f25-enrichment-migration`） |
| **换名包（引擎同名冲突）** | `--skill-name ai-ppt-generation-v2 --version 2.0`：zip 根目录名 = `SKILL.md` 的 `name`（仅 `a-z0-9-`，**禁止点号**）；包版本用 `--version`，勿写进 name |
| **旁路说明** | 时间戳目录内可放旁路 `PACK_INFO.txt`；zip 内含 `version=v1.0`；`dist/` 已 gitignore |
| **授权** | 仅用户明确要求后才 pack；结论文写清**完整路径** |

```bash
# 默认（读 VERSION → v1.0）
python scripts/pack_mobile_work.py

# 分支包 + 日期时间层（推荐 · 保留历史包）
# PowerShell: $ts = Get-Date -Format "yyyyMMdd-HHmmss"
python scripts/pack_mobile_work.py \
 --output dist/branches/feature-f25-enrichment-migration/$ts/ai-ppt-generation-mobile-work-v1.0.zip

# 引擎无法加载同名 skill 时：名后加版本后缀（name 无点号；仓库 SKILL.md 可仍为 ai-ppt-generation）
python scripts/pack_mobile_work.py --skill-name ai-ppt-generation-v2 --version 2.0 \
 --output dist/branches/feature-f31-aggressive-open-source-migration/$ts/ai-ppt-generation-v2-mobile-work-v2.0.zip

# 升版示例
python scripts/pack_mobile_work.py --version 1.1
```

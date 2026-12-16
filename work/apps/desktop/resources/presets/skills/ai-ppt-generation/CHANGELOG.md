## v2.0.8 — 2026-11-05（壳层完整性门禁分级 + content.css 前置落盘 + 渐变 token 误报修复）

修复 2026-11-05 两个用户现场（政企版任务 10:36 / 数据同步任务 09:37）暴露的质量档门禁缺陷。全部改动限于门禁校验路径，**不触及渲染/导出代码，生成效果不变**。

### 壳层完整性分级门禁（内容页 Hard）

- `slide_shell_errors`：质量档 `c*.html` 缺 `.slide` 壳或 `#slot` 槽容器 → Hard 拦截。裸槽内片段此前可静默通过几何审计，导致壳层页题/页码/样式全丢（09:37 现场根因）。
- `content_css_tokens()` + `slide_css_usage_errors()`（取代原 `slide_css_link_hint` 一刀切软提示）：从技能自带 `html/chrome/content.css` 动态解析令牌类清单（单一事实源）。页面**用了令牌类**（`.card-white`/`.icon-seat` 等）却既未链 css 也未内联定义 → Hard（样式必然丢失，如 09:37 现场 c01/c02 的 `icon-seat`）；令牌已全部内联定义 → QA 提示；只用结构类（`.slide`/`.slide-header`/`.title`/`.page-no`，由组装器注入保证）→ 静默通过。旧版对自足页也发提示，每页一条纯噪音。

### 写页期 `chrome/content.css` 前置落盘

- `ensure_chrome_css_for_check`：壳模板都链 `../chrome/content.css`，但该文件原先只在最终 `assemble()` 才拷贝——写页期 `--check-only` 的 slide-audit 以 `file:///` 渲染页面，css 404 被浏览器静默降级，单页体检全程跑在无样式几何上（10:36 现场 c01 溢出自愈盲改的根因）。现 check-only + 质量档在 `validate()` 前幂等落盘（缺了才拷，不覆盖工程内已有内容；全量 assemble 仍强制刷新）。

### 渐变 token 误报修复（QA 噪音消除）

- `_bg_is_gradient()` + `gradient_css_vars()`：从 `content.css` 动态解析值含渐变的 CSS 变量。`bottom_band_errors`（底带 mist 渐变）与 `solid_white_card_errors`（主卡纯白底）此前只认 `linear-gradient` 字面量，页面写 `var(--gradient-light)`（**正确且更优的 token 写法**）被误判：10:36 现场 9 页底带全部误报「不是 mist 渐变」。修后真实页面回放 9 → 0，主卡误报 6 → 5（剩余为真 `#FFFFFF` 白卡）。
- `_nearest_ladder_size()`：阶梯外字号提示附最近合法值（`19px 不在阶梯内（改 18 或 20）`），写手一次改对；质量档/快速档生效。

### outline.md 派生补全

- `outline_revision.py::publish_legacy_outline` 发布大纲时同步 `write_derived_outline_md`，`assemble` 硬闸所需的 `.temp/outline.md` 自动生成，不再依赖手工补写。

### 回归测试

- `test_slide_shell_and_title_style.py` 覆盖上述全部行为（壳门禁/分级 css 检查/outline 派生/css 前置落盘/渐变 token/字号建议值），双运行时池环境实测 ALL PASS；既有套件失败集合与基线一致（`shell_geometry.json` 模板枚举不含 cmit/simple 的历史遗留，非本批引入）。
- 真实任务回放验证：两份现场工程的产物 HTML 逐页复检，误报清零、真违规保留。

## v2.0.7 — 2026-11-04（快速档 style_recipe 发布期硬门 + Todo 单条推进契约 + 死文件清理）

修复 2026-11-03 用户现场：快速档大纲把模板 id `report` 写进 `style_recipe`，`save_outline` 放行、`assemble` 快速失败，模型定位+修复耗掉一个回合后任务被中止（总耗时 88 分钟中约 73 分钟为中止-重启间隙）。全部改动限于提示词与门校验路径，**不触及渲染/导出代码，生成效果不变**。

### 快速档 style_recipe 发布期硬门

- `_precheck_outline`（`save_outline.py`）：`fast=True` 时校验 `style_recipe` ∈ `Sharp|Soft|Rounded|Pill`，非法值/模板 id/缺失在**大纲发布**这一步就拦，不再拖到 assemble 才炸；报错带现场值与修法。只拦 fast：质量档大纲允许带 `style_recipe` 文本作配色备注（`resolve_mode` 历史误判事故），碰 quality 是回归。
- cheat 文件（`_outline_cheat.txt`）头新增枚举约束行：`style_recipe 只能取 Sharp|Soft|Rounded|Pill 之一；biz/report/tech 是模板 id 禁止写进本字段`。
- `SKILL.md` 快速档第 1 步内联同样约束。
- `assemble_html_deck.py` 报错升级：从「必须是四值之一」升级为带现场值 + 指认模板 id（权威词表 `user_constraints.TEMPLATE_IDS`）+ 给出重跑命令的可执行错误；`RECIPES` 收口到 `fast_recipe.py` 单一来源（带 `sys.path` 防御，与 `stamp_fast` 同款）。
- 回归测试：新增 `test_style_recipe_gate.py`（7 用例：合法值过/模板 id 拒/非法值拒/缺失拒/质量档不误杀/RECIPES 双处一致/四值正确），`test_outline_write_gate.py` 扩 cheat 断言；端到端复现验证 `save_outline` 发布期拦截生效。

### Todo 单条推进契约（快速档）

- 修正技能脚本侧 3 处「双 in_progress」指令（2026-11-03 现场 msg19 的直接源头）：`save_outline.py` 常规路径与 `--no-render` 路径的快速分支 `Todo3/4 in_progress` → `Todo3 in_progress、Todo4 pending`；`patch_outline.py` 快速路径 `Todo3/5 in_progress` → `Todo3 in_progress`。
- `SKILL.md` Todo 段补契约：快速档任意时刻最多一条 `in_progress`（质量档写页期 3、4 可并行推进，以脚本 `todos=` 为准）；TodoWrite 是整板重写，技能加载前的外部任务不进板；中断续跑按盘上产物对齐回填，禁止凭对话记忆补勾。

### 死文件清理（全仓引用审计后删除，零行为影响）

- 删除零引用死文件：`reference/managed-outline-protocol.md`（含空目录 `reference/`）、`templates/` 下 5 个旧六模板说明（`beta/cmint/cmext/cmit/simple.md`）及 `templates/cmit/example.svg`（保留在售 `tech.md`）、`scripts/vl_skill_config.example.json`（云端 VL 配置随 2.0.5 公众版裁撤，example 无消费方）、`scripts/rename_project_dir.ps1`（`references/strategy.md` 提及处同步删除）、`images/portrait_a~d.png` 4 个示例人像（含空目录 `images/`）、`scripts/export_html_pptx.py`（零调用方的 CLI 壳）。`scripts/export_pptx.py` 为设计内退役壳（旧命令调用返回 2 并指向 assemble），保留。
- 清理运行垃圾：`scripts/__pycache__/`、`scripts/html2pptx/__pycache__/`（打包器本就排除）、`_tmp_fill_edge_keep/`（测试泄漏夹具），约 6.1MB。
- 文档对齐现实：`SPEC.md` 模板矩阵从六模板（cmit/simple/beta/cmext/cmint）收敛为 `biz/report/tech + custom`（对照 `themes/shell_geometry.json` 实际键集），删除 `simple` 专属槽顶 160 残留与 `assets/_css` 溯源列（该目录零运行时消费方，SVG 时代遗留）。
- 审计中证伪的嫌疑项保留：`html/modes/feature-rows|hero-overlay|kpi-split-band.html`（`content-design-prompt.md` 质量档写页粘贴参照）、`assets/_chrome/` 与 `assets/vendor/lucide.min.js`（运行期读取）、`gate_waves.py`（3 处 import）、`custom_style.py` + `themes/custom.json`（`html-delivery-spec.md` §8 明文「代码不删」）。

## v2.0.6 — 2026-11-02（澄清一轮三题 + 模板话术去内部映射）

- **澄清一轮三题（Hard）**：Step 0 改为**一次 `question` 弹框依次含全部仍缺题**（交付形态 → 三模板 → 制作方式），废止「第一轮 / 第二轮 A / 第二轮 B」分轮弹框；交付形态已明确为网页时第三题（制作方式）不弹、题单不得出现快/质字样（原互斥规则不变）。同步 `SKILL.md`、`docs/html-delivery-spec.md` §2.1/§10/§14.1、`references/html/gen-workflow.md`、`references/from-source.md`。
- **模板话术去内部映射**：对用户选项说明删去「套用 cmint/simple/tech 内容几何」，改为外观观感描述（亮蓝主色/留白聚焦/雾感科技风）；「套用壳」改为「内部壳」对照表，仅 Agent 内部使用（`SKILL.md`、`from-source.md`）。
- **元数据同步**：`VERSION` → 2.0.6；`presets/manifest.json` aippt 条目 version → 2.0.6、description 修正为「3 个预设模板 … 可编辑 PPTX 或网页演示」（原「6 个预设模板 … SVG→可编辑 PPTX」为白牌前三模板口径残留）；`html-delivery-spec.md` 文档版本号对齐 2.0.6。

## v2.0.5 — 2026-10-31（公众版回移植：出片硬闸 + 终端契约 + 质量/延迟闸）

从 develop 的 `feature/aippt-2.0.2-to-develop`（2.0.5）向公众版回移植**模板无关**的闸门与契约策略；**严格保留公众版三模板（biz/report/tech）定制与宿主读图生图**（宿主 `Read` / `ImageGen`，不调用云端密钥拉取的 VL 模型，不引入 `vl_config.py` / `fetch_vl_config.py`）。

### 回移植的策略（模板无关）

- **出片硬闸**：`assemble_html_deck.py::main()` 接 `deliverables_exist` + `reassemble_allowed`（`AIPPT_REASSEMBLE=1` 旁路）；已有可打开成稿即禁二次 assemble。
- **统一出片终端契约**：`print_delivered()`（`DELIVERABLE:` + `ACT=DELIVERED` + `TODO_HINT`）封死出片后回改 HTML / 二次 assemble（Issue 1）。
- **交付前硬闸**：`run_quality_audit_autofix` + `audit_blockers` + `write_qa_issues(blocked=…)`；改页类 error（出画布/裁切/溢出 >6px）挡交付件登记，`AIPPT_ACCEPT_HARD_DELIVERY=1` 显式放行。
- **缺页交付标注**：`partial_delivery_note` / `mark_partial_pptx`（`_draft` 后缀）+ `write_deliverables(partial=…)`，避免半本被当成完整成稿。
- **时间盒**：`print_timebox_status` / `pipeline_state.timebox_*` 外显 + `WRITE_NEW_PAGE=FORBIDDEN`。
- **写页期本页体检**：`audit_newest_page`（`--check-only` 只查刚写完一页，只读），`_quality_pages_ready` 页齐让位。
- **页齐强制交付**：`coverage_decision` / `pin_quality_full_assemble_next` 钉 `ACT=FULL_ASSEMBLE_NOW`。
- **密度/容量前置、版式多样性骨架闸、布局完整审计、溢出自愈**：`fast_outline_gate` / `variant_util` / `overflow_autofix` / `patch_page` / `slide-audit` 等（2.0.1–2.0.4 已有，随本次补齐装配）。

### 保持不变（公众版）

- 三模板 `biz|report|tech`（`user_constraints.TEMPLATE_IDS`、`themes/`、`shell_geometry`）。
- 宿主读图生图：`describe_images`（`can_vl()==False`）、`image_gen_config`（`can_image_gen()==False`），图意/配图提示用宿主 `Read` / `ImageGen`。
- `outputs/`、打包与安装路径等无关项不动。

## v2.0.0 — 2026-10-24（HTML 出片主路径 · 规格与策略收口）

壳层六模板 LibreOffice 像素对照已通过：25 页，两侧 dropped=0，40dpi 平均绝对差全部小于 8。最大仍是 simple 封面 5.58。 
**版本号固定 `2.0.0`**（`VERSION` / SKILL metadata / `PACK_INFO.txt`）；后续本线增量记在本条下，不另升版。

### 公众版壳层：panel 实底 + 封面精简 + 点亮同色胶囊（2026-10-28）

- **内容底**：不再复用旧六模板 `content.png`；用主题 `colors.panel`（封面浅色）实底。
- **封面**：去掉「专题汇报」、短横线、装饰圆；汇报人有真实姓名才写。
- **点亮/目录**：页底与标题胶囊同用 `panel`（biz/report/tech）；快速 CONTENTS 亦铺 panel。
- **内容框阶梯**：`content.css` + 换肤注入 `--deep/--main/--accent/--light`；KPI=`deep`，solid=`main→accent`，focus=`main→accent→light`。
- **tech**：内容页题 `left:48`。

### 策略同步安装副本（2026-10-28）
- **范围**：从本机已安装 i-ppt-generation v2.0.0 合入 timebox / 串行锁 / FULL_ASSEMBLE_NOW / disk_assemble_mode / 章序 Hard；默认模板 iz；保留三模板（biz|report|tech）与公众版视觉壳（panel / lit_toc / toc_disc）。
- **不覆盖**：postprocess 点亮目录精灵、	hemes/{biz,report,tech}、pptxgen/slim_chrome、image_gen_config auth 注入、host_runtime 独立路径解析。

### 碎片 HTML 包壳（对标 teleagent body 画布 · 2026-10-28）

- **根因**：质量写页只交 `<head>+绝对定位 div`（无 `body`/`#slot`）→ `ensure`/`skin` 底图与页题注入静默 no-op。
- **对标**：teleagent 强制 `body{margin:0;overflow:hidden;固定宽高}`；无单独「碎片包壳」脚本，本技能在组装前 `normalize_content_html_shell` 收口。
- **修法**：无 body/#slot 时包成 `html/body/#slot`（1280×720）再注入页题；skin 对无 `.slide` 仍可挂 body 底图 / `.bg` 兜底。

### 页齐强制交付门（对标 teleagent · 2026-10-28）

- **根因**：内容页 HTML 已齐，`_next_step` 仍停在开写 page_1；Agent 被 Soft/`DECK_SCOPE` 诱去空转，未跑全量 assemble。
- **修法**：`quality_html_coverage` / `should_force_quality_assemble` / `pin_quality_full_assemble_next` 收口到 `pipeline_state`；末页 `--check-only` PASS/PASS_SOFT 页够时钉 `ACT=FULL_ASSEMBLE_NOW` 并覆盖锚；`pipeline_run` 同钉 + `TIMEBOX_PHASE`；`.temp/timebox.md`（step0/boot/开写写入，压缩不重置）；Soft/`DECK_SCOPE` 降为 NOTE，不挡交付。

### 页题壳 / 章序 Hard / 白页拒交付（2026-10-28）

- **根因**：内容 HTML 缺 `.slide-header` → PPTX 无页题；`pages[].chapter` 回跳仍能发布（质量 `validate_draft` 跳过厚门）→ lit_toc 尾部空挂「第五/六章」；`#slot` 零高 + extract 直接 return → 曾出白页；页码缺引号、body 底图叠写。
- **修法**：`ensure_content_page_chrome` 强制 `content.css`+画布+页题；`validate_draft` 硬拦非连续 chapter / 「结束」作章；extract 零高仍下钻 absolute；内容页 `els==0` exit 2；页码引号与 body 底图幂等。

### 一会话一份工程 + mode 钉死 + ensure/API 禁纠结（2026-10-28）

- **根因**：用户选质量后，另一会话 `pipeline_boot` + 手填 `--mode fast` 发明快速档插队；`ensure_img_desc` 失败后仍 Read `img_desc`；LLM API 错后开「调研源码」回合。
- **mode 钉死**：`assemble` 要求盘上 `user_constraints.mode`；缺 mode / CLI 不一致 → exit 2（禁无 step0 发明 fast）。
- **串行加强**：`pipeline_boot` 与 `step0_commit` 同闸；未 `DELIVERABLE` 前禁第二份；SKILL/锚写死。
- **ensure**：失败一次落 `.temp/_ensure_img_desc_skip` → `ACT=SKIP_IMG_DESC_CONTINUE`；禁再 Read `img_desc` / read-image / 再跑 ensure。
- **LLM API**：同回合重试 1 次后继续写页；禁借机 rg/Read scripts。

### 质量空转 P0：续页 / 禁翻源码 / 串行（2026-10-28）

- **根因**：大纲后体感空窗 = Soft/`DECK_SCOPE` 当 Hard 返工 + 翻 `assemble_html_deck.py` + 并行快速档插队。
- **`--check-only`**：`PASS`/`PASS_SOFT` 统一 `ACT=CONTINUE_NEXT_PAGE`；写页期 `DECK_SCOPE` 改为续页（禁 save_outline），不再推「回改大纲」。
- **写页 Hard**：禁 Read/rg/Get-Content `skills/**/ai-ppt-generation/scripts/*.py`；锚与 SKILL 同步。
- **串行**：`step0_commit` 见同工作区在飞兄弟工程（`_aippt_active.lock` / 质量开写锚）→ exit 2；开写/step0 加锁，成稿 `write_deliverables` 释放。

### 出片后 Soft 假忙 + 挂图进版式（2026-10-27）

- **根因（磐舟）**：精确 10 页 Soft 在 assemble 仍记「计页=13」→ Agent patch→再 assemble；UI 假忙。流程/时间线/陈述抽屉不吃 `page.images` → detect_layout 全页 `images:0`。
- **修法**：assemble 快速计页对齐 ±3 不提示；`write_deliverables` 钉 NEXT=回报路径；已有 deliverables 时 `patch_outline` 禁二次 assemble。`pickLayoutMode`：已挂图且落在纯字抽屉 → 改 `左文右图`/`主视觉图`。pptxgen 空 slides 抽检不再误报缺封面。

### 质量空转 P0/P1 收口（2026-10-27）

- **P0-1 命名**：`mark_quality_pages_confirmed` / `pipeline_run` NEXT 统一 `layout/page_<N>.json` + `html_output/cNN.html`；禁止再推 `page_c01.json`。组装发现误名 → `LAYOUT_NAME` Hard + Rename ACT。
- **P0-2 计页钳制**：质量/网页 `validate_draft` 发布前跑 `user_constraint_errors`；超 `page_preset` **拒发布**，ACT=合并内容页后再 save，禁止进写页。
- **P1-4 鉴权同回合**：`ensure_img_desc` 缺凭证打印 `NEED_AUTH=1`；质量开写 NEXT 在有 `images/` 时前置同回合 `mobilework_auth_request`→ensure。
- **P0-3 + P2-7**：`_next_step` / SKILL 写明 ContextOverflow→新会话只读锚；`--check-only` 区分 `THIS_PAGE_HARD` / `MISSING_LATER_PAGE` / `DECK_SCOPE`（计页超档不再把本页 check 打成 FAIL_HARD）。

### 快速：挂图去纠结 + fail-open 放宽（2026-10-27）

- **根因**：快速 16 分钟实证里 assemble 仅数秒；大头是 `ensure_img_desc` 失败后两次 `read-image` + 反复改挂。
- **Hard NEXT**：禁 `read-image`/宿主读像素；禁 VL 失败后纠结；禁为挂图反复 patch/save；可空/弱匹配 image-plan → 立刻 assemble。
- **fail-open 放宽**：`fail_open_hang_material_images` 不再要求整本零挂才触发——已有部分挂图时仍把未用材料图补到空页（lite 仍封顶 2）。

### 快速：系统图抽屉（2026-10-27）

- **新抽屉 `系统图`**：上调用方（3–4）→ 中枢纽底座（能力芯片）→ 下资产层；motif=`system`（别名 architecture / 架构 / 二栏页-架构）。
- **路由**：标题/lead 含「底座|打通|多端|架构|知识服务」且 ≥2 栏 → 系统图；整本只用一次，再遇改四列/左墨右卡。
- **门控**：`fast_outline_gate` 收 `system`；栏建议 ≥3（不足 Soft）。

### 快速：恢复垫卡 + 四新抽屉（2026-10-27）

- **垫卡**：固定格版式（痛点墙/三重收益/四列/矩阵/图标三列/KPI/横向流程）在真栏够 `minReal` 时用 `n/a` 补满，薄大纲不再半空。
- **新抽屉**：`陈述底条`、`横条图`（≥2 可解析数，否则降 KPI）、`左墨右卡`、`主视觉图`（无图降陈述底条）；`MOTIF_MAP`/`MODE_ROTATE`/启发式已接入。
- **样张**：三阶段≈横向流程；长期闭环≈左墨右卡；中期底座≈系统图。

### 质量写页收敛：页够强制 assemble + 禁倒退大纲（2026-10-27）

- **策略**：先写满 HTML → Soft/WARN/`CHECK=PASS_SOFT` 只记不改 → 页够（齐页 / 缺≤1 / ≥80% / 卡住且过半）→ **一次 assemble** 出可打开成稿；缺页记 QA 仍导出。
- **`assemble_html_deck --check-only`**：打印 `CHECK=PASS|PASS_SOFT|FAIL_HARD`；Soft 文案去掉「必改」，避免弱模型当 Hard 返工。
- **全量 assemble（非 check-only）**：铺满/页数/缺图/同骨架等原 Hard → `CHECK=DELIVER_WITH_QA` 记入 QA_OPEN **仍导出**（可打开成稿优先）；仅无页或转换失败才失败。
- **`pipeline_run`**：质量路径按覆盖率强制 `NEXT=assemble`（带 `--template`/`--delivery`）；STALL 在页够时指向组装。
- **`save_outline`**：写页已确认且已有 HTML 时拒 `--replace-ok`；确需改大纲加 `--unlock-outline-rewrite`。

### 快速真抽屉 + 写密指引（2026-10-27）

- **解 alias**：`四列竖卡` / `大号数字` / `纵向时间线` / `矩阵网格` / `横向流程` / `开列清单` / `图标加文字` / `文本要点` 各有独立 `layouts.mjs` 绘制（不再指向痛点墙/三重收益等）。
- **轮换**：`MODE_ROTATE` + `MOTIF_MAP` 对齐真抽屉；`kpi`/`matrix`/`v_steps`/`icon_grid`/`process` 一对一路由；固定格可 n/a 垫满（见上条「恢复垫卡」）。
- **P2 打磨**：KPI 塔不等高；矩阵支持六宫（3×2）；纵时间线加轴刻度与底 KPI 条。
- **写作指引（非 Soft）**：双句 `points`、3–5 栏、`lead`/`insight`、页约 180–220 字、motif≥5 种。
- **Soft 策略**：页字数 / 单条字数 / 条数区间 **不校验**（只作文案目标）；仍 Soft 的是约页口径、呈现偏好、挂图、motif 单调、无图照片槽等（不挡发布）。

### 快速字数/条数取消 Soft（2026-10-27）

- 页字数/单条字数/3–5 条：**脚本不打 Soft WARN**（写作指引见 SKILL）；出片 densify/demote 实验已回退。

### 快速档 Todo / 交付物 / 配图弱匹配（2026-10-27）

- **Todo**：快速/质量均须 TodoWrite 六条；`save_outline` NEXT 与 `assemble` 成功后打印 `TODO_HINT=` / `DELIVERABLE=`，禁止只写在 `_next_step`。
- **交付物**：assemble 成功仍写 `.temp/deliverables.json`，并回显绝对路径。
- **配图放宽**：`image_plan` 无关键词也挂（状态「弱匹配」）；assemble 前机械 `image-plan`→`outline.images`（兼容短表 `P5 标题`）；仍零挂且 `image_option≠none` 时 fail-open 轮挂材料图。

### 制作方式说明加回策略对照（2026-10-27）

- Step 0「制作方式」保留用户可见快/质说明全文；另增一张脚本策略对照表（静默配置 / 大纲 / 成稿 / 门控），不写外部对标名。

### 质量档去掉页清单确认（2026-10-27）

- **弱模型策略**：不靠「禁止弹框」文案；`save_outline` / `pipeline_run` / `patch_outline` 成功后**脚本写入** `_quality_pages_confirmed.txt`（`auto=1`）+ 可执行写页 `NEXT=`，模型只跟命令。
- `step0_commit` / boot / `_next_step` 改为「默认已写入 → 下一工具=…」，去掉自觉型禁令措辞。

### 生图：生产网关 + auth 注入（2026-10-27）

- **策略**：配图/VL 前一次 `mobilework_auth_request(skill_id="ai-ppt-generation")`；客户端注入 `aippt_image_gen_url` / `_appid` / `_appkey`（与 `juzhi_*` 同一次）。
- **生产网关**：`http://172.16.251.142:9050/qw`（auth 未注 URL 时的缺省）。技能内**无明文密钥**。
- 未注入 appid/appkey → `can_image_gen()` 假 → 该槽降级色块，不挡整本。

### Step 0 网页不问快/质硬闸（2026-10-27）

- **题单分流**：SKILL Step 0 拆「第二轮 A 网页仅模板」/「第二轮 B 排版模板+制作方式」；网页题单禁止出现快速/质量。
- **`scripts/step0_commit.py`**：必问题齐后 Hard NEXT；`--delivery html` 强制 `mode=quality` + 质量静默字段；排版必须 `--mode`；html+fast → exit 2。
- **`user_constraints`**：`delivery=html` 缺 mode 内存归一 quality；`mode=fast` → `user_constraint_errors` 硬拒。

### 大纲发布：非 P0 不挡（2026-10-27）

- **根因**：质量/网页在 `validate_draft` 把挂图槽（F-32）与表格形态（论点/薄单元格/总览）当 Hard → `save_outline` 永不 publish → 模型空转改大纲。
- **策略**：成片优先。挂图槽 → Soft WARN；表格形态 Soft；仅缺 `table_data`/`table_headers` 仍 Hard。`save_outline` 预检同步 Soft，禁止为此 return 1 逼 rewrite。
- **ACT**：Soft 打印「不挡发布 / 禁 rewrite 整本」；写页或配图期再改点名页。
- **快速英文 motif**：`save_outline` 在 `_precheck_outline` 前跑 `normalize_outline_motifs` + `bridge_fast_motifs_for_precheck`，把 `statement/compare/kpi/…` 桥成合法中文 `variant`（保留 `page_motif`），避免预检「非法变体」卡死发布。
- **快速栏数/缺表**：`heal_fast_section_capacity` 裁多栏；缺 `table_*` Soft demote→compare/statement；栏数不足仅 WARN。Hard 只留 motif 可映射 + chapters。
- **`--no-render` 成功锚**：发布后写 assemble/写页 `_next_step`，清掉上次「未发布」空转。

### 废止 outline.part* 机制（2026-10-26）

- **Hard**：`save_outline --auto-parts` / `--lint-parts` / `--append-pages` 直接拒绝；boot 不再印 `PARTS_PLAN`；`pipeline_run` 发现遗留 part 只 WARN，指引改写 `outline.json`。
- **主路径唯一**：`outline.md` → `outline.json` → `--from --replace-ok`；改页走 `patch_outline`。
- **Todo2 判定润色**：六条原文名不变；判定改为「快速=薄要点+motif / 质量=完整分页大纲+写 HTML 前用户确认」；清掉「遗留 part」旧句。

### 防卡住：大纲前跟 NEXT= 写大纲（2026-10-26）

- **Hard**：Step 0 齐后至 `outline.md` 落盘前，合法链只有 boot/Read cheat·map / Write 大纲 / save。
- **快速**：过 save 后 NEXT= 配图+assemble。
- **质量**：须先落盘完整大纲；过 save 后脚本自动开写锚。

### 大纲轻约束对齐（2026-10-26）

- **去掉**大纲层 coverage / 选句六档 / 密度硬门 / `outline.part*` 多轮打回（`AIPPT_LEGACY_OUTLINE_GATES=1` 可恢复选句+密度）。
- **轻约束 Soft**：每条 ≤25 字、每页约 ≤80 字、3–5 条（`fast_export_contract_warns`）。
- **主路径**：`outline.md` + `outline.json`（`--from --replace-ok`）；boot/`pipeline_run` 不再逼 Write part01。
- 快速 Hard：`page_motif` 可映射 + chapters；栏数/缺表 Soft heal。质量：挂图槽/表形态 Soft，缺真表结构仍 Hard。
### 覆盖率/保真对 Agent 静默（2026-10-26）

- **Hard**：content_coverage_gate 默认空返回（不打 WARN/ERROR、「建议补写」）；pipeline_run 去掉 COVERAGE_ERR 早退；emit_validate_patch_hints 去掉 PATCH=COVERAGE。
- **保留**：CLI coverage_gate.py --project 诊断；AIPPT_COVERAGE_MIN>0 可恢复硬拦。
- **文档**：SKILL.md Hard 保真改为软限，禁止为此开 patch 回合。
### docx 去 python-docx（2026-10-26）

- **Hard**：aippt 技能**禁止** `pip install python-docx`；正文优先引擎 `read_document`；挂图/题注/表走 `scripts/docx_ooxml.py`（zipfile + xml.etree）。
- `parse_all` / `ingest_source` / `requirements.txt` / `selfcheck` 同步；客户端已有 `document_parser`/`read_document` 承接读字。

### Todo / 澄清话术收口（2026-10-26）

- **澄清话术**：交付形态（排版/网页）、制作方式（快/质）选项须带说明；本技能不做图片 PPT。
- **Todo 六条**：按「解析→大纲→配图→成稿→组装→回报」节奏落成 2.0 可勾项。
- **同步**：`pipeline_state.PIPELINE_TODOS`、`SKILL.md` Step 0 + Todo、`html-delivery-spec`、`pipeline_run` 成稿检测。

### 技能根防 USERPROFILE 叠层（2026-10-26）

- **现象**：dev 下 `USERPROFILE` 已是 `.../openwork-dev-data/home`，Agent 再拼 `\.mobilework\electron-dev\openwork-dev-data\home\...` → `pipeline_boot.py` 找不到。
- **Hard**：`SKILL.md` 路径解析四条——只用 skill 安装路径 / `skill_root.py` / 一次 Glob / `$USERPROFILE\.mobilework\skills\ai-ppt-generation`（禁止中间插 electron-dev 段）。
- **脚本**：新增 `scripts/skill_root.py`；`find_source` / `pipeline_boot` stdout 打印 `SKILL_ROOT=` 绝对路径供照抄。

### 交付形态 / 制作方式选项须带说明（2026-10-26）

- **Hard**：`question` 的交付形态与制作方式 `label` 必须含冒号后说明（对照 Step 0 表），`description` 不得空；禁止只弹光秃名。
- **话术**：
 - 排版 PPT=「内容可自由修改，适合汇报、协作和后续完善」
 - 网页演示=「视觉表现力强，适合演示与发布（有配图时含 images/）」
 - 快=「生成速度更快，版式用成熟骨架填内容…」；质=「逐页单独设计画面，检查更充分…」
- **文档**：`SKILL.md` Step 0；`docs/html-delivery-spec.md` §2。

### 澄清极简 · 静默默认 · 无配置确认（2026-10-26）

- **只问**：交付形态；六模板；排版再问快速/质量。网页只问模板、不问快/质。
- **不问**：场景、页数、呈现、配图。**禁止**「将按以下配置执行」摘要。
- **静默**（写 `user_constraints.json` 即开工）：快速=`custom`+`target_content_pages=10`（整本精确 10 页，含封面/目录/尾）+`agent`+`multi`；质量与网页=`13-15`+`balanced`+`lite`（网页另 `delivery=html`）。
- **快速呈现/配图（2026-10-26）**：静默改为 `presentation_preference=agent` + `image_option=multi`（合适页配图、有数加图表；Soft 指引，不硬拦占比/地板）。质量仍 `balanced`+`lite`。
- **P0 切断旧链（2026-10-26）**：质量 `save_outline`/`patch_outline` 禁 CHAIN `pipeline_tail`；全量 tail REFUSE（仅 `--fix-hangs`）；成功 NEXT= 指向 `quality-confirmed` / `assemble`；过期 `validate_last`/_next_step 清 `_trash`。
- **快速去覆盖率门（2026-10-26）**：`fast_outline_gate` / `save_outline` 快速路径不再调用 `content_coverage_gate`，无 `fast-coverage` WARN。
- **瘦包（2026-10-26）**：删 `dist/` 打包 zip（~55MB）、`_smoke_*`/`_gen_all_layouts_preview`、`planning.md`/`strategy.md` 等旧文档、`scripts/assets` 重复、未用 pptx 动画脚本；`pipeline_tail` 裁成仅 `--fix-hangs`（全量 validate/scaffold/convert 代码删除）。

### 快速档默认整本精确 10 页（2026-10-26）

- **产品默认**：排版·快速静默 `page_preset=custom` + `target_content_pages=10`（计页页=封面+目录/点亮+内容+尾，整本精确 10）；呈现/配图为 `agent` + `multi`。
- 由原精确 12 页下调；用户原文写明页数仍可覆盖。

### 质量防空转六条落地（2026-10-26）

- 确认后强制 `quality-confirmed` NEXT=（只许 design_note / 本页 image-plan）。
- Soft 禁改页、禁第 4 轮；配图 fail-open 不堵整本。
- 写页期禁整读 map/source/outline.json；assemble 默认一次。
- `pipeline_run` 质量路径打印 `QUALITY_WRITE_NUDGE` + >2 分钟自检口令。

### 质量写页防空转三锚（2026-10-26）

- **确认后强制 NEXT=**：`pipeline_state.py quality-confirmed` 钉 `_next_step.txt`（写 design_note→HTML→check-only）。
- **Soft 禁改页**：`--check-only` / Soft WARN 打印 `ACT=`；仅 `ERROR:` 才改页。
- **写页期禁 Read map/source**：SKILL Hard + 进度锚三铁律同步。
- **文档**：`SKILL.md` Step 0；`docs/html-delivery-spec.md` §2.1 / §10 / §14。

### 第二轮禁止占位弹框（2026-10-26）

- **现象**：模型把第二轮压成一道「填写完整配置」占位题，用户无法在弹框里选模板/制作方式等。
- **Hard**：`question` 须按仍缺维度各出一题，`options` 必须是 Step 0 标准选项全称；禁止单选项占位 / 「稍后展开」；宿主无法多题时改贴 Markdown 标准话术。
- **文档**：`SKILL.md` 2.0.0 澄清摘要 + Step 0 第二轮；`docs/html-delivery-spec.md` 同步。

### 澄清暂不上架文字「自定义」（2026-10-26）

- **Hard**：Step 0 / 排版与网页第二轮**不列出**文字「自定义」；用户点名则引导六套之一，禁止代选 `template=custom`。
- **保留**：`custom_style.py`、`themes/custom.json`、组装换肤、`test_custom_style`、交付规格 §8 执行口径（标注下版再开）。页数档「自定义」区间选项不受影响。

### 覆盖率硬门默认关闭（2026-10-26）

- **依据**：`html-delivery-spec` / SPEC §1.2 / OPT-TE-16 亦为 WARN-only。
- **改动**：`coverage_gate.DEFAULT_ERROR_AT` 从 `0.85` 改回 `0.0`；覆盖率与补句工单默认只 WARN。需要硬拦时设 `AIPPT_COVERAGE_MIN>0`。

### 去掉上传 PPTX 套版路径（2026-10-26）


- **Hard**：澄清「自定义」= 文字风格（`custom` + `style_description`）；**禁止**把用户带来的 `.ppt`/`.pptx` 当版式母版套用。
- 删除：`references/template-deck.md`、`template_prepare` / `inventory` / `rearrange` / `replace` / `pictures` 及 `test_template_deck`。
- **保留**：`template_fonts.py`（字体合同）、源材料解析里的 PPTX 读正文/图。

### 自定义文字风格（2026-10-26）

- **口径**：`custom` 仍走常规快/质写页；按 `style_description` / `brand_colors` 推导主色与配方提示（`scripts/custom_style.py`）。
- **接线**：组装换肤仅对 `custom` 注入 `--main/--accent/--light`；快速 pptxgen 仅 `template=custom` 时覆盖 `geom.colors.primary`。六套预设不读描述。
- **门禁**：`template=custom` 缺 `style_description` → `user_constraint_errors`。主题 `themes/custom.json` + `shell_geometry` 条目（无六套底图）。

### 网页演示 = 质量写页到 HTML（2026-10-26）

- **Hard**：`delivery=html` **不问**快速/质量；第二轮问**同一套六模板**（废止风格 A/B 澄清）。
- 执行：与质量档同一写页链；`assemble --delivery html` → `index.html` 即止，不转 PPTX。`--mode fast` 会被忽略。
- 入口：`references/html/gen-workflow.md`；`SKILL.md` Step 0 + `docs/html-delivery-spec.md` §2.1 / §10 / §14 同步。
- 引擎：`resolve_engine` 对 html 固定 `html2pptx` 组装路径（仅出 HTML）。

### 图片适配图框（2026-10-26）

- **Hard 口径**：版式先定图框 `width`×`height`；图片 `object-fit:fill`（100%×100%）**拉长比例铺满图框**。**禁止**按文件像素改写已定图框；`cover`/`contain` 记 Soft WARN，导向 `fill`。
- **文档**：`html-delivery-spec` §9、`content-design-prompt` 布局表同步。

### 说明全文可见 · 禁 ellipsis 裁字（2026-10-26）

- **Hard**：说明性正文 / 决策句禁止 `nowrap` + `text-overflow:ellipsis`（或靠 `overflow:hidden`）裁成省略号；装不下加高加宽、缩短措辞或拆页。胶囊短标签仍可 nowrap。
- **门禁**：`slide-audit` 的 `TEXT_TRUNCATED` 升为 **error**；组装 `AUDIT_REWRITE_RULES` 纳入；挂图扫描对槽内 `ellipsis` 记 Soft WARN。
- **文档**：`content-design-prompt` / 交付规格 §2 / `slide-audit-guide` / `SPEC` §1.2.5 同步。

### 质量档耗时止血（2026-10-26 · OPT-TE-26/27）

- **缺 `px` Hard**：绝对定位主块坐标无单位 → 组装/`--check-only` 显式 ERROR，不再静默丢块假通过密度门。
- **底带裁切 Hard**：`data-band=focus` + `overflow:hidden` 内高预算超带高 → ERROR；flex 胶囊 Soft。
- **流程**：质量写页单页 `--check-only`、全量 assemble 默认一次；SKILL 写页单位契约 + 压缩恢复锚 + 改页类 audit 过滤。

### 质量档壳底图 / 完整配图 / 耗时（2026-10-26 · OPT-TE-31）

- **非 beta 缺壳底图**：`apply_content_template_skin` 按壳补 `body` 的 `content.png`（tech 右上 logo / 装饰网不再落成白底）。
- **配图完整展示**：与交付规格 §9 对齐——`object-fit:contain`；`cover` 记 Soft WARN；`content-design-prompt` 改掉半幅 cover 口径。
- **耗时（仅质量档、不降质）**：组装 `slide-audit` 一次 Node/Chrome 扫全部内容页；质量 PPTX 默认全量 html2pptx（一次 Edge），失败再自动 `--batched` 回退。

### 横向流程箭头（2026-10-26 · OPT-TE-32）

- **问题**：CSS border 三角经 html2pptx 会改几何；`marker` 内若用 `<path>` tip，旧 extract 只认 `<polygon>` 会丢掉 tip，PPTX 只剩杆。
- **口径**：`h-flow` 用 SVG `line` + `marker-end`（`polygon` tip）；extract 同时认 path tip；写页禁 CSS tip。

### 质量视觉稳定复现（2026-10-26 · OPT-TE-28 / 待确认 OPT-TE-29）

- **OPT-TE-28（已落地流程）**：图标座+词表内联 SVG、箭头/连线、色带必须在质量写页 HTML 内嵌；按页语义选型；**禁止**导出后 `inject_*.py` / 临时脚本事后注图标或批量换色。写入 SKILL §2.0.0 质量档、`content-design-prompt.md`、交付规格 §2.3。
- **OPT-TE-29（待确认）**：六模板自有蓝阶（`themes/*.json` 深/中/浅）替换 TE 钉死色；确认稿在 `outputs/aippt-palette-six/`；未拍板前不改 `content.css`。
- **换模板脏壳（2026-10-26）**：`purge_orphan_chrome_html` — 无对应 SVG 的 `s_*a_chapter.html` / lit_toc / toc 删除，修复「先 cmext 再 cmit」把 cmext 章节页编进 cmit 的问题。
- **深蓝立体渐变**：`--dark`/`--deep` = 各模板 `--main`（不用 TE `#0D3A7A`）；`--gradient-main` = main→accent→light（145°）；KPI 用 `--gradient-deep`；实心卡 `shadow-xl`；禁大面积单色平涂。
- **卡头同行 + 论点圆点**：`.card-head` 图标与标题同一行；≥2 条说明用 `.point`（`•`）；写入 `content.css` / `content-design-prompt` / 交付规格。

### 导出与 vendor

- **导出**：`convert` / `export_pptx.py` 退役，调用返回 2，指向 `assemble_html_deck.py`。
- **删除**：`svg_to_pptx` / `pptx_to_svg` / `svg_finalize` / `pptx_shapes`、`visual_standard_49` 金标与 F-60 烟测、评估用 `_tmp_*`。
- **保留**：壳层 SVG 标记 → `shell_html`；`svg_icons` / `svg_charts` / `beta_layouts`；`vendor/canvas_contract.py`。
- **打包**：`INCLUDE_DIRS` 含 `html/`。

### 主路径与软限

- 步骤2：`outline.md` 短要点 + 轻量 `outline.json`（不再以厚 `outline.part*` 为主路径）。
- coverage 默认 WARN-only；dense 默认 baseline；save 期可软保真旁路选句硬 ERROR（挂图/表仍硬拦）。
- 质量组装：plan 有槽须先落盘再写 HTML；快速导出后强制 `detect_layout` 清单（`AIPPT_DETECT_LAYOUT_FAIL=1` 才硬拦）。

### 相邻版式

- 写页自觉换；质量档连续同框架 → ERROR；快速档 WARN + PptxGen 引擎可静默改版；**禁止**组装脚本改写大纲 `page_motif`。

### 页数档与密度 Soft（OPT-TE-24b）

- 页数档默认保留点亮与章节插页；仅显式 `no_interstitial` 或 `AIPPT_NO_INTERSTITIAL` 跳过。页数预算不再把缺 chapters 降为 WARN。取代 v1.3.5 起「有页数预算即跳过插页」。
- **OPT-TE-24c（已回退）**：对用户页数档改回 **11–13 / 13–15（推荐） / 16–18**（约 15 分钟讲述 ~10 页量级；计页仍含点亮，但档位不再额外 +3）。
- `design_note` 为空仍 Hard。坐标线索不足 2 处、笔记列数与槽内主卡不符、小形状少于 25 或文本框少于 18 为 Soft（约 40 个形状只是追求）。空高卡、材料图未挂、视觉家族仍 Hard。不升 260/40。不要求 `outline.json` 各页带 `logic` / `design_note`。

### 一句话 / 短主题

- 先内容规划 → `mobilework_search` 调研 → 风格 → 再写大纲；禁跳过调研凭空写；禁 Google / 换搜索工具。

### 快速壳 / 尾页 / 文案

- 六模板壳几何与尾页「谢谢聆听！」；防叠字截断；Agent/用户文案去第三方品牌名与样例文件名。
- **内容页顶壳**：六模板 `.slide-header` 取消白底遮罩，透出底图；`cmext` 主色顶条 + 页题白字（CSS 覆盖误写 `--main`）；`cmext` 总目录栏目标题与章节页右侧标题/副题超宽折行。
- **换肤页题**：`apply_content_template_skin` 按 `shell_geometry` 重写页题 left/top/字号/颜色与 `#slot` 顶高，避免 cmext 写页换到 tech 时页题压住左侧胶囊。
- **封面/尾页日期**：六模板封面与尾页一律写生成当天（最新日期「YYYY年M月D日」）；质量壳与快速 PptxGen 同步；不再用源材料日期，五模板尾页也补上日期。
- **内容页题**：六模板取消页题左侧短竖线（`.accent-bar` / 快速档竖条）。除 `tech` / `beta` 外左对齐 `left:48`、字号 28pt（`37.33px`）；`tech` 仍 140/26pt；`cmext` 页题上移至 `top:36`；`beta` 保留左侧三角，标题 `left:108`。
- **beta 内容底图**：实色 `assets/beta/beta_static/content.png`（#F1F4F7；不透明以便 html2pptx 升为 `slide.background`，避免半透明浅洗落成白底）；页题左侧三角、`left:108`。
- **beta 点亮页**：仍用胶囊目录母版（`_render_cmint_toc_page`），实色 `#F1F4F7` 底，不叠城市图。
- **中国移动 logo**：`cmit` / `simple` / `tech` / `cmint` 烤在内容底图右上；顶壳保持透明不遮挡；`cmext` 封面/尾页用 `logo.png` / `logo-color.png`（内容底图本身无 logo，属原设计）。
- **后续规划 OPT-TE-25**：质量档壳层改为直接写 HTML（去掉 SVG→`shell_html` 誊页）；已记入 `docs/optimization-backlog.md` 与交付规格 §12 / §14；本期不实现。

## v1.3.15 — 2026-10-21（六模板封面、点亮、尾页与内容页标题）

相对 1.3.14 的技能侧改动。基准稿页是 10×5.625 英寸，技能画布是 1280×720；对外模板 cmext 原页已是 1280×720，字号按磅换算，不再按 10 英寸稿放大。

- **日期**：封面与 cmext 尾页使用源文件日期，写成「2026年9月1日」。
- **字体**：六个模板的壳层都用微软雅黑。写入 PPT 的东亚字体必须是各系统能替换的名字。未安装的字体不单独占住 ea；macOS 苹方、Linux Noto 写入时映射为微软雅黑。cmint 封面汇报人与日期用黑体。
- **beta 封面**：长标题换行出全，不画副标题。标题上移 20px。日期与右侧汇报人同为 20pt 并下移。
- **beta 内容页**：标题 27pt 加粗，墨迹中心对齐左侧三角的中线。
- **simple 封面**：标题微软雅黑 54pt 加粗、居中，换行后仍是 54pt。只出日期。
- **simple 内容页**：标题微软雅黑 28pt 加粗。标题下不再画蓝色短横线。
- **cmit 封面**：标题微软雅黑 36pt 加粗、居中，换行后仍是 36pt。汇报人、日期沿用原位。
- **cmit 内容页**：标题微软雅黑 28pt 加粗。
- **tech 封面**：标题微软雅黑 54pt 加粗、左对齐，换行后仍是 54pt。按加粗墨迹宽度折行，右缘留在页内。胶囊同时放汇报人与日期。
- **tech 内容页**：标题微软雅黑 27pt 加粗。
- **cmint 封面**：标题微软雅黑 40pt 加粗、居中，换行后仍是 40pt。汇报人、日期沿用原位。
- **cmint 内容页**：标题微软雅黑 26pt 加粗 #0070C0。
- **cmext 封面**：左上白色中国移动标志。标题 66pt 加粗白字，不画汇报人，长标题换行。标题、渐变线、日期同一左缘；线在标题墨迹下 33px，日期在线下 32px。
- **cmext 目录**：仍是六模板里唯一的总目录。一页最多 4 条（原 5 条），放不下续到下一页。本页条目整组水平居中。序号 96pt 加粗 #0086D0，章题 20pt。
- **cmext 章节页**：即目录点亮页。序号 96pt 加粗 #0086D0，墨迹顶在基准 291。标题 48pt 常规同色，副题 20pt 常规黑。右侧整组（标题、渐变线、副题）下移到基准页：标题墨迹顶 308、副题墨迹顶 394。整组左缘各章相同。序号按实绘墨迹右缘对齐，和右侧的空隙各章相同。渐变线放在两行掉落后的正中。新增白标、彩标、封面线和章节渐变线资源。
- **cmext 尾页**：「感谢聆听」72pt 加粗 #0085D0，日期 24pt 常规同色。线在感谢语墨迹下 41px，日期在线下 32px。
- **点亮页**：beta / simple / cmint / cmit / tech 按对内汇报模板第二页。「目录」40pt，行标题与序号 24pt。胶囊 706×109，行距 150；两行时顶边 y=205，更多行整列居中，行距不压缩。simple、cmit 一页最多 3 条，beta / cmint / tech 一页最多 4 条；放不下的章开下一页。胶囊无描边，上半边与底色相接，下沿一条向下的淡蓝阴影。beta 底色 #F1F4F7（实色，不叠城市图），tech 底色 #ECF2FE，都是实色不透明；cmint、cmit、simple 白底。当前章标题主色，其余灰色。序号圆左深右浅；圆外一圈很浅的横向渐变，左几乎透明、右约 10% 浅蓝，圈内一圈浅色虚线点阵。序号墨迹在实心圆内居中，标题墨迹在胶囊内居中。目录下方箭头缩在圆圈里，尖端不贴边。simple 顶栏更低，整块目录再下移 43px。
- **尾页**：beta、tech 只留「感谢聆听！」和 AI 生成提示；cmint「感谢聆听」；simple「谢 谢」；cmit「感谢聆听！」。这五套不再在尾页重复日期。
- **版本号**：`VERSION` / SKILL metadata / `PACK_INFO.txt` → `1.3.15`。技能侧 only。

## v1.3.14 — 2026-10-12（Hard：开场禁止 pip/selfcheck，直接 boot）

实跑 1.3.13：模型把步骤 0 当开场仪式（`pip install` + `selfcheck` + 目录权限等待），十余分钟无 `source_map`，上下文溢出；历史成功单步骤 1 仅约 30–90s。

- **默认跳过依赖仪式**：模板确认后下一工具必须 `pipeline_boot`（或 `find_source`→立刻 boot）；禁止开场 pip / selfcheck /「先检查环境」。
- **仅失败后才装包**：仅当 boot/脚本已报 `ImportError` / `ModuleNotFoundError` 时允许一次 `python -m pip install -r requirements.txt`；仍失败才一次 `selfcheck`。
- **失败表加行**：开场想跑 pip/selfcheck → 立刻 boot。
- **版本号**：→ `1.3.14`。技能侧 only。

## v1.3.13 — 2026-10-09（map 内联题注 + ≥1 part 后可读一次 img_desc）

实跑 1.3.12：开场诱因已控，但挂图偏盲 → must_hang / 配图变体 FIX 达 15 次 save 仍无 outline。`img_desc.json` 在 parse/boot 已有 S0 题注，不必等 VL。

- **map 内联**：boot 将 `[image_file] name` 扩为 `[image_file] name | 短题注`（截断）；写 part 不增 Read。
- **`_img_cheat` 加厚**：`basename + P桶 + desc`；有图页优先配图变体。
- **时机**：0 part 仍禁读整份 `img_desc.json`；**≥1 part 且未发布 outline 时允许 Read 一次**，读完立刻改挂/save，禁长规划。
- **版本号**：→ `1.3.13`。技能侧 only。

## v1.3.12 — 2026-10-08（读完 map 后下一工具必须是 Write）

实跑 1.3.11：examples/img_desc 旁路已避开，但读完 map+cheat 后空 reasoning 数分钟不调工具。不动 source_map 体量（保质量）。

- **文案硬门**：SKILL / boot NEXT / `_next_step` / source_map `ACT=` / `zero_part_next` 统一为「下一工具必须是 Write part01」；明确禁纯推理/长规划空转、禁先排完全稿。
- **版本号**：→ `1.3.12`。技能侧 only。

## v1.3.11 — 2026-10-08（消 img_desc 旁路 + source_map ACT + 停滞 90s）

实跑 1.3.10：examples 已避开，但模型读完 map/cheat 后仍 Read `img_desc.json` + 长推理，~10min 才 Write part01。根因是 SKILL「写大纲前看 img_desc」与失败表「无 outline 禁读 img_desc」矛盾。

- **消旁路**：0 part 前禁 Read `img_desc.json`；boot 写 `_img_cheat.txt`（一行一图）；步骤2 挂图只用 cheat + source_map `[image_file]`。
- **source_map 文末 ACT=**：读完唯一合法工具=Write part01。
- **停滞默认 90s**（`AIPPT_OUTLINE_STALL_SEC`）；0 part 空转先跑 `pipeline_run.py`。
- **版本号**：→ `1.3.11`。技能侧 only。

## v1.3.10 — 2026-10-08（零 part 硬路由：cheat + 禁 examples 诱因 + 停滞重锚）

实跑：读完 source_map 后长推理并 Read `examples/.../outline.json`（SKILL 表曾误指为标杆），17 分钟 0 part。

- **去诱因**：执行期字段标杆改为工程根 `_outline_cheat.txt`（boot 写出）；SKILL 表删除 examples 指向。
- **零 part NEXT**：`pipeline_run` / boot 打印「唯一动作=Write part01」；禁止再 Read examples/references/planning。
- **停滞重锚**：`_outline_write_ready_at` + `AIPPT_OUTLINE_STALL_SEC`（默认 180s）仍 0 part 时 `STALL=no_part` 并覆盖 `_next_step`。
- **`_expected_parts`**：与 `pages_per_part`（默认 4）对齐。
- **版本号**：→ `1.3.10`。技能侧 only（无引擎 Read 黑名单）。

## v1.3.9 — 2026-10-08（少空转：part 4 页 + 禁回读 part + 禁追 soffice/二次 convert）

不改成片观感，只减工具空转与回合数。

- **PARTS_PLAN**：默认每 part **4 页**（`AIPPT_PAGES_PER_PART` 可调 2–5；单文件仍 ≤8KB）。
- **禁回读 part**：boot / `_next_step` / `emit_unpublished_fix_act` 写明禁止 Read 任何 `outline.part*`（FIX 时凭 ERROR 直接覆盖 Write）。
- **出片收口**：`pipeline_tail` NEXT= 与 convert 门禁 ACT= 强调禁止追 soffice/PDF/截图；outline 未变禁止二次 convert（原门禁保留，文案加固）。
- **版本号**：`VERSION` / SKILL metadata / `PACK_INFO.txt` → `1.3.9`。

## v1.3.8 — 2026-10-08（save 未发布：只改 FIX_PART，禁整本重写）

实跑：`save_outline` precheck / 草稿 `validation_failed` 后模型误调 `patch_outline`（缺 `outline.json`）再整段重写 part01–05。

- **`save_outline.emit_unpublished_fix_act`**：从 ERROR 行解析 `P{n}` → 映射含该页的 `outline.partNN.json.txt`；stderr 打出 `ACT=` / `FIX_PART=` / `PAGE=` / `NEXT=`；刷新 `_next_step.txt`（只覆盖点名 part → 再 `--auto-parts`）。
- **硬禁**：无 `outline.json` 时禁止 `patch_outline`；禁止重写未点名 part。
- **SKILL**：三铁律「改不整本」补未发布例外；失败恢复表增一行。
- **测试**：`test_save_fix_parts_act.py`。
- **版本号**：`VERSION` / SKILL metadata / `PACK_INFO.txt` → `1.3.8`。

## v1.3.7 — 2026-10-08（K03 跨 OS 字体：模板 theme 刷写 + OOXML 清洗）

用户反馈：跨系统出片字体异常，打包后 PPTX 无法打开；建议按上传 PPT 模板刷字体。

- **`scripts/template_fonts.py`**：从用户 PPTX（`user_constraints.font_template` / `font_template.pptx` / `user_template.pptx` / `template.pptx` / 工程根其它 pptx）读取 `ppt/theme` 的 `fontScheme`；合成 CSS `font_family` 栈并按宿主 OS 回退（Win→雅黑，mac→PingFang SC，Linux→Noto Sans CJK SC）。
- **`postprocess.write_spec_lock` / `convert`**：写入 typography 合同后刷齐 `svg_output` 的 `font-family`。
- **DrawingML 硬化**：`theme_fonts._patch_font_collection` 与 `parse_font_family` 拒绝把 CSS 列表/控制字符写进 `typeface`；空输入按宿主默认东亚字体，不再一律强写 YaHei。
- **单测**：`test_template_fonts.py`（7）。
- **版本面**：`VERSION` / SKILL metadata / `PACK_INFO.txt` → `1.3.7`。

## v1.3.6 — 2026-10-08（K02 渲染后端预检）

视觉/PDF 栅格验收依赖 LibreOffice；Windows 上旁路探测 `AF_UNIX` 会误报后端不可用并引发无效重转。本版新增 `scripts/check_render_backend.py`（查 PATH / 常见安装位 / 环境变量），`RENDER_BACKEND=missing` 时只交 PPTX、禁止宣称视觉通过。SKILL 验收分层补第 4 条预检硬规则；单测 `test_check_render_backend.py`。`VERSION` / metadata → `1.3.6`。

## v1.3.5 — 2026-10-08（K01 百分比语义 + K02 用户页数硬门）

报告任务 015/013（F01/F02）：指标「2 名 / 6 周 / 8 万」被画成占比、缺日期填「Due 本周」；固定章节插页把六页胀成十一页并盖掉用户封面/品牌要求。

- **K01 `_progress_pct`**：`metric`/`desc` 仅认显式 `%`/`％`；带「名/周/万/元…」单位的数量不再进进度条；`progress`/`pct` 字段允许 0–100 纯数字。展示值不再夹到 8–96（0%/100% 原样）；`labeled_meter_row` 条宽可用视觉下限，与标签解耦。行动清单缺 Owner/Due →「待确认」，禁止「Due 本周」。
- **K02 `user_constraints.json`**：支持 `target_content_pages` / `require_cover` / `require_ending` / `brand_colors` / `no_interstitial`；validate ERROR 拦页数漂移与空封面标题。有页数预算或 `no_interstitial` 时跳过 chapter/lit_toc 插页（等同 `AIPPT_NO_INTERSTITIAL`），chapters 缺失降为 WARN。该「有预算即跳插页」已由 OPT-TE-24b 取消，见文首 v2.0.0。
- **验收分层**：SKILL 写明结构完成即可交 PPTX；无渲染后端不宣称视觉通过。
- **单测**：`test_progress_pct.py`、`test_user_constraints.py`。
- **版本面**：`VERSION` / SKILL metadata / `PACK_INFO.txt` → `1.3.5`。

## v1.3.4 — 2026-10-08（合并 tip：大纲受管发布 + --no-render）

- **背景**：从 `integration/rd-improvement-20261003`（tip）合入大纲可靠性修复；**不**整包覆盖 tip 1.3.0 技能树，基线仍为 v1.3.3（鉴权合同 / 单读源 / 上下文瘦身保留）。
- **新增受管大纲内核**
 - `scripts/outline_revision.py`：草稿目录（`.outline-revisions/drafts`）校验 → 原子写入；工程写锁；`publish_legacy_outline` / `execute`（save/update/read）协议。
 - `scripts/outline_worker.py`：宿主绑定的 JSON 协议入口（`-I -X utf8 -B`，不回传校验器 stdout/stderr）。
 - `scripts/test_outline_revision.py` + `reference/managed-outline-protocol.md`。
- **兼容入口接线（保留 1.3.3 预检/NEXT= 路由）**
 - `save_outline.py`：原 `stamp_outline` + `write_text` 改为 `publish_legacy_outline`；新增 `--no-render`（publish 成功后跳过后续预检路由与 `pipeline_tail`）。
 - `patch_outline.py`：`_finalize` 经同一发布路径；`--no-render` 跳过 coverage 复检与链式 `pipeline_tail`（仍尊重 `AIPPT_NO_CHAIN=1`）。
- **本分支适配（相对 tip 纯合入）**
 - Python 3.10：`Path.is_junction` 仅 3.12+，补 `_is_junction` 兼容层。
 - tip `validate_outline(..., normalize=False)`：本分支无该参数且默认会 `autofix points←desc`；草稿校验期临时禁用 `autofix_outline`，避免薄 points 回写后再被 `_point_format_errors` 硬拦 patch。
 - tip 缺 `coverage_gate` 时 postprocess 硬失败；本分支仍 WARN fail-open；`publish_legacy_outline` 缺校验器仍 `runtime_not_ready`（不落盘）。
- **未合入（刻意）**：tip 的 `delivery_receipt` / `source_archive` 及对 `ingest_source` / `parse_all` / `pipeline_*` 的全链改造；服务端 `presentation-materials` / `document-parser`。需另开任务。
- **版本面**：`VERSION` / `SKILL.md` metadata.version / `PACK_INFO.txt` → `1.3.4`。
- **验证**：`python -m unittest test_outline_revision`（scripts 目录）15/15 通过；已同步 electron-dev / `~/.mobilework/skills/ai-ppt-generation`。

## v1.3.3 — 2026-09-30（上下文瘦身：单读源 + 禁双读/重读 + 删 kdocs playbook）

- **根因（v1.3.2 双活单实测，DB part 级取证）**：两个任务把 `source.txt`（21k）与 `source_map.txt`（19k）**各整读一遍**、compaction 后又**各重读一遍**（任务A 40k×2 死重），直接顶爆上游上下文上限（ContextOverflowError ×3，其一挂死需外踢）。指令源头是 boot OK 行同时点名两个文件——模型照单全收。
- **步骤2 单读源定案 = `source_map.txt`（只读一次）**：boot OK 指令与 `_next_step.txt` NEXT= 统一改为「宿主 Read source_map.txt（每页工单+原句+挂图标记，唯一读源，只读这一次）」；`source.txt` 定性为**脚本资产**（coverage/候选池机器消费），模型全程禁 Read，缺句兜底=`Grep source.txt` 定向取行。信息零丢失：工单、桶原句都在 map 里。
- **source_map 桶补挂图标记**：`coverage_gate.source_map` 按 L 行号把 `[image_file]` 标记归入对应桶（活单实测 19 标记归桶 15，余在题注区由 img_desc.json 承载）——语义挂图不再依赖 Read source.txt。标记不计权重、不进 coverage 句池，coverage 数字零变化。
- **三铁律/压缩恢复收紧**：`pipeline_state` 三铁律第1条改「source_map 只读一次；source.txt 禁 Read；缺句 Grep」；恢复链禁重读清单加 source_map.txt；SKILL.md 料不二读/压缩恢复/内容保真/骨架指引同步改口径（原「source_map P 段照抄」提示语全部改为「旁边候选行/补句行照抄，缺席 Grep」——gate_waves/patch_outline/coverage_gate 六处）。
- **诊断行文件名截短**：`pipeline_tail` HANG_DIAG unhung 列表与 SLOT_MATCH_MOUNT 行长文件名（s1_<40字>_image_10.jpg）截短为 img10.jpg 形式（活单实测两段白烧 3-4k）；全名仍可查 image_names.txt。
- **本技能自足（Hard 新增）**：SKILL.md 禁止用 skill 工具加载其他技能（活单实测多余加载白烧 6-14k）。
- **kdocs 专家包删两个 playbook**（`kdocs-ppt-creator-kdocs-ppt-creator` 12KB + `kdocs-ppt-creator-common` 4KB）：内容已被 agent md（24KB 常驻系统提示）全覆盖，属重复层；expert.json manifest 重生成、专家版本 1.1.65→1.1.66。

## v1.3.2 — 2026-09-30（安全审查高危项根治：VL 凭证改经 mobilework_auth 注入，技能零网络取凭证）

- **删 `scripts/fetch_vl_config.py` 与 runtime 缓存链**（安全审查高危项：硬编码内网网关 + 明文 HTTP 传 Token 的代码整体移出技能包）。技能内不再有任何网关地址、登录 token 读取或配置解密逻辑。
- **凭证改由客户端鉴权链交付**：SKILL.md frontmatter 声明 mobilework 鉴权合同（`authSkillId=ai-ppt-generation`、`requires.tools=[mobilework_auth_request]`、`requires.env.requiredAll=小写5键`+purposes）；模型进步骤3（VL）前调一次 `mobilework_auth_request`，客户端经云端 client-config resolve 代取并注入 `juzhi_*`/`qwen_vl_*` 小写环境变量（键名与云端现存小写配置一致，模块名=authSkillId）。
- **`vl_config.py` 重构为 env-only**：小写注入变量 > 大写 `JUZHI_*`/`QWEN_VL_*` 运维逃生口 > 空配置降级（describe_images 原生降级不阻出片）。零文件 IO、零子进程。对外导出五常量签名不变，消费方零改动。
- 配套：`pack_mobile_work.py` 排除名单保留（防旧明文/缓存回流）；`describe_images.py` 文档头同步。旧 `fetch_vl_config.py`（v1.3.0/1.3.1 线）在云端未迁移的存量安装上仍可独立运行，不受本版影响。
- **PyMuPDF（AGPL）整体移除（安全审查中危项）**：PDF 解析栈改用客户端 bundled pdfplumber+Pillow（markitdown[pdf] 官方依赖，MIT，零新增依赖）。`ingest_source.py` 新增共享 `decode_pdf_image`（DCT/Flate/SMask/CMYK）并重写 `ingest_pdf`；`parse_all.py` 四处改造（`_extract_pdf` 文本、`_image_wh` 改 PIL、内嵌图提取块改 pdfplumber+像素级 md5 去重、`_extract_docx` 的 pymupdf 死代码回退删除）；`describe_images.py` `image_wh` 改 PIL；`requirements.txt` 删 pymupdf、`selfcheck.py` 依赖清单换 pdfplumber。实测 59 页 deck PDF：文本 25603 字符、提图 11 张，与 fitz 版像素尺寸多重集完全一致；JBIG2/JPX/Indexed 等罕见滤镜 WARN 跳过不阻出片。
- **低危项收口**：⑤删除 `assets/_css/` 6 个死 css（scripts/vendor/templates/references 零消费方，HTML 预览时代遗留，仅 postprocess 注释提及）；⑥`requirements.txt` 全部 `>=` 改 `==` 精确锁版（版本=客户端 bundled Python 实装版：python-pptx 1.0.2/Pillow 12.3.0/XlsxWriter 3.2.9/bs4 4.15.0/python-docx 1.2.0/openpyxl 3.1.5/httpx 0.28.1），零行为漂移。
- 依赖：客户端需含聚智 VL 小写 5 键注册表（`packages/mobilework-auth/src/constants.ts`，feature/vl-auth-registry）；云端需 `ai-ppt-generation` 模块小写 5 键（uat 已有）。

## v1.3.1 — 2026-09-28（活单 ses_f19fc2de 复盘：诊断临时文件治理 + 压缩恢复硬指令化）

- **A 诊断临时文件「写完即用、用完即删」**：根因=模型自写脚本 dump `_diag_*`/`_p13_struct.txt` 类结构文件再 Read 回上下文，上下文冲到 92-98k/125k → 2 次 compaction（每次 4-5min）+ 4 次 preflight 拒绝。三层修：①SKILL.md 新增规约——查结构用 `Grep -n + head_limit` 定向查 outline.json，禁自建诊断文件；确需落盘一律 `_tmp_` 前缀且同回合写→用→删；②`pipeline_state.cleanup_tmp_files`——每个脚本出口（write_next_step 汇点）把工程根残留 `_tmp_*` 挪 `_trash/`（不直删留审计；`_patch_*` 契约文件不在此 glob）；③`handoff_pack` EXCLUDED_PROCESS 加 `_tmp_*`/`_trash` 不进交付。
- **B 压缩恢复硬指令化（恢复后第一条命令=执行 NEXT=）**：根因=旧措辞只说「第一步 Read _next_step.txt」，压缩后模型读锚文件又迷走 17min。SKILL.md 压缩恢复段改三步唯一合法动作链（读锚 → 立刻原样执行 NEXT= → 按输出走；禁先读 outline/validate_last/诊断文件全文、禁重新规划、禁宣告式文字）；`_next_step.txt` 头部由 `write_next_step` 写入同一动作链 ANCHOR（锚在文件里，compaction 压不掉——比 SKILL.md 正文位置更可靠）。
- 基线说明：本批落在 v1.3.0 线（deploy/ai-ppt-skill/devv130/rel0109）。已知欠账：client 主工作树 (#feature/aippt-generation) 停在 v1.2.11 未含 v1.3.0；且四副本 SKILL.md L173/L179 仍是 L 批前旧政策文本（L 批 SKILL.md 同步当时拍板「跑完再同步」未执行，v1.3.0 在未同步基线上构建）——待用户拍板后补。
- 验证：pipeline_state/handoff_pack py_compile 过；`write_next_step` 头部三行动作链 + `cleanup_tmp_files` mv 行为单测（临时目录 `_tmp_x` → `_trash/_tmp_x`）。

## v1.3.0 — 2026-09-28（安全审查：VL 凭证云端拉取，拔包内明文）

- **凭证不再随包分发**（安全审查要求）：新增 `scripts/fetch_vl_config.py`——运行期用**当前用户**登录 token（`~/.mobilework/report-token.json`，uat 为 `~/.mobilework-uat/`，`MW_REPORT_TOKEN_FILE` 可覆盖）POST 网关 resolve 接口（`/ota/management/api/v1/api/mobilework/client-config/v1/resolve`，`MW_CONFIG_RESOLVE_URL` 可覆盖，`MOBILEWORK_ENV=uat` 分流网关），按配置接口加密算法 v1 解密（HKDF-SHA256 + AES-256-GCM，salt 32B/iv 12B/tag 16B 不截短、AAD=info+`\n`+requestId、返回键与请求键**完全相等**校验），写 30min TTL 的 `vl_skill_config.runtime.json`（`MW_VL_CONFIG_TTL_SEC` 可调，绑定 `_token_sha256_8` 指纹）。退出码 0/2(token)/3(网络)/4(协议)，token 不打印不落盘；stdout 只出键名摘要。
- **vl_config.py 加载链重构**：env 覆盖 > runtime 缓存（新鲜+token 绑定）> 子进程自动拉取（同解释器，45s 上限）> 全失败空配置降级。`describe_images.py` 原有降级不变：无凭证 → img_desc 仅文件名+尺寸存根，出片主流程不阻。
- **拔明文**：`pack_mobile_work.py` 打包名单排除 `vl_skill_config.json` / `vl_skill_config.runtime.json`；仓库 `git rm --cached` 明文配置（此前被误跟踪）；`vl_skill_config.json` 本地读入保留一个过渡版本（stderr 告警 deprecated，下版移除），example 不变。
- **验证**：uat 全链实测通过（拉取 0.6s → 解密 5 变量 → 与既有明文逐字节一致 5/5）；缓存命中/缓存缺失自动拉取/断网+prod 未上线三链路行为符合设计（第三档 21s 超时后降级空配置，TTL 内不重试）。prod 云端功能未上线，期间 prod 环境 VL 自动降级（文件名挂图不受影响），上线后即通、无需改技能。
- 兼容性：`JUZHI_*`/`QWEN_VL_*` env 覆盖语义不变；`vl_config` 对外导出五个常量签名不变，`describe_images` 等消费方零改动。

## v1.2.10 — 2026-09-23（K 批：coverage ERROR 硬拦回转 + 章均衡机械解法 + stub 前置 validate）

- **coverage 政策回转（用户拍板「技能侧对于缺失的情况要是 error」）**：v1.2.6 的 ERROR=0 + 波数降级（1 波后降 WARN 放行）实证代价过大——C 任务 0.739、D 任务 0.63 带残出片（26%/37% 源文丢失）。现 `DEFAULT_ERROR_AT=0.85`（好 deck ≥0.9 校准线，0.67 拦不住）硬拦；content_coverage_gate 的 wave_cap 降级通道整体删除（coverage/补句永不降级，保真优先于保交付；wave_cap 参数保留仅为签名兼容）。is_fidelity_error 留给 pipeline_run 探针。
- **章均衡机械解法（postprocess `_chapter_balance_hints`）**：covers ERROR 的 hint 此前带写死示例 `{"7":{"chapter":2}}`，弱引擎照抄到错误页号（D 任务实证：孤单章实为 ch3=P9，模型照示例打了本就合规的 P7 还夹带非法 variant 字段）。现在从 outline.json 机械算出答案——中段孤单章 ← 页数较多邻章（≥3 页）的相邻页划入（并入会消章引发重编号，划入不会），ACT=照抄勿改；算不出退化为通用写法（写死示例删除）。
- **变体槽位 stub 前置 validate（postprocess layout_svg_gate_errors）**：sections 数不足变体槽位（二栏页-陈述/前后对比需 2、三栏页-* 需 3）渲染出「补全 points[]」占位 stub，此前只在 convert 被 svg_quality_lite 拦（C/D 任务 04b/05b/11b/13b 实证，validate 全绿假通过）。现在 dry-render 后正则检 stub → validate ERROR + 重分区指令（points 原样重分区，内容禁新造）；非表格/图表页 render 失败不再误报（早退条件放宽）。
- **源句复用 advisory 停用（用户拍板「只要求内容没有缺失，不要求保真——弱模型做不到」）**：content_coverage_gate 的 reuse <0.5 WARN 注释保留停用（弱模型做不到原句复用，只添噪音、拖轮次；等模型能力提升后去掉注释即恢复）；coverage ERROR 与「补句原句照抄」机械指令保留（照抄是弱模型最快路径，服务耗时目标）。reuse_report 留作 CLI 诊断。
- 实测：C 任务（coverage 0.739）出 ERROR + 补句工单 5 条 rc=1，WARN=0；部署三副本重放同步（grounding 3 处 + 候选删 7 行）、compile 过、pycache 清。

## v1.2.9 — 2026-09-23（J 批终版：无截断红线全量落地 + tag 预算放宽）

- v1.2.8 迭代收口为正式版：①栏标题超预算=validate ERROR（提炼压缩指令，禁截断）——步骤轨预算按栏宽 30 字、漏斗 15、甘特 14；②渲染器零 soft_cut 兜底（含 tag 药丸 7480/8035），超预算空串由 svg_quality_lite 出片门兜拦；③`_TAG_BUDGET=14`（用户要求放宽：药丸实宽 chars_fit(cw-32,13)≈15-17 字的安全下限，页级+节级 tag 双 gate）。
- 验证：14/17 字 tag 触发 ERROR 且路由进 per-page hint；B 任务真实 outline 零误报；金标 47/47 strict 复验通过；两任务成片 38 张 SVG 空 <text>=0。

## v1.2.8 — 2026-09-23（J 批：轨道标签空 <text> 根治——栏宽预算主修 + 模型提炼前置）

- **根因**（ses 13-21-19 auto 卡死实证）：三栏页-步骤步骤轨标签写死 8 字预算，12 字栏标题被 clip_label 按契约清空（"放不下返回空串=调用方丢弃"），但该处圆点必画、标签无条件渲染 → 空 <text> → svg_quality_lite 拦 convert，auto 宿主看不懂 → 空转 20 分钟。同族无条件渲染点：漏斗层级（layout_funnel_stages）、甘特阶段卡（layout_gantt）。
- **主修（beta_layouts）**：步骤轨预算按栏宽算（chars_fit(368,11)≈30 字，12 字标题完整显示）；漏斗/甘特原本按宽算预算，加 soft_cut=True 兜底——截断只是最后防线，不是常规路径。
- **前置提醒（postprocess）**：_RAIL_TITLE_BUDGETS（步骤 30/漏斗 15/甘特 14）+ validate WARN「栏标题 N 字超预算 — patch 时提炼压缩到 N 字内（保关键语义改写），不要等渲染截断」——模型提炼优先，机械截断垫底。
- 金标 47/47 strict 通过（改动只影响超预算标签，金标本就合身）；部署三副本重放同步、compile 过、pycache 清。
- **红线收紧（用户拍板）**：禁止一切渲染截断——栏标题超预算=validate ERROR（提炼压缩，如「场景一：运行时安全防护」→「运行时防护」），渲染器不加 soft_cut 兜底，超预算空串由 svg_quality_lite 出片门兜拦，两级门都指向「模型压缩」。金标 47/47 复验通过；审计 clip_label 83 调用点，遗留候选：icon 药丸 tag 两处 soft_cut（7480/8035，D 批截断降级）待拍板是否同改 ERROR 前置。
- **tag 药丸同红线**（用户拍板「改」）：beta_layouts 7480/8035 去掉 soft_cut 截断降级；_TAG_BUDGET=14（药丸实宽≈15-17 字的安全下限） + validate ERROR（页级+节级 tag 超预算→提炼压缩指令，路由进 per-page hint）。实测 14/17 字 tag 触发、B 任务无误报、金标 47/47 复验过。



## v1.2.7 — 2026-09-23（I 批：章号回退路由 + 数字门单位分家降噪，零宿主耗时新增）

- **章号回退 contiguity ERROR 路由**（postprocess）：`page.chapter not contiguous`（runs 回退如 [1,2,3,4,3,4]）此前匹配不进 PATCH=CHAPTER 过滤器 → "no P<n> ERROR lines parsed" 死胡同，auto 宿主盲修绕 3 轮（ses 13-21-19 实证）。ch_lines 过滤器加 "not contiguous"；新增 `_chapter_runs_detail` 输出 runs→页段明细（ch1=P1-P4, ch4=P6, ch2=P7-P8…），ACT 指令=回退段页只改 chapter 字段。
- **coverage_gate 数字门单位分家放行**：源文表格「裸数+表头单位」（| … | 90 | 45 | 15.34 |，单位距数据行 20+ 行）被整串匹配误报编造（47 个假编造实证）。新增 `_unit_split_hit`：裸数所在行含单位、或所在表格块（连续含 | 行）内含单位即放行；单位必须非空，防「裸数在源文就过」的真编造漏网。WARN 文案改「数字（百分比/金额/人天）」。
- 实测（ses 13-21-19）：假编造 47→4，剩余 4 个（177.28万元/1040人天/395人天/693.43万元）均真不在源文（自算数，正确拦截）；999.99万元 负例仍拦。部署三副本重放同步（grounding 3 处 + 候选删 2 行）、compile 过、pycache 清。

## v1.2.6 — 2026-09-23（H 批：横幅候选移除 + 自算汇总分类，均 WARN 级零宿主耗时）

- **三栏页-横幅 候选移除**（仅部署三副本，同步重放程序新增删 1 独立行）：横幅变体语义是承接横幅，弱模型误用作开篇总述页渲染出「横幅 · BANNER」大标签（ses 13-13-00 P1 实证，人工返工 20 分钟）。SSOT/金标不动。
- **coverage_gate 自算汇总分类**（WARN-only）：被标记金额/人天 = 源文任两数字之和（±0.005）→ 单独「自算汇总提示」建议改用源文原句分项表述（实证：583.99+109.44 被自算成 693.43万元）；不与编造混报、不拦不触发 patch 波。
- 实测：693.43万元 正确归自算汇总；999.99/1271.26/3426人天 不误报。部署三副本 compile 过、pycache 清。

# ai-ppt-generation 版本改动记录

> 自 v1.1.0（2026-09-22）起记录每个版本改动。四副本 SSOT = 本目录（deploy/发布池
> junction 同文件）；client repo postprocess.py 保留既有 0921 策略差异（grounding
> 默认开关、通栏配图名单），其余文件与 SSOT 逐字节一致。

## v1.2.5 — 2026-09-23（G 批：render gate 路由 + 稀疏表格 + 整串表格行 + 章隔页出片门）

> ses 09-55-47 收尾三连修：v1.2.4 后 validate 已过但 convert 连撞两门
> （[缺] 占位门、空壳 PPTX 门），且「render gate failed」ERROR 仍被当普通
> fields 补丁路由误导模型改内容。全部本地机械逻辑零模型调用。

- **B render gate failed 路由专路**（postprocess.emit_validate_patch_hints）：
 含「render gate failed」的 P<n> ERROR 从字段路由拆出，落独立
 `PATCH=RENDER 重验` 块——ACT=禁止改 sections/points/table_data/variant，
 直接重跑 THEN= pipeline_tail（引擎可能已热修，重跑即过）；复现才按
 ERR 行原样上报引擎 bug。纯 render ERROR 场景不再落「no P<n> parsed」
 死胡同文案。
- **C 稀疏表格源头修剪**（postprocess.normalize_page_table，save 预检与
 patch 复检共用咽喉）：全空行整行删；表头空且该列全部单元格空 → 删列
 （表头镜像同步）；全表皆空不动（留给门禁报缺数据）。与 v1.2.4 渲染层
 空格守卫双层防护。
- **整串表格行识别**（beta_layouts.table_rows_from_brief + layout_table_insight
 列宽探测）：宿主把 table_data 行写成「维度 | 格 | 格」整串（ses 09-55-47
 全部 4 个表格页如此）——旧版只认 dict/list，真实数据行被静默丢弃，落
 sections 兜底渲染整行 [缺]（v1.2.4 崩的空格 '' 同源），还撞 convert
 [缺] 门。现按 legacy desc 同口径 split("|") 识别。实测 P5/P7/P9/P11
 正文字数 115-124 → 255-368，[缺] 清零。
- **章隔页出片门扩容**（postprocess.verify_pptx_slide_content + convert）：
 空壳门只容 2 页 thin（cover+ending），4 章隔页 deck=6 thin 被误拦——
 出片成功、回执 done、rc 却=1，锚点停在步骤4。convert 按 svg_output
 章页数（*a_chapter.svg）传 extra_chrome 扩容；内容页 thin 依旧全拦
 （无章页时行为不变）。
- 回归：合成夹具（空行+空列+带表头空列不误删+全空表不动）全过；路由
 实测 render ERROR×4 + 混合 fields/章级 ERROR 分流正确；出片门
 extra_chrome=4 过 / =0 仍拦。金标 47 变体 strict=True 全过（整串行
 识别不动几何，无需重签）。postprocess.py 五副本同步（部署三副本照
 v1.2.3 程序重放 0921 策略差异），beta_layouts.py 四副本逐字节。
- 现场：ses 09-55-47 热更后重跑 pipeline_tail——18 页 pptx 导出成功
 （9.1MB），回执 done、missing 空。
- 记录待办 A（用户拍板暂缓）：超容量 TODO 机械消解——拆条（分号/句号
 边界原句拆 2 条）+ 机械换短句（池内选放得下的单句），两者皆败才回
 落模型；可把宿主 30-60min 压缩循环变 3 秒脚本。

## v1.2.4 — 2026-09-23（热修：表格页-洞察空数据格崩整页）

> ses 09-55-47 实证：宿主写的 table_data 带大量空数据格（首行即 4–6 个），
> `layout_table_insight` 对空格 `format_point_lines("")` 返回 `[]`，`lines[0]`
> IndexError → P5/P7/P9/P11 四页 render gate failed，validate FAIL 出片
> incomplete。修复：空数据格不渲染文本（`continue`）。金标 47 变体回归全过；
> beta_layouts.py 五副本已同步（运行时副本热更，任务下次 validate 即吃到）。

## v1.2.3 — 2026-09-22（F 批：{t,d} 空壳内容事故闭环——归一+门禁+路由+回执）

> 活单 ses 17-18-27 实证：宿主把要点写成 `{t:标题, d:正文}` dict——识别层只认
> title/desc 键，51 条要点被渲染器静默丢弃，9 页出「补全 points[]」空壳
> （110–164 字），`_final_result.json` 却回 done/PASS。三层全盲：归一层不搬、
> 渲染层不认、门禁层跳过。本批四层封堵 + 回执保真，全部本地机械逻辑零模型
> 调用，耗时不变。

- **F1 points 格式归一**（postprocess.normalize_points_shapes，挂
 heal_outline_schema——save/patch/autofix 共用咽喉）：sections[].points /
 page.points 里已知键 dict（title/label/head/t + text/desc/body/content/d）
 机械搬平为「标题：正文」字符串；渲染器三处同源解析（points_of /
 body_list_of steps / split_point_title_body）补认 t/d 键兜底。
- **F2 门禁补盲**：`_point_flag_detail` 对解析不出文本的非字符串/未知键 dict
 条目记 shape ERROR（旧版 `if not text: continue` 静默跳过=空壳放行）；
 `svg_quality_lite` 新增字面占位门（「补全 points/desc/tags…」渲染成正文即
 ERROR，0922 实测 9 页全中、金标 47 变体零误报）+ 密度哨兵（内容页正文
 <150 字 WARN 不拦——表格/图表金标变体可低至 110 字，拿不准不硬拦）。
- **F3 patch 路由修复**（emit_validate_patch_hints）：章级 ERROR（"chapter 2
 covers 1 pages" / "need chapters"）无 P<n> 前缀，旧版落「no P<n> ERROR
 lines parsed」死胡同逼模型整本重写；现给 PATCH=CHAPTER 具体写法
 （pages[].chapter 归并 / 根级 chapters 补章名，与批修共用 _patch_all.json）。
 另加 SCOPE 行：未点名页/字段禁改（补丁波越界重写 variant 纯烧时）。
- **F4 费用数字门 + 回执保真 + 版式单调哨兵**：coverage_gate 金额/人天
 （X万元/X人天）未见于源文 → 数据真实性通道（年份 19xx/20xx 出 advisory
 降噪、金额裸数碎片不重复报）；pipeline_tail 终局回执新增
 `page_text_chars`（每页正文字数）+ `thin_pages_lt150`（空壳页回执可辨）；
 save_outline 连续≥3内容页同变体 → WARN（提示 patch 单页换版式，不拦）。
- **金标**：`visual_standard --check` 47 变体 strict=True 全过（本批不动几何，
 无需重签）。五副本同步：SSOT → ai-ppt-skill / kdocs / 运行时 .mobilework；
 postprocess.py 首次跨策略同步——机械搬平 F1/F2/F3 后重放各副本既有
 0921 差异（grounding 默认关 + 通栏配图名单缺席），行为差异仅剩策略两项。
- 回归：ses 17-18-27 真实 outline.json 验证——51 条 {t,d} 全部搬平、渲染器
 两层识别、9 空壳页全部被新门拦下、章级路由输出具体 patch 写法。



> 依据《Skill／应用提供方与客户端责任划分》（2026-09-22）提供方清单 S3-S8 落地；
> 同批清理 inner-browser 五工具引用（MW 0929 去 browser 上线）。

### S4 解析失败契约（parse_all / ingest_source）
- `parse_all`：全部来源失败 → **非零退出**（原仅 WARN、尾部无条件 return 0，
 空料带病出片根源之一）；部分失败保留好源继续，result JSON 新增
 `sources_total/sources_ok/failed_sources/image_extract_failed/partial`；
 失败占位文本 `[解析失败：…]` 不再写进 source.txt 正文（错误与正文分离）；
 **零内容门**（复核补强）：全部源「成功」但正文/表格/图片全空（空文件/
 损坏不抛错）→ 非零退出，正文计数剔除「# ===== 来源 N」标题行。
- `ingest_source`：零有效产出（无正文无图片）→ 非零退出；`ingest_path` 返回
 成败，stdout OK 行附 `failed_sources` JSON。
- 新增 `scripts/_smoke_failure_contract.py`（A 全失败非零 / B 部分失败不漏
 正文 / C 零产出非零 / D 零内容非零 四用例）。

### S5/S7 终局验收 + 交付清单
- `pipeline_tail` 新增 `_final_acceptance`：终局回执 `_final_result.json`
 （`stages[]` 阶段记录 + `final{status: done|degraded|incomplete, checks,
 missing, recoverable_stage}`）；convert 失败不再裸 SystemExit，改落
 incomplete 回执后 rc=1；validate 失败分支同样落回执；**PPTX 内容检查**
 （复核补强）：zip 数 slide 页（0 页=损坏/空壳 → incomplete）。
- `save_outline` / `patch_outline` 过检落盘后 append `outline`/`patch` 阶段
 记录（同阶段重跑只留最新）。
- `handoff_pack` 打包生成 `DELIVERABLES.json`（final=最终 pptx /
 supporting=评审材料 / excluded_process=过程文件名单）；**final 为空 →
 rc=2**（过程产物不算交付完成）；`_final_result.json` 随包拷贝。

### S6 环境自检 + 最小样例
- 新增 `scripts/selfcheck.py`：依赖 import+版本清单、平台/UTF-8 检查、
 最小解析链路（消费 examples/minimal）；rc 0/1/2=通过/缺依赖/链路失败；
 SKILL.md 依赖节接线「环境异常先 selfcheck，禁止临场猜着装」。
- 新增 `examples/minimal/`（input.md + README 端到端冒烟说明）。

### S3 提示词：失败恢复路由重写（SKILL.md / MOBILE_WORK.md / from-source.md）
- 删「失败立刻换脚本」泛化总纲（机械换脚本、生成器越写越长的病灶指令），
 改为固定恢复顺序：症状表既定动作 → 机械修复链（fix-hangs→fix_slots→
 fix_points）→ 复检 validate → 仍无解才按点名改内容；**禁止新写解析/拼接
 脚本**。速度表第 4 行同口径更新。
- 新增症状行：`parse_all`/`ingest_source` 非零退出=解析契约报错（换源/补
 材料），不是工具坏了。
- 验收收口：交付回报必须附 `_final_result.json` 终局回执，degraded/
 incomplete 附 missing 清单。

### 去 browser（inner-browser 五工具，MW 0929 上线配套）
- SKILL.md / MOBILE_WORK.md / from-source.md 的 `browser_eval` 反面案例
 措辞全部改为「宿主浏览器工具失败」通用禁令，不再出现工具名。

### 其他
- 删除四副本仓根陈旧 `PACK_INFO.txt`（打包时由 pack_mobile_work.py 自动
 生成进 zip，源文件无消费方）。
- 同步：本批全部文件四副本整份（postprocess.py 未触碰，client repo 既有
 策略差异不变）。

## v1.2.2 — 2026-09-22（E 批：联网搜索放开并行/次数，显式指名 mobilework_search）

> 用户拍板：`mobilework_search` 搜索**可并行、不限并行数**，**取消「最多
> 2 次国内搜」次数上限**；放开处一律显式指名用 `mobilework_search`。
> 保留不变：材料已够（实质正文+文档图≥3）禁止为补画面/叙事联网的 Hard
> 门、失败不重试不换工具、禁 Google、`fetch_urls.py` 抓取机制（2–4 URL）。

- **SKILL.md**：「取文」行串行→可并行不限并行数、删 2 次上限；速度表
 第 3 行「串行搜图/搜叙事」→「并行（不限并行数）」；「材料已够禁联网」
 Hard 例①改为「用 `mobilework_search` 国内搜索补真数」。
- **from-source.md**：搜索调用规则/典型触发/流程步骤同步去串行、去次数
 上限、指名工具；耗时边界改为「并行（搜索与多 URL 抓取）只压缩串行
 等待」。ai-ppt-skill 副本仅定点手术（保留其「信息不足即可联网」策略
 分歧），其余副本整份。
- 同步：SSOT → ai-ppt-skill / kdocs / **运行时副本
 `C:\Users\ROG\.mobilework\skills\`**（mw 客户端实际执行路径）。

## v1.2.1 — 2026-09-22（D 批：空 icon 药丸/垃圾 tag 出片修复）

> 活单 ses 14-05-56 成片复核实证：slide3（试用概述）/ slide9（业界比较）底部
> 标签药丸「有框有图标没文字」，slide10（问题二）混入垃圾 tag「Neo4j：2. Neo」。
> 证据链：SVG↔PPTX XML 逐条 diff 零丢失 → 生成层实锤（SVG 里 `<text>` 元素为空）。

### 空药丸根因链（两层缺陷叠加）
- `beta_layouts` 二栏页-架构左栏 tag chip 调用 `clip_label(tag, …)` 默认
 `soft_cut=False`：超预算**返回空串**（text_fit 既有契约）；
- `svg_icons.icon_chip` **没有空标签守卫**（只挡超宽不挡空）：空串照样画
 rect+图标+空 `<text>` → 框和图标在、文字没有。
- 触发面：自动派生 tag 常见「标签：值前 12 字」形态（显示宽 ~12）vs 药丸
 预算 ~9 字 → 必然清空。

### 修复（四层）
- **icon_chip 空标签守卫**（svg_icons.py）：`raw` 为空 → 整个 chip 不渲染
 （与无图标版 `chip` 行为对齐），空药丸绝迹。
- **超长 tag 软截断降级**（beta_layouts.py 两处调用点）：`clip_label(…,
 soft_cut=True)`，预算字号 11→13 对齐 icon_chip 实际渲染字号（预算按
 `cw-32` 保守扣图标位）；超长 tag 退化成前缀+…，不再消失。
- **tags 源头净化**（beta_layouts.clean_chip_tag，tags_for_chips 咽喉点，
 全变体生效）：图注/编号碎片整条弃用（与 gate_waves.clean_pool_sentence
 同口径）；「标签：值」值部分是编号碎片 → 弃用（拦「Neo4j：2. Neo」类源
 文档碎片）；「标签：值」超长只留冒号前缀（「知识库管理：使用个人、团」→
 「知识库管理」）。
- **空文字门禁**（svg_quality_lite.check_content_placeholders）：渲染产物
 出现空 `<text>` 元素 → ERROR 拦下出片（正则带 `<(?!/?text\b)` 防相邻
 空元素吞并，tspan 有字不误报）。

### 金标与夹具
- **金标夹具图片补齐**：SSOT/kdocs 此前缺 `images/`（34 张金标 fixture
 图），渲染器读不到真实尺寸走几何 fallback——金标一直在「缺图」状态下
 签批；从 ai-ppt-skill 补齐后重签（如 func-share.png 635×400 实测纵横比
 vs fallback 16:9 布局差异 18 个变体）。
- 重签流程照旧：`--lock` → `--check`（47 变体 strict=True 全过，金标 0 空
 `<text>`）；SSOT/ai-ppt-skill/kdocs 三副本 scripts（svg_icons/
 beta_layouts/svg_quality_lite）+ images/ + visual_standard_49/ 整份同步，
 各自 `--check` 全过。postprocess.py 维持既有策略差异不动。
- 回归：ses 14-05-56 真实 outline 数据验证——slide3 药丸渲染
 「知识库管理」「场景闭环」；slide10 垃圾 tag 清零、「云空间内文件迁入」
 保留。
- 耗时：全部本地机械逻辑，零模型调用，生成耗时不变。

## v1.1.1 — 2026-09-22（C 批：内容缺失/垃圾总述/总述遮挡三问题收口）

> 活单 ses 14-05-56（cmint 13 页）实证驱动：P1/P6 空架子页带病出片、
> 总述混入「图2：」「2.豆包」类碎片、P4 总述第三行压进竖屏卡。

### 空架子页断供修复（内容缺失根因链）
- **wave-cap 不再饿死机械修复器**：`write_patch_hint` 的 points 家族 TODO
 照常产出（原「波数打完断供」让 fix_points 无骨架可吃 → P1/P6 空节出片）；
 coverage 家族维持 cap 断供（只有模型路由）。
- **空节也点名**：hint 与 `_section_fuel_errors` 撤「全空节跳过」口径——
 结构族（need>0）0 条节必须产 count/desc TODO 并报结构格子缺条；叙述族
 （need=0）维持旧规归 schema heal。变体补丁只换壳不带内容会被本门拦下。
- **fix_points 去重**：count/desc 照抄不再同节/同页重复同一句（池句先净化，
 已用文本集合 + 同页 desc 去重；desc 兜底按节标题 bigram 相关度选句）。

### 候选句净化（垃圾总述根因）
- `gate_waves.clean_pool_sentence`：图注/表注（图2：…）整条弃用、编号前缀
 （2.豆包／（1）…）剥净；hint 候选排序=节标题相关度 > 句末标点完整
 （450 桶截断半句降权）> 长度。
- **desc 质量门**（postprocess）：desc 命中图注/编号碎片模式、同页两节
 desc 一模一样 → fmt 错（junk/重复同样落 hint TODO 换句）。

### 总述遮挡修复（渲染层）
- `apply_page_overview`：desc→lead 提升只收 2 行预算内句子（版面只预留
 2 行；超长 desc 留原节由门禁换短句）。
- `lead_svg`：3 行 fallback 改 2 行截断省略号保险丝（几何完整性兜底）。
- **短正文不再双重套「要点：」**：`_promote_point_to_title_body` 对已带
 2–14 字冒号标题的短正文保持原样（原会产出「要点：知识库管理：…」）。

### 其他
- patch_outline.py 补 `import os`（0922 B2 引入的 NameError，链式
 pipeline_tail 必崩）。
- 同步：gate_waves/fix_points/beta_layouts/patch_outline 四副本整份；
 client repo postprocess 5 处断言补丁重放（策略差异不动）。

## v1.1.0 — 2026-09-22（相比 2026-09-18 版本的优化）

### 提速与稳定性（0921 批次，弱引擎 GLM 通道实测驱动）
- 大纲分片 PARTS_PLAN 2 页→3 页/part；source_map 桶文本 600→450 字；
 boot 巨型 OK 指令 ~700→~250 token；part 写后禁回读。
- patch_outline 过检后链式 subprocess 直接跑完整 pipeline_tail（省一轮
 NEXT= 决策回合）。
- 新增 `scripts/find_source.py`：弱模型附件路径试探空转的脚本化解法
 （cwd/祖先/~/MobileWork inbox 有界扫描）。
- 实测口径：30min 为目标值非保证；通道健康度是时长主导项（同任务 16min~3.5h
 差距来自上游通道与压缩，非管线本身）。

### 机械修复器与门禁自治（0921 三~五批 + 0922 B 批）
- **fix_points.py**（新增）：读 `_patch_hint.json` 机械消解要点 TODO——
 thin/band/count/desc=候选原句照抄、generic=机械非通名小标题、
 over=池内短句优先/子句边界压缩保数字 → 写 `_patch_all.json` → 链式
 patch_outline 复检；解不开自退 rc=3 走原模型路由。save_outline 预检
 失败处自动执行；hint 缺失/落后 outline 时自动重生成（自足）。
- **normalize_page_table**（新增）：表格字段别名归一——`table.headers/rows`
 →`table_headers/table_data`、`sections[].heading`→`section_title`、
 表格页 lead 空薄照抄 subtitle/最长 point（实测 13 错消 11）。
- save 预检加挂图槽门 + fix-hangs 逐页槽失配 pass（SLOT_MATCH_MOUNT
 关键词挂载，先于全局 floor 早退）。
- **fix_slots.py**（新增）：槽≠图残留收尾——图>槽时闲图搬缺图页、
 语义=图名与页文本 CJK bigram 重叠、否则落 `_slot_model_tasks.txt`
 模型微任务；fix_points 开头先槽后条接线。
- **B2 出片前硬门宽松档**：validate 失败先跑机械消解轮
 （fix-hangs→fix_slots→fix_points→复检）；只剩内容缺失类 ERROR
 降 WARN 出片并落 `_content_defects.txt`；AIPPT_NO_HARDGATE=1 可关。
- **B3 变体名单收敛**：拔「二栏页-通栏配图」（RENDERERS 47 变体里唯一
 不认的）+ postprocess 候选表 7 处 + variant_util 懒加载 RENDERERS
 交集过滤（mothers 保留）。
- **B4 desc 门**：去 `fuel<=2` 限制；write_patch_hint desc 判定上提
 （不受 points wave-cap 连坐）——缺 desc 从静默漏判变可机械消解。

### 门禁策略宽松化（0921 用户拍板：弱引擎优先成片观感+耗时）
- coverage 引用率 ERROR 线默认 0（WARN-only，AIPPT_COVERAGE_MIN 可恢复）；
 编造百分比降 WARN；grounding 默认关（AIPPT_GROUNDING=1 才开）。
- 保真红线全撤；容量/密度/结构/挂图门保留。
- 文字口径定案：≥3 条充足要点，宁要 3 条详细不要 6 条短；每节 desc
 必写一行总述。

### 0920 批次（0918 之后先期落库）
- 引擎侧反停摆/保真/耗时治理整包同步（client 336582911）。
- 密度时机论 + 槽位三级链 + 骨架密度缺口（711291e54）。
- 节标题 title 别名读侧双键认（777771f9e）。

### 渲染修复（0922，text_fit.py / beta_layouts.py）
- **栏标题自适应拉高**：超宽标题不再整条丢弃（原 `max_lines=1 +
 require_complete` 超宽返回空 → 「conftest.yml 环境配置」类标题消失）。
 wrap 到实际行数，色带按行数增高（每多一行 +18px），多行走整块居中；
 禁省略号、禁丢字。
- **标题换行判定预算与单行渲染预算同源**（右保留+徽章+图标同扣）：修
 「模型与Skill未纳管」明明一行放得下却被判两行。
- **wrap 拉丁词整体性**：断点落在 ASCII 词内 → 整词退回下一行开头
 （`c|onftest.yml` / `colorlog=|6.8.2` 类劈词清零；纯数字/小数走既有
 专路不受影响）。
- **换行标点回退容差 4em→1.5em**：修「行没填满就提前换行」；保住行首
 不带标点。

### cmint 配色定案落地（0922，用户六色口径）
- 六色外杂色清零：`#00A3B5` 全部移除；ACC=#76C5FF；CHART_COLORS 收敛为
 深蓝 #003A70 / 主蓝 #0070C0 / 亮蓝 #76C5FF / 深灰 #969696 / 浅蓝 #C6E8FF
 （四栏第 4 色先用 #C6C7C6 实测太浅，定稿 #969696）。
- 撤销「#76C5FF 蓝底一律 #FFFF00 黄字」特例：全部表面统一亮度反差，
 #FFFF00 不再进入渲染；色带标题/序号/徽章一律白字。
- **页总述（lead）黑色加粗**（16pt #000000/700，cmint 专属）；卡片内
 内容简介回灰常规（此前黑粗误落此处，用户更正：只改页面上方内容总览）。
- **策略/参考文件同步定案**：themes/cmint.json accent #0096DC→#76C5FF、
 secondary_accent #0445FE→#003A70；references/visual-quality.md 三栏
 跳色表拆出 cmint 行并记录六色定案与白字/黑粗口径（cmext 行保持原值
 不动）。

### 四副本对齐（2026-09-22）
- ai-ppt-skill、kdocs-ppt-creator 副本与 SSOT 全量一致；补入
 `find_source.py`。
- client repo：补齐 0921 第四批 `normalize_page_table`、0921 第三批
 `_mech_pick_or_concat` / `mech_fill_page_points` / `_sec_render_surface`
 （develop 合并丢失，save_outline/fix_points 调用会炸）等 10 文件整份
 对齐；postprocess.py 仅重放纯新增函数，保留 0921 策略差异（grounding
 默认开、通栏配图名单）。

## v1.0.0 — 基线（2026-09-18）
- 6 模板（cmit/simple/tech/beta/cmext/cmint）SVG→可编辑 PPTX 全管线；
 门禁体系（coverage/密度/容量/结构/挂图槽）、wave-cap 打回波上限、
 _patch_hint 骨架等此前批次见 git 历史与 docs/fix-records。

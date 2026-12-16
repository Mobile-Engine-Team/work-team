# 生成策略全集（写/查/修一律以此为纲）

> 本文件是 `SKILL.md`「策略总纲」三铁律的**细则层与唯一权威**：全流程门禁、修复路径、三大支撑机制、要点选句、压缩恢复、Todo 同步、图片策略、速度边界。改任何门禁/路径/阈值时**必须同步本文件**；其他文档（from-source.md 等）只留指针。

## 设计依据（为什么是这套策略）

- 0918 内容缺失事故：大纲覆盖源文仅 61% 而所有既有门全绿——密度门不测保真 → 补 `coverage_gate`。
- 0919 慢化事故：薄大纲过门再补=白跑+编造；prose-only 约束在上下文压缩后等于零（规则本身被压缩抹掉，模型自创 pages_*.json/merge 脚本/绕过 save）→ 一切关键约束必须**脚本强制**+**盘上产物承载**。
- 0919 往返事故：模型先压缩改写（PPT 短标语先验+版式挤压感）→ 烧完 VL 才被 validate 格式门弹回 → 压缩后凭记忆扩充（保真受损）→ 格式检查前移到 save。
- 弱模型实测规律：对 `NEXT=` 命令链逐字服从；对尾部 TODO/HINT 提示经常无视；给多条并行修复路会逐页空转。→ 修复输出必须**单路由**、Todo 动作**绑进命令链**。
- 能力铁律：**脚本管机器可判的事，模型管内容判断**——全局计数交集（节数==槽数==挂图数，每轮修一维破一维）由 autofix 机械解；表格/挂图/页数等格式契约由门硬拦；选句、密度、要点取舍等内容判断由模型全权。

## 三铁律（细则）

1. **料不二读**：`source.txt` 全文只在步骤 2 开头读一次；此后缺句一律从预检/validate 的「补句 L…（N字）原句照抄: …」行照抄。任何理由（含上下文被压缩）禁止重读全文——重读再次触发压缩，死循环。补料/恢复读 `source_map.txt`（小文件，按页带原文）。
2. **改不整本**：修内容只有三条路径（见下「修内容三路」）。禁止删 outline.json、禁止整本重写、禁止为修错重新 parse / 联网 / VL、禁止自创拼接脚本/契约外中间产物（`pages_*.json`、`outline_meta.json`、自写 merge .py）。
3. **贵操作只一次**：VL 一轮（只补已挂槽缺口图，S0/S1 免）；convert 一次（outline mtime 未变且已有 pptx 时 `pipeline_state` 门禁拒重转，`AIPPT_FORCE_CONVERT=1` 才可强转）。

## 四大支撑机制

- **A 料随页走**：`pipeline_boot` 写出 `source_map.txt`，每页 `P{k:02d} L 起-止 (权重)` 行下附该页源文**原句全文**（≤600 字/页）。作用：① 写大纲时每页 points 直接照抄对应 P 段（宁多勿少）；② 压缩后一次 Read 拿全料，不必重读 source.txt 也不必多轮补句。
- **B 边想边写**：每规划好 2–3 页立刻 Write 一个完整对象 `outline.partNN.json.txt`（≤8KB，`{...pages:[...]}`）。**规划落盘、不落对话**——对话里输出整份逐页规划长文是巨输出，巨输出正是压缩触发源（实测单步 22.7k token 触发两次压缩）。**写片之间禁止输出宣告式文字——下一个动作必须是 Write 本身**（0920 活单实证：写完 part03 口头宣告「现在写 part04」后提前收回合，空等 37 分钟）；boot 印 `PARTS_PLAN` 分配表把「写哪个 part」也变成机械答案。
- **C 产物溯源闸**：合法 `outline.json` 带 `_saved_by` 标记（save_outline / patch_outline / postprocess 落盘自动打）。无标记的 outline（手拼/自创脚本产物）一切下游 action（validate/scaffold/convert）直接拒。大赦：`save_outline.py --project <p> --from <p>/outline.json --replace-ok`（内容不变过 precheck+打标）。**0920 指纹层**：写盘点统一走 `pipeline_state.stamp_outline`，同时落 `_saved_digest`（内容指纹）——宿主直接 edit 已盖章 outline 不动 `_saved_by` 键、旧检查失明（早单 15 次 edit 绕过 56 分钟），指纹不符同样全下游拒绝（旧 outline 无指纹字段=放行，部署零摩擦）。**part 命名白名单**（同日）：`pipeline_state.collect_part_files` 只认 `outline.partNN.json.txt` 纯数字序号——压缩后自创的 `part01to03` 类命名不参与 merge 并点名（merge 是 pages.extend 无去重，吞进去=页面成双）。
- **D 进度锚（0920 · 规则随盘走）**：`pipeline_state.write_next_step` 把「三铁律速查 + 阶段 + NEXT= 命令链 + Todo 状态」写进 `<project>/_next_step.txt`——boot 初始写、parts 未齐/save 成败/patch 成败/validate 成败/交付收口各出口持续更新。依据：prose 约束在压缩后归零（0920 二次实证：压缩+溢出后模型重读 source.txt 全文、翻 recipes 与脚本源码找路），盘上小文件+命令链服从率极高。**零模型回合成本**：锚由脚本在自身执行内顺手落盘（毫秒级本地 IO），不给模型增加任何 Write 轮次——「平衡压缩不丢记忆 vs 耗时」的取舍点正在这里：贵的从来不是磁盘写，是多一个模型回合（每回合 30–120s）；把状态维护放进模型手里才是耗时方案。**锚是脚本出口的静态快照**（stage/NEXT 由调用方传入，出口之间会过期）——恢复时的动态真值由 `pipeline_run` 按**盘上产物**现算：它另感知「`_patch_all.json` 已写好未应用」（mtime 比 outline 新 → NEXT=直接 `patch_outline --patch-file`，勿重写；应用后 outline mtime 反转自动失效），压缩/断流打断在「Write patch → 跑 patch」之间时省一整轮重写，并对工程根契约外中间产物（自创 .py / `pages_*.json` / `outline_meta.json`）WARN 点名。

## 全流程 v2 总图

**预检前移是核心**：所有内容错误（保真+格式）在 save 落盘当场拦下——此刻 source 还在上下文，修复=照抄；越晚修越贵（validate 阶段=烧完 VL，压缩后=凭记忆编造）。

| 阶段 | 动作 | 门禁（脚本强制） | ERROR 修复路 |
|---|---|---|---|
| 0–1 boot | `pipeline_boot` 解析 | 产出 `source_map.txt`（料随页走） | — |
| 2 写大纲 | source 全文**只读一次** → 每 4 页 Write 一个 part（≤8KB；禁回读 part）→ `save_outline --auto-parts` | 落盘即**三合一预检**（见下节） | coverage<0.60 → 新增页 part + `--append-pages`；小缺口/多页 → `_patch_all.json` + `--patch-file`；单页 → `_patch_pN.json` + `--page N --merge-file` |
| 3 VL | `pipeline_tail`（ensure_img_desc 只补已挂槽缺口图） | S0 题注/S1 文件名免 VL；贵操作只一次 | — |
| 4 validate | `validate_outline` + `validate_layout` | 终检**兜底**：节级内容门（选句/密度/desc）validate 期降 WARN、槽位失配走 autofix 三级链（均见「密度与槽位」）；表格/标题/挂图红线仍硬；`validate_last.txt` 首行 ANCHOR＝剩余 ERROR 权威清单 | 红线 ERROR → 只给**一条**批修路；节级/槽位残留=WARN 放行留档 |
| 5 convert | scaffold + convert **一次** | mtime 门禁拒重转 | 改单页：`patch_outline` → `scaffold_page` → 一次 convert |
| 6 收口 | TodoWrite 全勾 → 回报 pptx/outline/svg_output 绝对路径 → 停 | 无目视栅格 QA | — |

## save 三合一预检（落盘即查）

`save_outline.py` 落盘后依次跑，任一 ERROR → exit 1（不进步骤 3，不烧 VL）：

1. **结构**：pages 非空、栏数↔sections 对齐、内容页≥4 写 chapters（2–6 章×2–4 页）、variant ∈ variants_allow、part 为完整 JSON 对象。
2. **保真**（`coverage_gate.py`，纯本地文本比对）：覆盖率 **ERROR<0.67**（`AIPPT_COVERAGE_MIN` 可调；0919 0.75→0.70、0920 0.70→0.67——弱引擎 near-miss deck 落点 0.67–0.698，每轮波 5–15min；0918 事故样本本口径测 0.706，两线都放行，事故级拦截靠深度红而非贴线）/ WARN<0.85；ERROR 行内联「补句 L…」原句（照抄修复，禁重读全文）；源句复用率 <0.5 WARN；源文/表格没有的百分比＝ERROR（数据真实性）。
3. **points 选句（写作指引，不设门）**：选句/薄点/密度不走脚本打回，六档阶梯（见下节）由模型自判；其他门点名的修复照 source_map 对应 P 段原句做。
3b. **密度（前移，与选句同家族共用波数额度）**：结构族格子缺条（`_density_need_for_variant`>0 且 fuel<need）与真空心 desc（fuel≤2 且低于族地板）= ERROR，文案=照抄活（补条照 source_map 对应 P 段原句 / desc 照抄整句；**池子枯就改填 desc**，禁编造、禁凑数稀释）。全空节归 schema heal 不点名。**validate 期同判形降 WARN**（见「时机论」）。

## 要点文字与选句（源文形态驱动 · 六档阶梯）

**设计依据（0920 用户反馈「要点文字太少」）**：固定字数带（正文<20=ERROR、>80=WARN）逼出两条坏路——短源句被**强制扩写**（=补写往返+编造入口，0918 事故路径），长源句被 WARN **修剪**。改为**源文形态驱动**：字数跟着料走，**扩写只保留一个场景**（料枯且点少，见第 5 档）。

**六档阶梯（步骤2 写 points 从上往下匹配，命中即止）**：

1. **料富收形**：源段原句普遍充实 → 只挑 **4 条最充实**原句（宁长勿多，不凑点数稀释）；点数 ≥4 即合规（≥结构族最高地板 4；条数地板只对结构格子，见「密度与槽位」），无上限门
2. **换句**：候选句太短、同 P 段还有更长的**未用**原句 → 换长句（零成本零风险，首选）
3. **拼接**：短句是关键事实（数字/结论）+ 同段有互补句 → 两条原句拼成一条（仍是照抄，不违反保真）
4. **宁多勿长**：并列枚举型短句（甲/乙/丙各自独立）→ 不拼，直接放多条短点 1:1 照抄（≤6，见版面容量）；全阶梯最省耗时档（零改写）
5. **保留（条件档）**：池子枯竭但**点数已足（≥5，宁多勿长已生效）**→ 保留短句，不强扩；**池子枯竭且点数 ≤4（要点不多+文字少）→ 必须扩写满足正文阈值**——全流程唯一保留的扩写场景，扩叙述不编数字（fabricated_numbers 门仍生效）
6. **压缩**：单条超版面容量 → 压缩保数字（保真规则明文允许的唯一改写形式）

**版面容量事实（渲染层 beta_layouts + 0920 tech 单实测）**：

- 换行算法贪心按显示宽度填满——**「单行填满再换行」已内建**（CJK≈1 字宽、ASCII≈0.55，混排自动适配），无需模型手动断行
- 实测单行容量：**宽卡（二栏 ≈560px）正文 44–46 字/行**、标题 ~39 字；**窄卡（三栏/四栏 ≈287px）正文 21–22 字/行**、标题 ~18 字
- 行高随文字量自适应、封顶 84px；`标题：正文` 行地板 66px；3 行填满后行内仅剩 ~8px（不够一行），无再利用价值
- **容量两态（0920 复核修正）**：**斑马行卡**每点 4 行正文（宽 ≈184 / 窄 ≈88 字，第 5 行才是截断线）；**栏式模式**（`use_cols`：通栏 KP 且点数<上限——**收形 4 点恰好落此态**）每栏 ~281px → 21 字/行 × 最多 3 行（th<72 时 2 行）≈ **63–84 字/点**。软上限 120 只适用斑马行卡；容量门必须按渲染模式取预算
- 行带装不下会**静默丢尾点**（pack 按 need 装不下即 break，validate 数 outline 看不出）→ per-point 容量门之外还需聚合预算（见「完整显示」防线 2）

**完整显示（用户红线：不加省略号、不允许突然截断；四层防线）**：

1. **容量门（主防线，save 预检+validate）**：与渲染同一 `wrap`/`chars_fit` SSOT，按变体族卡宽**与渲染模式**（斑马行 4 行 / 栏式 3 行×窄栏宽）算每条 point 换行行数（显示宽度单位），**超预算 = ERROR 点名压缩**——大纲落盘即结构性保证渲染零截断。**执行时机：validate_layout 里必须在 autofix 之后**（normalize 换 variant 会使按旧宽度算的容量失效）。**已实施（0920）**：`postprocess._point_format_errors` 重写（`split_point_title_body` 同源解析，dict `{title,text}` 绕过已堵）。**ERROR 出口=save 预检 / patch 复检**（源文在手=抄写题）；validate_outline / validate_layout 同判形走 `_point_flag_warnings` 降 WARN（时机论：validate 期源文已出上下文，逼补=凭记忆编）
2. **聚合预算 WARN**：Σ `estimate_numbered_point_h`（与 pack 同一函数）> 保守行带估值 → WARN 建议收点数/压缩——per-point 门不查总量，行带溢出会**整点静默丢**（不是截断，但同样是内容损失）。**已实施（0920）**：`postprocess._kp_overflow_warnings`（WARN 通道，validate_layout + save 预检打印）——点数>6、Σ 高度>5×`KP_ROW_CAP`、以及「未满一行且点数≥5」宁多勿长合规提示（保留即可无需扩写）；栏式模式只查点数
3. **渲染保险丝（兜底）**：KP 行绘制器**覆盖两处截断点**——`format_point_lines` 行数截断 **与** baseline pop 尾行裁剪（pop 是第二条静默截断路径，必须并入让位判定）。策略：先字号 11→10 重排（**`n_body` 按新行距 ÷12 重算**，否则降了字号还按旧行数画），仍超则**整点让位**（该点完整不画，行让给前点；**让位后编号用已画序号重编，防 1、2、4 跳号**——现存 title-drop 跳号顺带修）。点完整性优先：要么完整显示，要么不显示
4. **软上限（提示层）**：见下「阈值动态派生」

**阈值动态派生（宽度表单一来源 `beta_layouts.point_line_budget`；0920 定稿+复核修正，**已实施**——save 预检 / validate / 软上限 / 聚合 WARN 全部取数于此）**：

```
变体族 → 保守卡宽（二栏族 560→内容 520；三栏/四栏/侧图/未识别 287→内容 247 宁紧勿松；栏式单栏内容 245）
  每行字数     = chars_fit(内容宽, 11)              ← 与渲染同一函数，显示宽度单位：宽 46 / 窄 22 / 栏式 21
  恒 ERROR 线  = 0.55 × 每行字数                    ← 宽 ≈25 / 窄 ≈12（真薄，任何点数都拦）
  扩写线       = 0.90 × 每行字数                    ← 宽 ≈41 / 窄 ≈20
  软上限 WARN = 斑马行宽 120（用户定稿）/ 窄 80；栏式 84
  容量门 ERROR = wrap(正文, 每行字数) 行数 > 行预算  ← 行预算按渲染模式：斑马行 4 / 栏式 3
  栏式判定（门禁侧）：通栏/一栏/无栏前缀 且点数<6 → 按栏式收（宁紧勿松——门禁判不出真实行带）
  超窄变体（精确名优先于族判定）：双竖屏→8字×3行(cap24)；时序密阶段→9字×1行(cap10)；时序竖向→20字×1行(cap21)
```

- 正文底线（**按点数分流 × 显示宽度派生**；0920 复核修正：绝对字数是宽度盲——窄卡 12–19 字≈满行不显薄，宽卡同字数仅 1/3 行。用户的 12/19 即窄卡上的取值，单公式全族适用）：显示宽度 **< 0.55×每行字数 → 恒 ERROR**；**[0.55, 0.90)×每行字数 且 section ≥5 条 → WARN**（宁多勿长合规可保留、无需扩写）、**≤4 条 → ERROR**（要点不多+文字少须扩写）；`≤6` 裸口号落进恒 ERROR 线内自然被拦
- **超窄变体行（0920 视觉标准库实证补位）**：「二栏页-双竖屏」会被 `startswith("二栏")` 误入宽卡族——按 46×4 放行的正文到渲染层（右解读栏实为 5×124px 窄列，8 字/行×3 行）只能整点让位；标准库复测双竖屏 5 点全让位、密阶段 24 点全让位=整层空白（旧版是静默截断，同样违红线）。这三个变体按渲染实测列宽精确名入表（子串全目录唯一）；窄阶段 1 行预算宁紧勿松——此类母题本就是「宁多勿长」短并列短语场
- **门的解析已改用渲染器同源 `split_point_title_body`**（旧 `_point_has_title_body` 让 dict `{title,text}` 形式完全绕过检查的漏洞已堵；colon-split 与逗号晋升两套口径已统一）；旧镜像缺新接口时退回「cpl=36, 预算 4」保守口径（≈旧 20 字线），门不禁死
- 所有字数阈值以**显示宽度**为单位（ASCII≈0.55），与 `wrap` 同源——ASCII 密集正文按字符数查会绕过容量直觉
- 族级保守宽度（宁紧勿松）：save 时刻精确卡宽还不可知（受同页配图/图标列影响），取族内最窄典型值；渲染器不依赖此表；族名解析取「N栏页」前缀（「三栏页-主图配图」→三栏族）；侧图族（左文右图/左图右文）按窄 zebra，不进栏式
- `KP_ROW_CAP` 84→96 **降级可选**：容量结论后它只影响高行带填满，不影响完整性——实机重渲看观感再定
- desc 地板改为**真空心才拦**（0920 密度前移件）：仅当节内条目 ≤2 条且 desc 低于族地板时 ERROR（文案=照抄对应 P 段整句作 desc，自然够长，**不数字数**）；条目已多或 desc 有料时不点名。validate 期降 WARN——全空节归 schema heal

**载体分工（策略只写给人，盘上只放事实）**：

六档阶梯写在本文件**给人看**，是写作指引而非强制脚本——形态判定（富料/短句多/中庸）由模型自判。`pipeline_boot` 写 source_map 时只落每页 L 行段 + verbatim 桶文本 + 图标记，不写任何选句指令。

- source_map 的**料随页走**核心：每页 `P{k:02d} L 起-止 (权重)` + 该页源文原句全文——既是写大纲时的取料桶，也是压缩恢复的命根
- 选句质量不设门：数据真实性（fabricated_numbers，CLI 诊断）与表格/挂图/页数格式门仍硬，内容取舍由模型全权

逐档分工：① 收形=脚本按显示宽度排序候选、模型挑（「最充实」≠最长，脚本排序模型定夺）；② 换句=coverage 句级命中列**未用原句+字数**；③ 拼接=脚本出「数字短句+同段相邻句」拼接候选（仍是原句连接非生成）、模型接受/微调；④ 宁多=脚本给逐条照抄清单、模型零决策照抄；⑤ 扩写=门禁点名页号+要求字数（**唯一强制生成场景**）；⑥ 压缩=容量门点名「该条 X 行>4 行」、模型压那一句。

边界（诚实声明）：**长度≠实质**——六档阶梯是写作指引非强制，模型可自主偏离；**拼接/压缩/扩写不做 autofix**（legacy normalize 教训，不开自动改内容口子）。

**实施注意（0920 复核 P2 清单，已全部落地）**：① `emit_validate_patch_hints` 分类正则已认识 `P{n}.S{j}[.p{k}]` 形（顺带修了旧正则只认 `P{n}:`、把 `.S{j}` 形 ERROR 漏出 PATCH 路由的洞）；② 文案同步面已换：SKILL.md dense 规则 / step2 注释 / Hard 内容保真 / pipeline_boot OK 文案全部换六档口径；③ 保险丝 10pt 与邻卡 11pt 混排——门禁通过后理论到不了，接受。**反停摆三件（0920 同批落地）**：boot 印 `PARTS_PLAN` 分配表（每 2 页一个 part，杀「先宣告后写」的空档）；B 机制加「写片之间禁止输出宣告式文字——下一个动作必须是 Write 本身」；`pipeline_run` 在 parts 未齐 N/M 时 NEXT=继续写 partXX 而非裸 save（活单 09:43 写完 part03 宣告 part04 后 reason=stop 空等 37 分钟的事后补位——文案层，非引擎级 watchdog）。**save 预检失败补 NEXT= 链（0920 当日活单实证补位）**：步骤2 预检的批修路原本只写在报错正文里（全技能唯一没有 NEXT= 收尾的失败分支）——弱模型无视正文路由，逐段 edit outline.json 15 次 + 自创 `_fix_coverage.py` 共耗 56 分钟（一次 `_patch_all` 批修 ≈5 分钟），最后烧穿上下文触发压缩；现在该分支以 `NEXT=宿主 Write _patch_all.json → patch_outline.py --patch-file` 命令链收尾并明令禁止直接 edit / 自创 .py。

**0920 下午同批**：① `save_outline.py --project <p> --lint-parts` 一键 part 自检（object/fragment/invalid 全表 + JSON line/col + 混形态点名）——cmit 单实证：混写契约错后模型手搓 3 轮 `python -c` 逐个验 part 耗 ~8 分钟，此命令一次出全表；同一表也已内联进 mixed/invalid 失败分支（模型撞到错时不再需要主动跑）。② 进度锚 `_next_step.txt` 全线接线（见 D 机制）。

**保真交互**：换句/宁多与 coverage 字符加权**同向**（多条不同原句=覆盖更高）；收点数必须靠换长句+拼接保事实——coverage 只兜页面总量，单条事实溜走它不点名；fabricated_numbers 门不受影响。

**耗时**：宁多勿长最省（零改写零往返）；扩写只发生在「料枯且点少」一个场景，其余档位都是照抄或换句。

## 密度与槽位（0920 密度前移 + 槽位三级链）

**能力铁律：脚本做规划、模型做填充。** 「节数 == 槽位数 == 挂图数」是三份列表的全局约束交集，弱模型在多页之间解不动（实测反复换 variant 也对不齐）→ autofix 机械解，模型零参与。

**有几条算几条（点数口径）**：条数地板只对**结构族格子**（`_density_need_for_variant`：飞轮/流程/行动清单/架构=4；宜忌/步骤/风险色/对比/SWOT/漏斗/图标网格=3；四栏/图表/时序/指标=2）——格子空=视觉缺陷必须补；**叙述族（陈述/强调/论点/横幅/片感/配图/矩阵/三栏/二栏等）need=0**，密度由 desc + 六档指引承载，不逼条数。**禁凑数稀释**：池子枯就整句作 desc，不注水凑点。空 variant 软地板 2（缺 variant 信息时宁拦勿漏）。

**时机论（内容/格式类 ERROR 只活在 save 期）**：save 落盘时 source 在手=抄写题（补条照 source_map 对应 P 段原句 / 整句作 desc，自然够长不数字数）；validate 期源文已出上下文，同判形降 WARN（前缀 `[validate 降级·save 期已拦]` / `(save 期门)`，不吃波数、不产骨架 TODO）——逼 validate 期补=凭记忆编。页级密度检查（enrichment/挂图/片感/宜忌配对）属结构性，validate 期仍 ERROR。

**槽位三级链（`postprocess._autofix_slot_alignment`，validate_outline / validate_layout 进门即跑、在挂图覆盖之前——variant 换页会改槽位数）**：

1. **换 variant**：同挂图数的允许候选里找 slot-clean 且**密度不回归**（新 variant 的密度错误数 ≤ 现值）者——内容零改动
2. **机械并节**（autofix 动内容的唯一例外，且只动结构不动文字）：溢出节的 points/steps/tags/subsections **原文并入**保留节（目标节 ≤6 条预算；并不尽=整体放弃不动），只弃被吞节标题并留痕 notes（「被吞节标题弃用留痕: …」）
3. **残留 WARN**：两级未对齐 → validate 点名 `[autofix 两级未能对齐·渲染跳空卡/弃溢出节]`，scaffold 同形放行（`[scaffold 放行·槽位残留]`；表格/标题门仍硬拦）——损失可见，不静默

**耗时口径（条件承诺）**：稳态 25 分钟上下、30 内为常态目标——前提=无引擎侧事故（进程崩溃/网络断流/宿主停摆不在技能可控域，发生时不背书）。

## 密度与槽位（0920-2）

**时机论（内容门的执行时机）**：ERROR 出口=**save 预检 / patch 复检**（源文在手=抄写题）；validate_outline / validate_layout 同判形**降 WARN**（前缀「[validate 降级·save 期已拦]」）——validate 期源文已出上下文、模型手里没全文，逼它补只会凭记忆编（0920 活单实证：20:47 模型被旧门文案教唆重读 source.txt 全文）。**门文案一律禁提 source.txt**（只指 source_map 点名 L 段/P 段）——防教唆重读。

**格子地板（`_density_need_for_variant`，按变体分形态）**：只有「结构格子」变体才有条数地板——飞轮/流程/行动清单/架构 ≥4；宜忌/步骤/风险色/对比/前后对比/SWOT/漏斗/图标网格 ≥3；四栏/图表/时序/指标 ≥2。缺条 ERROR=「格子会空」照抄补条、**池子枯就改填 desc**（禁凑数稀释）。叙述性变体（陈述/强调/论点/横幅/片感/配图/矩阵/二栏/三栏…）**地板=0，有几条算几条**——dense 全局强制 ≥4 的 override 已撤（机械抬地板=教模型注水）。**真空心门**兜叙述族：条目 ≤2 且 desc 薄 → ERROR 教照抄整句（见六档节 desc 行）。patch 复检同门同家族（`_coverage_recheck`——patch 把格子砍薄当场弹回）。

**槽位三级链（`_autofix_slot_alignment`，接 `autofix_outline`）**：「节数==槽数==挂图数」是全局计数交集，弱模型解不动 → 脚本代劳：

1. **同挂图数换 variant**：候选须槽位门、挂图红线（photo 槽位）干净且密度不回归（候选试探不耗波数）；
2. **溢出方向机械并节**（`_merge_overflow_sections`）：points/steps/tags/desc **全保留**只弃节标题（留痕 note）；目标节合并后 ≤6 条（六档软上限），容不下整体放弃；
3. **两级失败 → WARN 放行**：`page_slot_errors` 输出转 WARN（前缀「[autofix 两级未能对齐·渲染跳空卡/弃溢出节]」，validate_layout 双分支与 `scaffold_content_svg` 同口径——空卡渲染跳过/溢出节弃用是渲染器既有行为，损失 WARN 可见）。欠槽方向无机械解（不发明节），同走 WARN。

**表格/标题门在 scaffold 仍硬失败**（autofix 修不了也不该软放）；挂图红线（photo 门）不在此触碰。

**渲染面映射（0921 补厚单实证 · outline 字段≠渲染面）**：门只看 outline 字段会误判成片密度——同一份 outline 不同变体只渲染部分字段：

| 变体 | 实际渲染面 | 死字段 |
|---|---|---|
| 二栏页（架构/对比等） | desc 总述 plate + points 全量（按高度装填） | — |
| 三栏页-主图配图 | s[0].desc 画左侧主图图注（约 3 行）；三张场景卡各只画 **1 个 point**（2 行正文）；**零点节**才落 desc 总述 plate 兜底（卡体高度 ≈87px 只容一组内容——点与 desc 同开必有一个静默丢失，取「有点画点」） | 每卡第 2+ 个 point；有点节的 desc（卡面不画） |
| 二栏页-左文右图 | 左卡 desc（无则首点提升总述）+ points；右栏照片图注只画 **desc**（2 行） | 右栏全部 points |

成片「空」的三类根因：模型只写下限、desc 真空心门只拦 fuel≤2、以及上表的**变体死字段**（料写了模板不画）。修单靠 desc 补齐 + verbatim 加厚；模板几何（场景卡卡体高度 / 多点容量）是密度上限的最终决定项，加高卡体属签批锁内渲染器改动，须维护者确认后重锁。

## 修内容三路 + patch 合同

**三路（无第四条）**：

1. 单页：宿主 Write `_patch_pN.json` → `patch_outline.py --page N --merge-file`
2. 多页：一次 Write `_patch_all.json`（`{"pages":{"3":{…},"7":{…}}}`）→ `--patch-file`（validate 输出在 ≥2 页有 ERROR 时**只给这一条批修路**，勿逐页空转）
3. 大缺口（coverage<0.60 缺新页）：只 Write **新增页** part → `save_outline.py --auto-parts --append-pages`（旧页不动）

**patch 合同（脚本合并语义 · 0920 瘦身双形）**：

- **瘦身形（首选，改字段不改动节）**：patch 里 `sections` 写成**对象**，按 `section_title` keyed（outline 节只写 `title` 也等效——与渲染层 `secs()` 同口径的读侧容错，骨架/keyed 合同均两键都认）——`{"pages":{"4":{"sections":{"现状":{"points":["短标题：正文…"]}}}}}`。只替换点名节的点名字段（list 字段如 `points` 在该节内整组换），`desc`/`img` 与未点名节**自动保留**，无需抄回。补丁体积砍半以上，模型不再手抄它根本不想改的字段。按节标题**精确匹配**（`section_title`/`title` 等效），匹配不到=报错并列出可用节标题（防按位错合）。
- **列表形（增删节/改标题/重排才用）**：`sections` 写成数组=旧的**整组替换**——会整体换掉原数组，每个 section 对象必须带全字段（`section_title`/`desc`/`points`/`img` 原样抄回，只改目标字段）；只写 `points` 会把 `desc`/`img` 冲掉。
- 其余字段（`title`/`chapter`/`chart`/`img` 等）仍是 dict 深合并、list 整组替换。

**骨架 `_patch_hint.json`（0920 预检失败的填空路）**：save 预检 / patch 复检 / validate 失败时 `gate_waves.write_patch_hint` 按当前 outline 当场落盘瘦身形骨架——被点名节整组 `points` **预填当前值**（瘦身合并节内整组换，未点名的点必须随行否则被冲掉），仅被点名下标换成 `TODO（…；候选原句见 source_map P{N} 段）` 行；coverage 补句无页号锚 → 顶层 `_coverage_todo` 列表自判并入。模型动作 = Read 骨架 → 只换 TODO → 删 `_hint`/`_coverage_todo` 键另存 `_patch_all.json` → `--patch-file`。防呆：`patch_outline` 剥离 patch 根部 `_` 键（说明键忘删不致命）且**拒收任何以 "TODO" 开头的字符串**（rc=2——未填完的骨架进不了门）。骨架每次门失败重写；outline 比 it 新 = 陈旧作废。

**打回波上限（0920 弱引擎 30min 预算件）**：coverage / points 两族各最多打回 `AIPPT_WAVE_CAP` 波（默认 **1**，0=恢复旧行为）；**密度/选句缺口归 points 家族共用额度**。一「波」= 一次 ERROR 落盘后 outline 内容变化（`_saved_digest` 改变）；同 digest 重跑 = 同波进行中**不消耗**（探针/重跑不吃修复机会）。超限 → 该族残留 ERROR 降 WARN 点名 + 留档 `_wave_residuals.txt`（交付回报附路径）；**残留同快照只留档一次**（ledger `_residual_seen` 按家族记快照——同波多出口/重跑重复降级不翻倍刷屏）。**波数已花完的家族骨架不再产 TODO**（`write_patch_hint` 跳过该族缺口——残留已降 WARN，继续喂缺口只会招来无效补写）。**任务（工程）级计数不清零**——每家族一个阻塞波，余留可见。红线不稀释：**数据真实性（fabricated pcts）与结构门永不降级**（`coverage_gate.is_fidelity_error` 分流）。cap 只在阻塞出口启用（save 预检 / patch 复检 / validate 两检的 coverage 族；**points 族（选句/密度）ERROR 出口只剩 save 预检与 patch 复检**——validate 期已降 WARN 不吃波数）；autofix 候选评估与 `pipeline_run` 探针**不传 project**——探针不许消耗波数（探针侧 `gate_waves.capped` 只读展示：降级行隐藏、残留路径 NOTE）。动机：三单实测稳态 26–31min 贴线，弱模型第二、三波修复每轮 10–16min 且越修越偏——一轮认真修 + 残留留档可见，胜过无限弹回；**骨架**把那一轮从「手写整个 _patch_all」缩成「填空」，双管保 P50 进 30。

**坏 JSON**：`PATCH_JSON_BAD` 报精确行列 → 定点 Read 那两行 → 一次 edit/整文件重写；禁止逐行调引号。中文弯引号 `“”` 合法，真凶多为正文 ASCII `"` 或尾逗号；禁止 PS `python -c` 塞中文。

## 压缩恢复协议（料不二读 · 细则）

上下文被压缩、媒体被清后，**禁止重读 `source.txt` / `outline.json` 全文**——重读再次触发压缩，死循环。恢复顺序：

1. Read 小文件定位：**先 Read `_next_step.txt`**（进度锚——三铁律速查+当前阶段+NEXT= 命令链+Todo 状态，脚本各出口自动维护；照 NEXT= 直接回轨）；工程已有 `validate_last.txt` → **再读它**（首行 ANCHOR＝剩余 ERROR 权威清单，照单修完即收口）；否则 Read `source_map.txt`（每页带源文全文——料随页走）+ `image_names.txt` + `variants_allow.txt`
2. 按分页表 Write `outline.part*.json.txt`：part01 含 title + chapters + 首页；每页 points **照抄 source_map 对应段原文**。边想边写：每 4 页一个 part（≤8KB），规划落盘不落对话；**禁止 Read 已写 part**；禁止契约外中间产物（C 溯源闸会拒）
3. `save_outline.py --auto-parts` → 保真预检 ERROR 的「补句」行已内联原句
4. **照抄**补进对题页（按「修内容三路」选路），循环到过门

骨架先行 + 补句照抄 = 源句原样复用，不是凭记忆编造；此路**仅压缩恢复可用**，正常路线（source 还在上下文）仍必须一次写满。列项目 `images/` 仍禁止（先大纲后盘图），图文件名用 `image_names.txt`。

## Todo 同步（UI 进度就靠它）

TodoWrite 动作**绑在脚本 `NEXT=` 命令链里逐字执行**（弱模型对命令链服从、对尾部提示无视）：

- save 成功 → `NEXT=先 TodoWrite（Todo2→completed、Todo3→in_progress），再跑 pipeline_tail…`
- tail 收口 → `先 TodoWrite 一次勾 Todo3/4/5 completed、Todo6 in_progress → 回报绝对路径 → Todo6 completed → 停止收口`
- 漏勾 = 界面永远停在前面步骤（任务跑完还显示第一步就是这个）。产物出现（source.txt/outline.json/pptx）必须立刻 completed，禁止第 N 步未完成时做第 N+1 步。

## 图片策略（S0→S1→S2，越前越省）

1. **S0 题注免 VL**：parse 按正文顺序抽图 + 内联 `[image_file]` 标记 + 收割「图N：题注」→ `img_desc.json` `desc_source:"doc"`（实测 18/19 语义全对）
2. **S1 文件名免 VL**：强描述文件名直接入 desc
3. **S2 VL**：只有前两者都没有的**已挂槽**图才走 VL（`AIPPT_VL_MAX` 默认 6）

挂图地板：eligible≥3 时须挂 ≥min(eligible, max(6, 内容页数))（随内容页数上涨、永不低于 min(eligible,6)——代码 SSOT：`postprocess`/`image_eligibility.must_hang_floor`），每页槽位数==挂图数；零挂图交付=ERROR。挂图按语义（题注/图意对题），禁止盲挂；宿主 Read 校对后只许 ERROR 页有限改挂。**引用形式统一 `../images/<basename>`**：SVG 在 svg_output/ 下，裸文件名相对它解析 404 → convert 静默丢图（0919 tech 单 4/12 丢图实案；heal 已自动归一裸名/`images/` 前缀并去重，模型仍应直接写规范形式）。细则见 `image-slots.md`。

## 速度与质量的边界（效果绝对优先）

**效果 > 速度**。任何优化若可能削弱成片观感、信息密度、真数据或门禁，一律不做。只砍：重复劳动、空转工具、无效 VL、重复 convert、逐页空转 patch。不砍：dense 字段、validate、分层卡、源图挂载、原生 DrawingML。「全 unused / 零挂图」不是合法优化。

- 取文：本地 `parse_all` → `ingest_source` → 材料真不够或缺真数才国内 2–4 URL 并行 `fetch_urls.py`；材料已够禁止为补画面联网
- 宿主工具失败一次绕行（Write/edit 失败 → 下一个完整对象 part 或 patch_outline；bash 乱码 → 宿主 Read）；禁止同一工具空转重试
- `svg_output` 已有多页时只 `scaffold_page` 变更页；验收收口见 `SKILL.md`「Hard 验收收口」（抽文本即停，禁 SVG→PNG）

## 跨平台（win / macOS / Linux / 统信 UOS 等国产系统）

本技能随 MobileWork 跨平台分发（Windows / macOS / Linux / 统信 UOS 等），脚本与文档不得写成 Windows 专属：

- **脚本层（0919 静态核过）**：全部纯 Python（3.10+）+ 显式 `encoding="utf-8"`，无 win32com / soffice / os.startfile / shell=True / 注册表依赖；唯一 Windows 分支在 vendor `pptx_package/builder.py` 的 `icacls` ACL 修复（`os.name != 'nt'` 早退，POSIX 走 chmod）——本就是跨平台写法；`_gen_all_layouts_preview.py` 是维护者本机预览工具（含硬编码路径），不进运行时管线。**新增脚本必须守住这条线**：`pathlib` + 正斜杠 + 显式 utf-8 + 无平台专属 API，win 分支必须 `os.name`/`sys.platform` 门住
- **字体**：生成链只把「微软雅黑」等字体**名**写进 SVG / DrawingML，不加载本机字体文件——任意 OS 都能生成、无字体缺失失败。打开端缺该字体由系统替换（UOS 常见思源黑体系），属查看环境问题，不是生成问题；换默认字体族属模板级决策，不在单机脚本里改
- **解释器**：命令示例写 `python`；macOS / Linux / UOS 发行版常无 `python` 命令只有 `python3`——同一解释器规则原样换前缀（`python3 -m pip install -r requirements.txt`），跑脚本前先 `python3 -c "import sys; print(sys.executable)"` 确认装包与运行同源
- **shell 指令按宿主分流**：文档中 PowerShell 条文（here-string / `Out-File` / `Resolve-Path` / `Join-Path` / `Get-ChildItem` / `Test-Path`）**仅 Windows 宿主**；bash 宿主对应 `realpath` / `mkdir -p` / `ls`，且无 GBK 控制台问题。三平台通用不变式：路径正斜杠、中文内容落盘走编辑器 Write / `write_utf8.py`（`--b64` / `--b64-file`）、`python -c` / `python3 -c` 不塞大段中文、`PYTHONIOENCODING=utf-8`
- **产物路径**：工程目录、MobileWork 数据根（当前渠道，由启动身份决定）、inbox 真值随宿主由客户端给出——技能内**禁止**硬编码盘符（`C:\`）或 Windows 用户目录；一律从参数 / 安装路径 / 环境推导

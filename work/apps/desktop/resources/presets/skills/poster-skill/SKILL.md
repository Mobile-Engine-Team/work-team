---
name: poster-skill
description: >-
  根据用户提示词设计活动宣传海报：主视觉构图、配色、排版与文案创意，先输出设计规范再生成可预览的单文件 HTML（可下载 PNG）。
  触发场景：做海报、生成海报、活动海报、宣传海报、推广海报、flyer、poster skill、/poster。
  输入以自然语言提示词为主，外部链接可选而非必需。不进行截图或视觉复盘。
---

# Poster - skill — 提示词驱动活动海报

从用户提示词（可无链接）设计一张活动宣传海报：先产出**设计规范**，再生成**单文件 HTML 预览**（含一键下载 PNG）。

**不做**：截图截取、多模态看图复盘、依赖目标网页抓取才能开工。

## 触发词

- 做海报 / 生成海报 / 活动海报 / 宣传海报 / 推广海报
- flyer / poster skill
- `/poster`

## 输入

| 参数 | 必须 | 说明 |
|------|------|------|
| **提示词** | 是 | 活动主题、受众、氛围、要点；可残缺，由 agent 补全文案 |
| **尺寸** | 否 | 默认 `750×1334`（手机竖屏）；见下方尺寸表 |
| **访问/报名 URL** | 否 | **仅当用户明确给出**可访问页面（报名页、活动页、表单等）时才生成二维码；未给出则整页不加 QR，禁止用 example.com 等占位链接凑 QR |
| **品牌色 / Logo** | 否 | 用户给出则优先；否则按氛围选预设 |
| **参考链接** | 否 | 仅作风格参考；不是工作流前提 |

### 尺寸预设

| 别名 | 像素 | 用途 |
|------|------|------|
| `story` / 默认 | 750×1334 或 1080×1920 | 手机竖屏 / IG Story |
| `square` | 1080×1080 | 朋友圈 / feed |
| `landscape` | 1920×1080 | 横幅 / 封面 |
| `a4` | 794×1123（约 96dpi 预览） | 打印预览竖版 |
| `a3` | 1123×1587 | 打印预览大竖版 |

用户给了自定义 `宽x高` 时直接用。

## 工作流程

```
解析提示词 → 写设计规范 → 选构图/配色/字体 → 生成 HTML → 打开预览 → 按反馈迭代
```

缺关键信息时**最多追问一轮**（时间、地点、主标题）。其余合理默认并在规范里标明「假设」。

**禁止**：为「视觉验收」截图并用多模态读图；质量靠设计规范 + 结构检查清单保证。

---

### Step 1：解析提示词 → 内容卡片

从提示词抽出；缺失则 **invent 并标「假设」**，不要因为信息少就做成空海报：

| 字段 | 说明 |
|------|------|
| 活动名 / 主标题 | 短、可喊出口号 |
| 副标题 / 钩子 | 一句利益或主题句 |
| 时间 · 地点 · 对象 | 可分行；未知则占位并标「待确认」 |
| 主办 / 部门 | 如「人力与行政」「产品中心」 |
| 议程 / 亮点 | **必出 3–5 条**（时段+环节，或三条收获） |
| 标签 | 2–4 个短词：对象 / 形式 / 福利（如「全员」「线下」「茶歇」） |
| 须知 | 1–2 条到场提示（准时、座位、物料） |
| 收束短句 | 纯文字，禁止画成长方形按钮 |
| 受众 + 情绪 | 决定风格；办公场景默认 **专业商务**，勿默认大留白极简 |

同时产出 **3 套文案方案**（主标题 + 副标题 + 3–5 条亮点 + 收束短句），推荐 1 套落地。

文案套路见 [reference/copy-patterns.md](reference/copy-patterns.md)。

---

### Step 2：输出设计规范（先于 HTML）

在聊天中用以下模板交付（可短，但字段齐全），**然后再写 HTML**：

```markdown
## 设计规范

### 概念
- 一句话概念：…
- 目标受众 / 情绪：…
- 选用文案方案：A / B / C（写出全文）

### 尺寸与安全区
- 画板：W×H
- 边距：≥ 48px（小画板）/ ≥ 64px（≥1080 边）
- 社交竖版：上下各留约 12% 装饰区，**关键文字不贴顶贴底**

### 主视觉构图
- 布局配方：`hero-stack`（办公默认）| `split-diagonal` | `center-burst` | `editorial-band` | `bottom-anchor`
- 信息带：页眉（主办+期次）→ 标题区 → 标签 → 时间地点 → 议程/亮点 → 须知 → 收束
- 装饰语言：至少 **3 层**纯 CSS（色带/网格/光斑/几何/噪点），画板上下不要大块空场

### 配色（CSS 变量名一并给出）
| Token | Hex | 用途 |
|-------|-----|------|
| --bg | | 底 |
| --surface | | 区块 |
| --text | | 主字 |
| --muted | | 次要 |
| --accent | | 强调色（标题点缀 / 分隔线等） |
| --accent-2 | | 点缀（可选） |

对比：正文与底清晰可辨（深底浅字或浅底深字，避免灰上灰）。

### 字体
- 显示字体（标题）：Google Fonts 名 + fallback
- 正文字体：…
- 字阶：页眉 / 标题 / 副题 / 标签 / 元信息 / 议程 / 收束（px）

### 排版层级（自上而下，至少 6 层）
1. 页眉 …
2. 主标题 …
3. 副标题 + 标签 …
4. 时间地点 …
5. 议程/亮点 …
6. 须知 + 收束 …

### 假设与待确认
- …
```

风格预设与色板见 [reference/styles.md](reference/styles.md)。  
构图配方见 [reference/layouts.md](reference/layouts.md)。

用户若已指定风格/文案，跳过方案罗列，直接定稿规范。

---

### Step 3：生成单文件 HTML

保存到**当前工作目录**（或用户指定目录）：

- 推荐：`posters/<slug>-poster.html`（`slug` 来自活动名拼音/英文 kebab-case）
- 若目录不便创建：`poster.html`

#### 必须满足

1. **单文件**：CSS 内联；无构建步骤  
2. **画板**：`#poster` 固定为规范中的 `width` × `height`，`overflow: hidden`  
3. **`:root` CSS 变量** = 设计规范色板与字阶  
4. **装饰纯 CSS/SVG**：渐变、伪元素、`box-shadow`、inline SVG 噪点；不依赖本地图（用户主动提供的 logo/图除外）  
5. **字体**：Google Fonts `<link>` 或 `@import`（选有表现力的组合，避免默认系统栈当主标题）  
6. **下载按钮**在 `#poster` **之外**（`position: fixed`），文案固定为 **「下载图片」**（不要写 DOWNLOAD PNG），用 html2canvas 导出 2× PNG  
7. **禁止海报内长方形 CTA 按钮**：行动号召用**纯文字收束句**或（有 URL 时）二维码说明。  
8. **内容密度**：`#poster` 内至少包含页眉、主副标题、2–4 个标签、时间地点、3–5 条编号议程/亮点、1 条须知；装饰 ≥ 3 层。  

```html
<script src="https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js"></script>
```

**脚本顺序（易错）**：`POSTER_W` / `POSTER_H` **必须写在预览 `fit()` 之前**。若 `fit()` 先引用后声明的 `const`，会触发 TDZ `ReferenceError`，整段脚本中断，**下载按钮看起来能点但什么都不会发生**。

**导出必须先卸掉预览缩放**（否则 PNG 文字挤成一团、画面只占一角）：

```javascript
var POSTER_W = 750; // 与 #poster CSS 一致；必须最先声明
var POSTER_H = 1334;

(function () {
  var stage = document.querySelector('.stage');
  function fit() {
    var s = Math.min(window.innerWidth / POSTER_W, (window.innerHeight - 80) / POSTER_H, 1);
    stage.style.transform = 'scale(' + s + ')';
  }
  window.addEventListener('resize', fit);
  fit();
})();

function saveCanvasPng(canvas, filename) {
  return new Promise(function (resolve, reject) {
    canvas.toBlob(function (blob) {
      if (!blob) return reject(new Error('toBlob failed'));
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.download = filename;
      a.href = url;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      resolve();
    }, 'image/png');
  });
}

document.getElementById('downloadBtn').addEventListener('click', async function () {
  var btn = document.getElementById('downloadBtn');
  var poster = document.getElementById('poster');
  var stage = document.querySelector('.stage');
  var prev = stage.style.transform;
  if (typeof html2canvas !== 'function') {
    alert('html2canvas 未加载，请检查网络后刷新');
    return;
  }
  btn.textContent = '渲染中…';
  btn.style.pointerEvents = 'none';
  stage.style.transform = 'none';
  await new Promise(function (r) {
    requestAnimationFrame(function () { requestAnimationFrame(r); });
  });
  try {
    var canvas = await html2canvas(poster, {
      scale: 2,
      useCORS: true,
      allowTaint: false,
      backgroundColor: '#070b14', // 用 --bg 实色，禁止 null
      width: POSTER_W,
      height: POSTER_H,
      windowWidth: POSTER_W,
      windowHeight: POSTER_H,
      x: 0, y: 0, scrollX: 0, scrollY: 0,
    });
    await saveCanvasPng(canvas, 'event-poster.png');
  } catch (err) {
    console.error(err);
    alert('导出失败：' + (err && err.message ? err.message : err));
  } finally {
    stage.style.transform = prev;
    btn.textContent = '下载图片';
    btn.style.pointerEvents = '';
  }
});
```

9. **二维码（硬门控）**  
   - **调用条件**：用户消息里明确给出了要扫码打开的页面 URL（`https://...` 或明确的报名/活动链接）。  
   - **不调用**：只给提示词、无链接、或只有「稍后补链接」——**不要**渲染 QR 区块，**不要**编造 `example.com`。  
   - 满足条件时才用：  
     `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data={encodeURIComponent(url)}`  
     白底圆角容器；有 QR 时放底部；无 QR 时用须知+收束短句铺满底区（不要按钮，也不要空场）。

10. **预览适配**：`.stage` 可用 `transform: scale(...)` 适应视口；**导出瞬间必须把 `.stage` 的 transform 设为 `none`**（见上方脚本）。`#poster` 本身禁止再套一层 scale。html2canvas 的 `<script src>` 放在页面底部、内联逻辑之前。

推荐结构：

```html
<body>
  <button id="downloadBtn" class="download-btn">下载图片</button>
  <div class="stage">
    <div id="poster">...</div>
  </div>
  <!-- html2canvas CDN + 内联脚本放在 body 末尾 -->
</body>
```

#### 设计底线

- **信息要满、层级要清**：标题一眼可读，下方必须有标签、时间地点、3–5 条议程/亮点；禁止「标题+日期+一句口号」三件套空版
- **禁止**海报底部「立即参与」等长方形实心按钮；号召语用纯文字
- 不要 emoji、不要紫白渐变默认皮肤；可用 1 个信息面板（议程列表），不要满屏小卡片
- 装饰填满边角与中段空隙（色带、编号、竖线、几何），办公场景不要靠大留白充「高级」
- 中文标题约 8–14 字；过长拆主副标题；议程每条一行、不超过 16 字  

---

### Step 4：交付与迭代

1. 写好文件后在系统中打开预览：  
   - macOS: `open posters/....html`  
   - Windows: `start posters/....html`  
   - Linux: `xdg-open posters/....html`  
2. 回复中简要重申：尺寸、风格名、选用文案、文件路径、右上角「下载图片」用法  
3. 询问是否改文案 / 换构图 / 换配色；按反馈改**同一文件**，勿无视觉截图验收  

#### 结构自检（纯文本，替代视觉复盘）

交付前默查：

- [ ] `#poster` 尺寸与规范一致  
- [ ] 主标题、时间地点、3–5 条议程/亮点、页眉主办均存在（或标了待确认）
- [ ] `#poster` 内无长方形 CTA 按钮方框；上下无大块空白
- [ ] 至少 3 层 CSS 装饰（色带/网格/光斑/几何等）
- [ ] 页面下载钮文案为「下载图片」，且不在 `#poster` 内
- [ ] 对比度：主字与底可区分  
- [ ] 无大段正文；装饰未遮挡文字  
- [ ] 仅用户给出真实访问 URL 时才有 QR；否则无 QR 节点、无占位链接
- [ ] `POSTER_W`/`POSTER_H` 声明在 `fit()` 之前；下载监听器在其后注册
- [ ] 下载脚本在 html2canvas 前将 `.stage` transform 设为 `none`，并用固定 W×H + 实色 backgroundColor + `toBlob` 保存
- [ ] 打开控制台无 `ReferenceError` / `html2canvas is not defined`  

## 风格分支（速查）

| 氛围 | 背景 | 装饰 | 字体倾向 |
|------|------|------|----------|
| 暗色科技 | 深底 + 微光 | 网格、扫光、锐利几何 | 几何无衬线 + 等宽点缀 |
| 明亮清新 | 浅渐变 | 大色块、柔和圆形 | 圆润无衬线 |
| 复古文艺 | 暖纸色 | 细线、饰线、轻微噪点 | 衬线显示字 |
| 专业商务 | 浅底或深蓝 | 色带、编号列表、细网格 | 中性无衬线 + 粗标题 |
| 舞台演出 | 黑 + 霓虹 | 光晕、倾斜排版 | 超粗显示字 / 压缩字重 |
| 校园/社团 | 活力对比色 | 贴纸感色块、斜切 | 大胆无衬线 |

细节色板与字体配对 → [reference/styles.md](reference/styles.md)。

## 依赖

无本地 npm 依赖。HTML 可选用：

- Google Fonts  
- QR Server API（可选）  
- html2canvas CDN（下载 PNG）

## 参考

- [reference/styles.md](reference/styles.md) — 色板与字体  
- [reference/layouts.md](reference/layouts.md) — 构图配方  
- [reference/copy-patterns.md](reference/copy-patterns.md) — 文案模式  

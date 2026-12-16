# Template: multi-page-site/style.css

目标输出文件：`multi-page-site/style.css`。复制下方代码围栏中的内容，并将当前模板文件名末尾的 `.md` 去掉后作为交付文件名。

```css
/* ============================================================
   多页面网站共享样式 v2（华丽版：深空科技风）
   设计意图：深空蓝黑底 + 品牌青蓝光效 + 玻璃拟态 + 编排动效
   签名元素：Hero 光效 + 数据滚动
   定制：只改 :root 变量即可全站换主题
   ============================================================ */
:root {
  /* 调色板（4-6 个命名色） */
  --primary: #00a3e0;
  --primary-glow: rgba(0, 163, 224, 0.35);
  --accent: #22d3ee;
  --bg-0: #050b1a;            /* 页面底 */
  --bg-1: #0a1428;            /* 区块底 */
  --bg-2: #0f1f3d;            /* 卡片底 */
  --glass: rgba(255, 255, 255, 0.05);
  --line: rgba(255, 255, 255, 0.10);
  --text-hi: #f2f7ff;
  --text-mid: #aab8d0;
  --text-low: #5f7290;
  --grad-main: linear-gradient(120deg, #00a3e0, #22d3ee 55%, #818cf8);

  /* 字体（展示 + 正文两个角色） */
  --font-display: "Orbitron", "PingFang SC", "Microsoft YaHei", sans-serif;
  --font-body: "PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", sans-serif;

  /* 字号阶梯 */
  --fs-hero: clamp(2.25rem, 6vw, 4rem);
  --fs-h2: clamp(1.5rem, 3.5vw, 2.25rem);
  --fs-body: 16px;
  --fs-small: 13px;
  --fs-num: clamp(2rem, 5vw, 3.2rem);

  /* 间距 / 布局 */
  --space-section: clamp(56px, 9vw, 110px);
  --container: 1100px;
  --radius: 14px;
}

* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--fs-body);
  line-height: 1.75;
  color: var(--text-hi);
  background:
    radial-gradient(1200px 600px at 80% -10%, var(--primary-glow), transparent 60%),
    radial-gradient(900px 500px at -10% 30%, rgba(129, 140, 248, 0.18), transparent 55%),
    var(--bg-0);
  background-attachment: fixed;
}
a { color: var(--accent); text-decoration: none; transition: color 0.2s; }
a:hover { color: #fff; }

.container { max-width: var(--container); margin: 0 auto; padding: 0 24px; }
.section { padding: var(--space-section) 0; position: relative; }
.section-alt { background: var(--bg-1); border-block: 1px solid var(--line); }
.text-center { text-align: center; }
.muted { color: var(--text-mid); }
.grad-text {
  background: var(--grad-main);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

/* ---------- 导航栏（玻璃拟态，所有页面同一套） ---------- */
.navbar {
  position: sticky; top: 0; z-index: 100;
  background: rgba(5, 11, 26, 0.75);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--line);
}
.navbar .container { display: flex; align-items: center; justify-content: space-between; height: 68px; }
.brand { font-family: var(--font-display); font-size: 19px; font-weight: 700; letter-spacing: 0.06em; color: #fff; }
.brand span { color: var(--accent); }
.nav-links { display: flex; gap: 28px; list-style: none; margin: 0; padding: 0; }
.nav-links a { color: var(--text-mid); font-size: 15px; position: relative; }
.nav-links a:hover { color: #fff; }
.nav-links a.active { color: #fff; font-weight: 600; }
.nav-links a.active::after {
  content: ""; position: absolute; left: 0; right: 0; bottom: -6px;
  height: 2px; border-radius: 2px; background: var(--grad-main);
}

/* ---------- Hero（签名元素：光效 + 网格线 + 进入动效） ---------- */
.hero {
  position: relative; overflow: hidden;
  padding: clamp(80px, 12vw, 140px) 0 var(--space-section);
  text-align: center;
}
.hero::before { /* 网格线背景 */
  content: ""; position: absolute; inset: 0;
  background-image:
    linear-gradient(var(--line) 1px, transparent 1px),
    linear-gradient(90deg, var(--line) 1px, transparent 1px);
  background-size: 56px 56px;
  mask-image: radial-gradient(ellipse 70% 60% at 50% 40%, #000 30%, transparent 75%);
  pointer-events: none;
}
.hero-glow { /* 中心光晕 */
  position: absolute; top: -30%; left: 50%; transform: translateX(-50%);
  width: 800px; height: 500px;
  background: radial-gradient(ellipse, var(--primary-glow), transparent 65%);
  pointer-events: none;
}
.hero h1 {
  font-family: var(--font-display);
  font-size: var(--fs-hero); line-height: 1.15; margin: 0 0 20px;
  letter-spacing: 0.02em;
}
.hero p { font-size: 18px; color: var(--text-mid); max-width: 640px; margin: 0 auto 36px; }
.btn {
  display: inline-block; padding: 14px 34px; margin: 0 8px;
  border-radius: 999px; font-size: 15px; font-weight: 600;
  background: var(--grad-main); color: #04101f;
  box-shadow: 0 8px 30px var(--primary-glow);
  transition: transform 0.25s, box-shadow 0.25s;
}
.btn:hover { transform: translateY(-2px); box-shadow: 0 12px 40px var(--primary-glow); color: #04101f; }
.btn-outline { background: transparent; color: var(--accent); border: 1px solid var(--accent); box-shadow: none; }
.btn-outline:hover { background: var(--glass); color: var(--accent); }

/* 滚动进入动效（编排：加载时元素依次上浮） */
.reveal { opacity: 0; transform: translateY(24px); transition: opacity 0.6s ease, transform 0.6s ease; }
.reveal.visible { opacity: 1; transform: none; }
.hero .reveal:nth-child(2) { transition-delay: 0.1s; }
.hero .reveal:nth-child(3) { transition-delay: 0.2s; }

/* ---------- 数据滚动（签名元素） ---------- */
.stats {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 20px; max-width: 900px; margin: 56px auto 0;
}
.stat {
  background: var(--glass); border: 1px solid var(--line);
  border-radius: var(--radius); padding: 24px 16px; backdrop-filter: blur(8px);
}
.stat .num {
  font-family: var(--font-display); font-size: var(--fs-num);
  font-weight: 700; background: var(--grad-main);
  -webkit-background-clip: text; background-clip: text; color: transparent;
}
.stat .label { font-size: var(--fs-small); color: var(--text-mid); margin-top: 4px; letter-spacing: 0.08em; }

/* ---------- 玻璃拟态卡片网格（非对称：错位 + 悬停位移） ---------- */
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 24px; }
.card {
  background: var(--glass); border: 1px solid var(--line);
  border-radius: var(--radius); padding: 28px;
  backdrop-filter: blur(10px);
  transition: transform 0.3s, border-color 0.3s, box-shadow 0.3s;
}
.card:hover { transform: translateY(-6px); border-color: var(--primary); box-shadow: 0 16px 40px var(--primary-glow); }
.card h3 { margin: 0 0 10px; font-size: 19px; }
.card p { margin: 0; color: var(--text-mid); font-size: 14px; }
.card .card-icon { font-size: 30px; margin-bottom: 14px; display: block; }
.card:nth-child(even) { transform: translateY(14px); }
.card:nth-child(even):hover { transform: translateY(8px); }

/* ---------- 特性展示（图文交替） ---------- */
.feature { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 56px; align-items: center; margin-bottom: 72px; }
.feature:last-child { margin-bottom: 0; }
.feature:nth-child(even) .feature-media { order: 2; }
.feature-media {
  min-height: 300px; border-radius: var(--radius);
  background:
    radial-gradient(400px 300px at 30% 30%, var(--primary-glow), transparent 70%),
    var(--bg-2);
  border: 1px solid var(--line);
  display: flex; align-items: center; justify-content: center;
  font-size: 56px;
  overflow: hidden; position: relative;
}
.feature-media::after { /* 扫光 */
  content: ""; position: absolute; inset: 0;
  background: linear-gradient(105deg, transparent 40%, rgba(255,255,255,0.12) 50%, transparent 60%);
  transform: translateX(-100%);
  transition: transform 0.8s ease;
}
.feature:hover .feature-media::after { transform: translateX(100%); }

/* ---------- 页脚 ---------- */
.footer { background: #04070f; border-top: 1px solid var(--line); padding: 56px 0 32px; font-size: 14px; color: var(--text-low); }
.footer .container { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 28px; }
.footer h4 { color: var(--text-hi); margin: 0 0 14px; font-size: 15px; letter-spacing: 0.06em; }
.footer ul { list-style: none; margin: 0; padding: 0; }
.footer li { margin-bottom: 8px; }
.footer a { color: var(--text-low); }
.footer a:hover { color: var(--accent); }
.footer .copyright { width: 100%; text-align: center; margin-top: 36px; opacity: 0.6; }

/* ---------- 表单（联系页，玻璃卡片） ---------- */
.form-card {
  max-width: 560px; margin: 0 auto;
  background: var(--glass); border: 1px solid var(--line);
  border-radius: var(--radius); padding: 32px; backdrop-filter: blur(10px);
}
.form-row { margin-bottom: 18px; }
.form-row label { display: block; font-size: 14px; font-weight: 600; margin-bottom: 6px; color: var(--text-hi); }
.form-row input, .form-row textarea {
  width: 100%; padding: 12px 14px;
  background: var(--bg-2); border: 1px solid var(--line); border-radius: 10px;
  color: var(--text-hi); font-size: 14px; font-family: inherit;
}
.form-row input:focus, .form-row textarea:focus { outline: none; border-color: var(--primary); box-shadow: 0 0 0 3px var(--primary-glow); }

/* ---------- 滚动揭示 JS 钩子 ---------- */
@media (prefers-reduced-motion: reduce) {
  .reveal { opacity: 1; transform: none; transition: none; }
  .card:hover, .btn:hover { transform: none; }
  .feature-media::after { display: none; }
  html { scroll-behavior: auto; }
}

/* ---------- 移动端 ---------- */
@media (max-width: 760px) {
  .navbar .nav-links { gap: 16px; }
  .navbar .nav-links a { font-size: 13px; }
  .feature { grid-template-columns: 1fr; gap: 28px; }
  .feature:nth-child(even) .feature-media { order: 0; }
  .card:nth-child(even) { transform: none; }
  .hero p { font-size: 16px; }
}
```

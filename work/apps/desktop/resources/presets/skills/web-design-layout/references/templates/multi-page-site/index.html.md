# Template: multi-page-site/index.html

目标输出文件：`multi-page-site/index.html`。复制下方代码围栏中的内容，并将当前模板文件名末尾的 `.md` 去掉后作为交付文件名。

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>首页 - 公司名称</title>
  <meta name="description" content="公司名称：业务简介一句话">
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <!-- 共享导航（所有页面同一套，当前页加 active） -->
  <nav class="navbar">
    <div class="container">
      <a class="brand" href="index.html">公司<span>名称</span></a>
      <ul class="nav-links">
        <li><a href="index.html" class="active">首页</a></li>
        <li><a href="products.html">产品服务</a></li>
        <li><a href="about.html">关于我们</a></li>
        <li><a href="contact.html">联系我们</a></li>
      </ul>
    </div>
  </nav>

  <!-- Hero（签名元素：光效 + 数据滚动） -->
  <header class="hero">
    <div class="hero-glow"></div>
    <div class="container">
      <h1 class="reveal">一句话主标题<br><span class="grad-text">副标题强调点</span></h1>
      <p class="reveal">一句话价值主张说明，说清目标用户获得什么。</p>
      <div class="reveal">
        <a class="btn" href="contact.html">立即咨询</a>
        <a class="btn btn-outline" href="products.html">了解产品</a>
      </div>
      <!-- 数据滚动（签名元素） -->
      <div class="stats">
        <div class="stat"><div class="num" data-count="99">0</div><div class="label">% 满意度</div></div>
        <div class="stat"><div class="num" data-count="1000">0</div><div class="label">+ 客户</div></div>
        <div class="stat"><div class="num" data-count="120">0</div><div class="label">+ 城市</div></div>
        <div class="stat"><div class="num" data-count="8">0</div><div class="label">年专注</div></div>
      </div>
    </div>
  </header>

  <!-- 核心特性（玻璃卡片网格） -->
  <section class="section section-alt">
    <div class="container">
      <h2 class="text-center reveal">核心优势</h2>
      <div class="grid" style="margin-top:40px">
        <div class="card reveal"><span class="card-icon">🚀</span><h3>优势一</h3><p>一句话描述。</p></div>
        <div class="card reveal"><span class="card-icon">🛡️</span><h3>优势二</h3><p>一句话描述。</p></div>
        <div class="card reveal"><span class="card-icon">⚡</span><h3>优势三</h3><p>一句话描述。</p></div>
      </div>
    </div>
  </section>

  <!-- CTA -->
  <section class="section text-center">
    <div class="container">
      <h2 class="reveal">准备好了吗？</h2>
      <p class="muted reveal">联系我们获取更多信息。</p>
      <a class="btn reveal" href="contact.html">联系我们</a>
    </div>
  </section>

  <!-- 共享页脚 -->
  <footer class="footer">
    <div class="container">
      <div>
        <h4>公司名称</h4>
        <p>一句话公司简介。</p>
      </div>
      <div>
        <h4>快速导航</h4>
        <ul>
          <li><a href="index.html">首页</a></li>
          <li><a href="products.html">产品服务</a></li>
          <li><a href="about.html">关于我们</a></li>
          <li><a href="contact.html">联系我们</a></li>
        </ul>
      </div>
      <div>
        <h4>联系方式</h4>
        <ul>
          <li>电话：010-12345678</li>
          <li>邮箱：contact@example.com</li>
          <li>地址：北京市××区××路×号</li>
        </ul>
      </div>
      <p class="copyright">© 2026 公司名称. All rights reserved.</p>
    </div>
  </footer>

  <script>
    // 滚动揭示 + 数据滚动（编排动效，尊重 reduced motion）
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!prefersReduced) {
      const io = new IntersectionObserver((entries) => {
        entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('visible'); io.unobserve(e.target); } });
      }, { threshold: 0.15 });
      document.querySelectorAll('.reveal').forEach((el) => io.observe(el));

      // 数据滚动：进入视口后数字递增
      const numIO = new IntersectionObserver((entries) => {
        entries.forEach((e) => {
          if (!e.isIntersecting) return;
          const el = e.target, target = Number(el.dataset.count);
          const t0 = performance.now(), dur = 1200;
          (function tick(t) {
            const p = Math.min((t - t0) / dur, 1);
            el.textContent = Math.round(target * (1 - Math.pow(1 - p, 3))).toLocaleString();
            if (p < 1) requestAnimationFrame(tick);
          })(t0);
          numIO.unobserve(el);
        });
      }, { threshold: 0.5 });
      document.querySelectorAll('.num[data-count]').forEach((el) => numIO.observe(el));
    } else {
      document.querySelectorAll('.num[data-count]').forEach((el) => { el.textContent = Number(el.dataset.count).toLocaleString(); });
      document.querySelectorAll('.reveal').forEach((el) => el.classList.add('visible'));
    }
  </script>
</body>
</html>
```

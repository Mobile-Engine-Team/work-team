# Template: multi-page-site/about.html

目标输出文件：`multi-page-site/about.html`。复制下方代码围栏中的内容，并将当前模板文件名末尾的 `.md` 去掉后作为交付文件名。

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>关于我们 - 公司名称</title>
  <meta name="description" content="了解公司名称的使命、历程与团队">
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <nav class="navbar">
    <div class="container">
      <a class="brand" href="index.html">公司名称</a>
      <ul class="nav-links">
        <li><a href="index.html">首页</a></li>
        <li><a href="products.html">产品服务</a></li>
        <li><a href="about.html" class="active">关于我们</a></li>
        <li><a href="contact.html">联系我们</a></li>
      </ul>
    </div>
  </nav>

  <section class="section">
    <div class="container">
      <h1>关于我们</h1>
      <p>公司使命/愿景的一段介绍文字，说明公司做什么、为什么做、价值主张。</p>
    </div>
  </section>

  <!-- 发展历程（图文交替特性区） -->
  <section class="section section-alt">
    <div class="container">
      <h2 class="text-center">发展历程</h2>
      <div style="margin-top:32px">
        <div class="feature">
          <div class="feature-media">2019</div>
          <div>
            <h3>成立</h3>
            <p class="muted">里程碑描述。</p>
          </div>
        </div>
        <div class="feature">
          <div class="feature-media">2023</div>
          <div>
            <h3>突破</h3>
            <p class="muted">里程碑描述。</p>
          </div>
        </div>
        <div class="feature">
          <div class="feature-media">2026</div>
          <div>
            <h3>现在</h3>
            <p class="muted">当前状态描述。</p>
          </div>
        </div>
      </div>
    </div>
  </section>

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
</body>
</html>
```

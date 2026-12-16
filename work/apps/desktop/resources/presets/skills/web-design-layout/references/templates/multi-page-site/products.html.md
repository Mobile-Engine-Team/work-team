# Template: multi-page-site/products.html

目标输出文件：`multi-page-site/products.html`。复制下方代码围栏中的内容，并将当前模板文件名末尾的 `.md` 去掉后作为交付文件名。

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>产品服务 - 公司名称</title>
  <meta name="description" content="公司名称的产品与服务列表">
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <nav class="navbar">
    <div class="container">
      <a class="brand" href="index.html">公司名称</a>
      <ul class="nav-links">
        <li><a href="index.html">首页</a></li>
        <li><a href="products.html" class="active">产品服务</a></li>
        <li><a href="about.html">关于我们</a></li>
        <li><a href="contact.html">联系我们</a></li>
      </ul>
    </div>
  </nav>

  <section class="section">
    <div class="container">
      <h1 class="text-center">产品与服务</h1>
      <div class="grid" style="margin-top:32px">
        <div class="card">
          <h3>产品/服务一</h3>
          <p>功能说明与适用场景。</p>
        </div>
        <div class="card">
          <h3>产品/服务二</h3>
          <p>功能说明与适用场景。</p>
        </div>
        <div class="card">
          <h3>产品/服务三</h3>
          <p>功能说明与适用场景。</p>
        </div>
        <div class="card">
          <h3>产品/服务四</h3>
          <p>功能说明与适用场景。</p>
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

# Template: multi-page-site/contact.html

目标输出文件：`multi-page-site/contact.html`。复制下方代码围栏中的内容，并将当前模板文件名末尾的 `.md` 去掉后作为交付文件名。

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>联系我们 - 公司名称</title>
  <meta name="description" content="联系公司名称：电话、邮箱、地址、留言表单">
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <nav class="navbar">
    <div class="container">
      <a class="brand" href="index.html">公司名称</a>
      <ul class="nav-links">
        <li><a href="index.html">首页</a></li>
        <li><a href="products.html">产品服务</a></li>
        <li><a href="about.html">关于我们</a></li>
        <li><a href="contact.html" class="active">联系我们</a></li>
      </ul>
    </div>
  </nav>

  <section class="section">
    <div class="container">
      <h1 class="text-center">联系我们</h1>
      <p class="text-center muted" style="margin-bottom:32px">欢迎留言咨询，我们会尽快回复</p>
      <div class="form-card">
        <!-- 静态表单（纯前端展示；如需保存留言需接后端） -->
        <form onsubmit="return false">
          <div class="form-row">
            <label for="name">姓名</label>
            <input id="name" type="text" placeholder="您的姓名">
          </div>
          <div class="form-row">
            <label for="phone">电话</label>
            <input id="phone" type="tel" placeholder="您的联系电话">
          </div>
          <div class="form-row">
            <label for="message">留言</label>
            <textarea id="message" rows="5" placeholder="请描述您的需求"></textarea>
          </div>
          <button class="btn" type="submit">提交留言</button>
        </form>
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

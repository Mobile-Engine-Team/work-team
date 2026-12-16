---
name: browser-setup
description: 试用 MobileWork 内置浏览器
---

直接使用系统内置工具，无需先加载浏览器技能或启动 CLI：

1. 调用 `browser_navigate({request:{operation:"open",url:"https://example.com"}})`，打开当前任务的内置浏览器。
2. 调用 `browser_inspect({request:{operation:"snapshot"}})`，读取网页并根据实际页面内容简要报告标题。

不传浏览器 ID、CDP 地址、端口或其他目标选择参数，不得仅凭侧栏已打开就宣称成功。

此命令不得使用 `cmit-browser` CLI、猜测 CDP 端口、打开外部浏览器或操作
MobileWork 应用本身。内置浏览器工具不可用时，报告真实错误并停止，不切换浏览器链路。

回复简短，围绕实际操作结果。

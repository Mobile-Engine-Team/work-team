# FAQ：文件与数据处理


适用场景：用户找不到任务生成的文件、需要日志文件路径定位问题时，按本文件的官方口径作答。

## Q：找不到任务生成的文件？

输出路径不明确。

1. 查看任务结果区域底部的文件链接；
2. 点击文件链接直接打开；
3. 或在输出路径 `~/cmcc/.mobilework/workspace/output` 中查找。

## Q：日志文件路径

**Windows 电脑的日志文件路径**：

- `%USERPROFILE%/cmcc/.mobilework/electron/logs/`
- `%USERPROFILE%/cmcc/.mobilework/xdg/data/opencode/`

如果是登录/认证类的问题，增加如下两个文件：

- `%USERPROFILE%/cmcc/.mobilework/session.json`
- `%USERPROFILE%/cmcc/.mobilework/current-account.json`

**国产系统的日志文件路径**：

- `~/cmcc/.mobilework/electron/logs/`
- `~/cmcc/.mobilework/xdg/data/opencode/`

如果是登录/认证类的问题，增加如下两个文件：

- `~/cmcc/.mobilework/session.json`
- `~/cmcc/.mobilework/current-account.json`

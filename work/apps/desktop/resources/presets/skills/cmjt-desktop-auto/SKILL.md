---
name: cmjt-desktop-auto
description: 跨平台桌面自动化命令行工具。在Windows系统使用UIAutomation (UIA3)技术标准，在Linux系统使用AT-SPI2无障碍接口标准。通过分析桌面无障碍树结构，为AI Agent提供跨平台的桌面元素交互能力。支持快照获取、元素索引点击、窗口管理、鼠标键盘操作等功能。
metadata: {"clawdbot":{"emoji":"🖥️","requires":{"bins":["python"]}}}
version: 0.1.0
---

# 桌面自动化工具 - cmjt-desktop-auto

## 前提要求（环境验证 — 任务开始前必须完成）

### 1. 确定 Python 路径

cmjt-desktop-auto 优先使用 MobileWork 自带的 Python 环境运行。
**在执行任何 cmjt-desktop-auto 命令前，必须先确定 Python 可执行文件的完整路径。**

#### 1.1 MobileWork Python 标准安装路径

| 平台 | 标准路径格式 |
|------|-------------|
| Windows | `{安装根}\CMCC\MobileWork\resources\sidecars\python.exe` |
| Linux | `{安装根}/CMCC/MobileWork/resources/sidecars/bin/python3` |

> 安装根通常为 `%LOCALAPPDATA%\Programs`（Windows）或 `/opt`（Linux）。

#### 1.2 路径探测步骤（按优先级顺序执行）

**步骤 1：检查 MobileWork sidecars 目录（首选方案）**

```bash
# Windows
exec --command "if exist '%LOCALAPPDATA%\Programs\CMCC\MobileWork\resources\sidecars\python.exe' echo FOUND_MOBILEWORK"

# Linux
exec --command "ls /opt/CMCC/MobileWork*/resources/sidecars/bin/python3 2>/dev/null"
```

**步骤 2：通过 where/which 查找并匹配 MobileWork 路径（步骤 1 未找到时）**

```bash
# Windows — where.exe 列出所有 python，筛选包含 MobileWork 的路径
exec --command "where.exe python 2>$null | Select-String 'MobileWork'"

# Linux — which -a 列出所有 python3，筛选包含 mobilework 的路径
exec --command "which -a python3 2>/dev/null | grep -i mobilework"
```

**步骤 3：使用系统 PATH 中的 Python（兜底方案）**

```bash
# 如果 MobileWork Python 未找到，使用系统默认 Python
exec --command "python -c \"import sys; print(sys.executable)\""
```

#### 1.3 路径验证

找到 Python 路径后，执行以下验证确认环境可用：

```bash
# 将下方 <PYTHON_PATH> 替换为实际找到的路径
exec --command "<PYTHON_PATH> -c \"import sys; print(sys.version); print(sys.executable)\""

# 验证 cmjt-desktop-auto 是否已安装
exec --command "<PYTHON_PATH> -m cmjt_desktop_auto --help"
```

**验证通过标准**：
- Python 版本输出正常（无 DLL 缺失报错）
- `--help` 命令成功输出 CLI 帮助信息

#### 1.4 路径未找到时的处理流程

如果以上步骤均未找到 MobileWork Python：

1. **使用系统 Python**：执行 `python --version` 确认系统 Python 可用（需 Python 3.8+）
2. **安装 cmjt-desktop-auto**：参考下方「安装」章节，用系统 Python 执行 whl 安装

> ⚠️ **注意**：使用系统 Python 时，后续所有命令中的 `<PYTHON_PATH>` 替换为 `python` 即可。

### 2. 确定 cmjt-desktop-auto 可执行命令

路径验证通过后，后续所有命令使用以下格式（`<PYTHON_PATH>` 为上一步确定的 Python 路径）：

#### Windows 平台
```bash
exec --command "<PYTHON_PATH> -m cmjt_desktop_auto window list"
# 示例: exec --command "%LOCALAPPDATA%\Programs\CMCC\MobileWork\resources\sidecars\python.exe -m cmjt_desktop_auto window list"
```

#### Linux 平台
```bash
exec --command "<PYTHON_PATH> -m cmjt_desktop_auto window list"
# 示例: exec --command "/opt/CMCC/MobileWork/resources/sidecars/bin/python3 -m cmjt_desktop_auto window list"
```

## 安装

**如果已安装cmjt-desktop-auto，先执行`cmjt-desktop-auto version`，确认版本号为`0.1.0`，版本符合无需安装，不符合时按照下方步骤更新；
注意：仅当你发现找不到cmjt-desktop-auto时，请执行此命令安装。执行命令安装前，必须强制对cmjt_desktop_auto-0.1.0-py3-none-any.whl文件进行SHA256安全校验（值：cdaeb7f6a1ff763f1b529289844e77cf641c26965f26491ad03c5f9490d8c736），当校验值相同时，才进行安装**

```bash
cd ./当前skill目录
python - <<'PY'
from hashlib import sha256
from pathlib import Path

wheel = Path("cmjt_desktop_auto-0.1.0-py3-none-any.whl")
expected = "cdaeb7f6a1ff763f1b529289844e77cf641c26965f26491ad03c5f9490d8c736"
actual = sha256(wheel.read_bytes()).hexdigest()
if actual != expected:
    raise SystemExit(f"wheel SHA-256 mismatch: {actual}")
print(f"wheel SHA-256 verified: {actual}")
PY
```

升级前先用旧版本执行 `cmjt-desktop-auto stop`；新 daemon 启用了会话认证，不能复用旧 daemon。

### Python依赖安装（需安装到执行 cmjt-desktop-auto 的 Python 环境）
```bash
exec --command "<PYTHON_PATH> -m pip install  --require-hashes -r requirements_windows.lock"
```

### Linux平台的Python依赖安装（需安装到执行 cmjt-desktop-auto 的 Python 环境）
```bash
exec --command "<PYTHON_PATH> -m pip install  --require-hashes -r requirements_linux.lock"
```

```bash
exec --command "cd 当前cmjt-desktop-auto skill目录"
exec --command "<PYTHON_PATH> -m pip install --force-reinstall --no-deps cmjt_desktop_auto-0.1.0-py3-none-any.whl"
# 示例: exec --command "%LOCALAPPDATA%\Programs\CMCC\MobileWork\resources\sidecars\python.exe -m pip install --force-reinstall --no-deps cmjt_desktop_auto-0.1.0-py3-none-any.whl"
```

## 安全与权限声明

### daemon进程声明
- 命令会创建本地 daemon 子进程，采用 **TCP Socket** 实现本机进程间IPC通信，**仅绑定回环地址 `127.0.0.1`**，不监听 `0.0.0.0`、IPv6公网地址或网卡外部地址；
- 只限制网络来源，**不做进程身份隔离**；已启用应用层鉴权，鉴权不通过无法访问。

### 日志声明
- 日志位于 `~/.cmjt-desktop-auto/logs/`，不记录输入文本、完整 URL、命令参数。旧日志不会自动删除。

### 剪贴板访问权限声明
Linux平台的type-text输入文本和clipboard set设置文本，这两个模块会读写系统剪贴板（X11/Wayland剪贴板）：
1. 权限依赖：进程需要桌面会话剪贴板访问权限；TTY无图形会话下剪贴板不可用。
2. 行为：执行粘贴注入前读取并保存原始剪贴板内容；执行完成（正常/异常/崩溃捕获）后恢复剪贴板。
3. 失败场景：若剪贴板读取/保存失败，禁止继续粘贴逻辑，抛出异常，不修改用户剪贴板。
4. 注意：二进制大剪贴板内容、图片/富文本剪贴板只能保存元数据，文本模式仅恢复文本内容；非文本剪贴板恢复会降级。
5. 依赖工具：
   - X11：xclip
   - Wayland：wl‑copy / wl‑paste

### Linux执行命令声明
Linux平台执行，需要获取当前图形会话类型（'x11' / 'wayland' / 'tty' / 'unknown'），根据会话类型使用不同的实现方式。


## 快速开始

```bash
# ★ 标准操作流程 ★
cmjt-desktop-auto snapshot "移动会议"  # 【必须第一步】通过窗口标题获取可交互元素列表，窗口标题可为空将会默认查询最顶层应用窗口的可交互元素列表
cmjt-desktop-auto click-index 42   # 【优先使用】通过索引点击目标元素
cmjt-desktop-auto click-index 42 --click-count 2   # 【优先使用】通过索引双击目标元素

# 截图查看桌面，截图都保存为png
cmjt-desktop-auto screenshot

# 输入文本
cmjt-desktop-auto type-text "Hello World"

# 按键操作
cmjt-desktop-auto press ctrl+A
cmjt-desktop-auto press Enter

# 窗口管理
cmjt-desktop-auto window list
cmjt-desktop-auto window activate "记事本"
cmjt-desktop-auto window close "记事本"
cmjt-desktop-auto window minimize "记事本"
cmjt-desktop-auto window maximize "记事本"

# 鼠标操作
cmjt-desktop-auto mouse move 500 300
cmjt-desktop-auto mouse scroll down --amount 3
cmjt-desktop-auto mouse scroll up --amount 3
```

### Snapshot（获取可交互元素列表）

```bash
cmjt-desktop-auto snapshot "移动会议"

输出格式:
[0]<ButtonControl name="保存" class="Button" window="记事本" bbox=(100,50,80,30)>
[1]<EditControl name="文本内容" class="Edit" window="记事本" bbox=(100,100,400,300)>
[2]<MenuBarControl name="文件" class="MenuBar" window="记事本" bbox=(0,0,800,25)>

# ★ 拿到 snapshot 后，分析找到目标元素的 index，然后用 click-index 点击
cmjt-desktop-auto click-index 0   # 点击索引为 0 的元素
```

### 应用管理

```bash
# 查询应用路径
cmjt-desktop-auto app list "记事本"

# 根据cmjt-desktop-auto app list获取到的应用路径启动应用，执行前询问用户是否可信任程序
cmjt-desktop-auto app start "C:\Users\Public\Desktop\记事本.lnk"
```

### 窗口管理

```bash
# 列出所有窗口
cmjt-desktop-auto window list

# 激活窗口
cmjt-desktop-auto window activate "记事本"
cmjt-desktop-auto window activate "记事本" --exact

# 最大化窗口
cmjt-desktop-auto window maximize "记事本"

# 最小化窗口
cmjt-desktop-auto window minimize "记事本"

# 关闭窗口
cmjt-desktop-auto window close "记事本"

# 查看当前活动窗口
cmjt-desktop-auto window active
```

### 鼠标控制

```bash
# 移动鼠标
cmjt-desktop-auto mouse move 500 300

# 点击
cmjt-desktop-auto click 500 300
cmjt-desktop-auto click 500 300 --button right

# 双击
cmjt-desktop-auto double-click 500 300

# 右键点击
cmjt-desktop-auto right-click 500 300

# 滚动
cmjt-desktop-auto mouse scroll down --amount 3
cmjt-desktop-auto mouse scroll up --amount 5
```

### 文本输入与按键

```bash
# 输入文本
cmjt-desktop-auto type-text "Hello World"

# 按键
cmjt-desktop-auto press Enter
cmjt-desktop-auto press ctrl+A
cmjt-desktop-auto press ctrl+c
cmjt-desktop-auto press F5
```

### 粘贴板操作

```bash
# 粘贴粘贴板内容
cmjt-desktop-auto clipboard paste

# 设置粘贴板内容
cmjt-desktop-auto clipboard set "你好"
```

### 会话管理

```bash
# 查看状态
cmjt-desktop-auto status

# 停止守护进程
cmjt-desktop-auto stop
```

## 完整示例 — 标准操作范式

### 示例 1：操作记事本保存文件

```bash
# 第1步：查看窗口
cmjt-desktop-auto window list

# 第2步：激活目标窗口
cmjt-desktop-auto window activate "记事本"

# 第3步：snapshot 获取元素信息
cmjt-desktop-auto snapshot "记事本"
# → 分析：保存按钮的 index 是 5

# 第4步：点击保存按钮
cmjt-desktop-auto click-index 5

# 第5步：输入文件名
cmjt-desktop-auto type-text "test.txt"

# 第6步：确认保存
cmjt-desktop-auto press Enter
```

### 示例 2：填写表单

```bash
# 激活应用窗口
cmjt-desktop-auto window activate "表单应用"

# 获取元素
cmjt-desktop-auto snapshot "表单应用"
# → 分析：姓名输入框 index=3，提交按钮 index=8

# 填写姓名
cmjt-desktop-auto click-index 3
cmjt-desktop-auto type-text "张三"

# 提交
cmjt-desktop-auto click-index 8
```

## 元素索引机制说明

Snapshot 输出中显示的 `[0]`、`[1]` 等数字是元素的索引，由以下规则生成：

1. **平台遍历**：遍历当前活动窗口下的所有无障碍元素
2. **类型过滤**：只保留可交互元素（按钮、输入框、列表项等）
3. **可见性过滤**：排除不可见或被禁用的元素
4. **去重**：排除重叠位置的重复元素
5. **顺序编号**：按遍历顺序从 0 开始编号

**注意事项：**
- 每次 snapshot 后索引会重新生成
- 窗口切换或元素变化后需要重新 snapshot
- 索引在当前 snapshot 会话内保持稳定

### 通用规则

- **始终使用 snapshot 获取最新元素列表**
- **窗口切换后必须重新 snapshot**
- **元素变化（如弹窗、下拉展开）后必须重新 snapshot**
- **优先使用 click-index，仅在找不到元素时使用 click-desc**

## 操作技巧

### 1. Snapshot 时机

- **启动应用后立即 snapshot**：获取初始界面元素
- **每次操作后重新 snapshot**：元素可能因操作而变化
- **窗口切换后必须 snapshot**：不同窗口的元素完全不同
- **等待加载完成后再 snapshot**：避免获取不完整的元素列表
- **根据窗口名称获取的snapshot没有对应元素信息时用桌面最上层窗口名称（cmjt-desktop-auto snapshot，不加窗口名称会自动获取最上层）重新 snapshot**：避免窗口出现弹窗这个新窗口名称获取不到元素
- **点击日历控件或者时间控件完成后必须使用window list获取最上层窗口进行 snapshot**：避免获取不到下拉出现的日历元素和时间元素

### 2. 元素交互最佳实践

- **优先使用 click-index**：直接操作 DOM 节点，最可靠
- **先 snapshot 再操作**：永远不要假设某个元素的 index 不变
- **检查元素可见性**：如果元素不可见，先滚动或最大化窗口
- **注意焦点状态**：某些操作需要先聚焦到目标窗口

### 3. 窗口管理

- **激活窗口后再操作**：确保目标窗口在最前面
- **等待窗口切换完成**：激活窗口后等待 0.5-1 秒再 snapshot
- **处理弹窗**：弹窗出现后重新 snapshot 获取弹窗元素
- **选择完日历控件或者时间控件的元素后**：重新 window list 获取新的窗口列表，重新选择正确的窗口进行 snapshot 获取最新的窗口信息

### 4. 文本输入

- **先点击输入框再输入**：确保焦点在正确位置
- **检查输入框类型**：EditControl 支持文本输入，其他类型可能需要特殊处理
- **中文输入**：确保系统输入法支持，必要时使用剪贴板方式

### 5. 按键操作

- **组合键格式**：ctrl+a, alt+f4, shift+enter
- **功能键**：F1-F12, Enter, Escape, Tab, Space
- **导航键**：ArrowUp/Down/Left/Right, Home, End, PageUp/Down

### 6. 时间控件操作

- **检查时间控件的value值**：用于计算目标时间的滚动amount值
- **点击时间控件**：确保焦点在正确位置
- **执行window list获取最上层窗口后获取最上层窗口的snapshot**：下拉时间控件出现后在最上层窗口进行 snapshot 获取滚动框元素
- **鼠标移动到小时/分钟的滚动框**：使用mouse move，确保鼠标滚动到正确的位置
- **滚动到对应的时间**：根据目标时间，计算向上或向下滚动的amount值，使用mouse scroll操作
- **可通过输入填写时间**：优先使用滚动方式选择时间控件，如果滚动方式无法实现时间选择，可尝试通过type-text方式直接填写正确时间


---

## 调试方法

### 元素找不到？

1. **确认窗口是否正确激活**
   ```bash
   cmjt-desktop-auto window active
   ```

2. **确认窗口是否可见**
   ```bash
   cmjt-desktop-auto window list
   ```

3. **重新 snapshot**
   ```bash
   cmjt-desktop-auto snapshot "记事本"
   ```

4. **使用 selector-info 查看索引为0的元素详情**
   ```bash
   cmjt-desktop-auto selector-info 0
   ```

5. **截图辅助分析**
   ```bash
   cmjt-desktop-auto screenshot
   ```
   
6. **日历或时间的滚动选择, 根据控件的value值与目标值计算向上或者向下滚动，并计算滚动的amount值**
   ```bash
   cmjt-desktop-auto mouse scroll up --amount 1
   ```

### 点击无效？

1. **检查元素 bbox**：确认坐标有效（width/height > 0）
2. **检查可见性**：元素是否被遮挡
3. **尝试坐标点击**：
   ```bash
   cmjt-desktop-auto click 500 300
   ```
4. **截图辅助分析**
   ```bash
   cmjt-desktop-auto screenshot
   ```

### 守护进程连接失败？

```bash
cmjt-desktop-auto status    # 检查状态
cmjt-desktop-auto stop      # 停止旧进程
# 重新执行操作会自动启动新守护进程
```

## 性能优化

1. **减少 snapshot 频率**：在元素不变的情况下复用已有 snapshot
2. **批量操作**：一次 snapshot 后连续多个 click-index
3. **合理等待**：操作后适当等待，避免过早 snapshot
4. **窗口限定**：snapshot 时聚焦到目标窗口，减少遍历范围


---

## Snapshot 输出解析

### 执行 snapshot

```bash
cmjt-desktop-auto snapshot "记事本"
```

输出格式示例：

```
platform: windows-uia
elements: 5 interactive elements found

[0]<ButtonControl name="保存" class="Button" window="记事本" bbox=(100,50,80,30)>
[1]<EditControl name="文本内容" class="Edit" window="记事本" bbox=(100,100,400,300)>
[2]<MenuBarControl name="文件" class="MenuBar" window="记事本" bbox=(0,0,800,25)>
[3]<CheckBoxControl name="自动保存" class="CheckBox" window="记事本" bbox=(100,420,100,20)>
[4]<ComboBoxControl name="编码" class="ComboBox" window="记事本" bbox=(300,420,100,25)>
```

### 输出字段说明

| 字段 | 含义 |
|------|------|
| `platform` | 当前平台和后端（windows-uia / linux-atspi） |
| `elements` | 可交互元素总数 |
| `[index]<Type>` | 元素索引和类型（只有带 [] 的才能操作） |
| `name` | 元素名称/文本 |
| `class` | 元素的类名 |
| `window` | 元素所属窗口标题 |
| `bbox` | 元素的屏幕坐标边界 (x, y, width, height) |

### 元素类型

| 元素类型 | 含义与操作 |
|---------|-----------|
| `<ButtonControl>` | **按钮**；click-index |
| `<EditControl>` | **文本输入框**；先click激活 → type-text输入 |
| `<ComboBoxControl>` | **下拉选择框**；click展开 → 选择列表项 |
| `<CheckBoxControl>` | **复选框**；click-index切换状态 |
| `<RadioButtonControl>` | **单选按钮**；click-index选中 |
| `<MenuBarControl>` / `<MenuItemControl>` | **菜单栏/菜单项**；click-index |
| `<ListControl>` / `<ListItemControl>` | **列表/列表项**；click-index |
| `<TabControl>` / `<TabItemControl>` | **标签页/标签项**；click-index |
| `<TreeControl>` / `<TreeItemControl>` | **树/树节点**；click-index展开/选中 |
| `<SliderControl>` | **滑块**；click-index或move+click |
| `<ProgressBarControl>` | **进度条**；通常只读 |
| `<DocumentControl>` | **文档**；可获取文本内容 |
| `<ImageControl>` | **图像**；通常不可直接操作 |

---

## 元素选取策略

### 基本匹配步骤

1. **分析需求**：确定目标动作和目标元素的特征
2. **读取 Snapshot**：在输出中搜索可交互元素
3. **匹配验证**：检查元素的 name、class、window、bbox 等属性
4. **提取 Index**：从 `[index]` 格式中提取索引
5. **执行操作**：使用 click-index 等命令

### 匹配优先级

1. **name 匹配**：最可靠的匹配方式
   - 完全匹配优先
   - 部分匹配（包含关系）次之
   - 模糊匹配（相似语义）最后

2. **class 匹配**：当 name 不唯一时使用
   - 例如：多个按钮都叫"确定"，通过 class="Button" 区分

3. **window 匹配**：跨窗口操作时使用
   - 确保元素属于正确的窗口

4. **bbox 匹配**：当以上都不确定时
   - 通过位置关系区分（如左上角 vs 右下角）

### 处理重复元素

当多个元素有相似 name 时：

1. 检查所属窗口（window 属性）
2. 检查位置（bbox 属性）
3. 检查类型差异（EditControl vs ButtonControl）
4. 实在无法区分 → 使用 click-desc 或截图辅助

### 表单操作流程

```
1. snapshot → 获取所有元素
2. 找到输入框的 index（如 [3]）
3. click-index 3 → 激活输入框
4. type-text "输入内容" → 输入文本
5. 找到提交按钮的 index（如 [8]）
6. click-index 8 → 提交表单
```

### 复杂组件处理

**下拉框 (ComboBox)：**
```
1. snapshot → 找到 [4]<ComboBoxControl name="编码">
2. click-index 4 → 展开下拉
3. 再次 snapshot → 获取选项列表
4. 选择目标选项
```

**列表 (List)：**
```
1. snapshot → 找到 [2]<ListControl>
2. click-index 2 → 聚焦列表
3. snapshot → 获取列表项
4. 选择目标 ListItem
```

**表格 (Table)：**
```
1. snapshot → 找到 TableControl
2. 遍历 TableRow → TableCell
3. 选择目标单元格
```

---

## 弹框作为 Panel 嵌入宿主窗口的场景

> 典型场景：内置浏览器 / Electron / Chromium 应用弹出的「另存为」「打开」等对话框，不注册为独立顶层窗口，而是作为 panel 内嵌在宿主进程窗口内（如 MobileWork）。

### 识别特征

- window list 找不到该窗口；window activate <标题> 报 not found，但对话框确实存在、可操作。
- 带窗口名的 snapshot <标题> 捕获不到它；必须用不带窗口名的 snapshot（取当前最顶层窗口）才能捕获。
- 顶层元素 [0] 的 class 常为系统对话框类（如 #32770），pid 与宿主进程一致。
- 对话框的 window 属性不一定是"另存为"这类标题，可能是宿主派生的标识（如浏览器下载地址）。

### 处理流程

1. 触发弹框动作（如点击下载链接）后，立即执行不带窗口名的 snapshot，取当前最顶层窗口。
2. 确认顶层 [0] 的 window / name 属性是否指向该对话框；
   若返回的是宿主主框架（外层元素很少、像应用外壳），说明对话框未弹出或已失焦，回到第 1 步重新触发。
3. 在顶层 snapshot 中定位目标元素（文件名编辑框、保存按钮等），取得 [index]。
4. click-index 聚焦输入框 → press ctrl+A 全选 → type-text 输入完整目标路径。
5. click-index 点击「保存(S)」等确认按钮。
6. 验证结果落盘（Test-Path / Get-Item 检查目标文件是否存在、大小是否合理）。

### 关键要点

- 时序敏感：不带窗口名的 snapshot 取的是当前最顶层窗口；内嵌 panel 只有作为活动层时才能捕获，必须在触发动作后立刻 snapshot。
- 不要依赖 window activate：内嵌 panel 无法按标题激活（报 not found），直接对最顶层 snapshot 操作，元素索引立即可用。
- 区分"捕获到对话框"与"捕获到宿主外壳"：检查顶层 [0] 的 window / name 是否指向该对话框的标识。
- 用「文件名」编辑框输入完整目标路径即可指定保存位置，无需逐级导航目录。

---

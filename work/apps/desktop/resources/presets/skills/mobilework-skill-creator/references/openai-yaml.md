# 展示元数据

宿主从 `agents/openai.yaml` 读取展示信息；文件名和字段是兼容接口。

```yaml
interface:
  display_name: 材料核验助手
  short_description: 核对材料中的金额、日期和引用并生成可追溯结果，适用于交付前检查与差异整理。
  default_prompt: 使用 $material-checker 核对这份材料并说明依据。
  icon_small: ./assets/icon-small.svg
  icon_large: ./assets/icon-large.svg
  brand_color: '#0958D9'
```

`display_name` 等于最终正文第一个一级标题。`short_description` 为最终 description 的连续片段，长度 25–64 字符。`default_prompt` 包含完整 `$<机器ID>`，不是该 ID 的前缀。颜色使用六位十六进制。

先解析已有文件，再决定写入；损坏 YAML、无效图标或非法字段直接失败，保留原文件。更新保留合法 `dependencies`、`policy`、其他顶层及界面扩展。不要使用 `displayprompt`、`name`、`desc` 等别名代替接口字段。

`init_skill` 会在私有构建目录中生成展示元数据并完成校验，再发布最终技能目录。手写或导入的草稿可能只有 `SKILL.md`；这时 `quick_validate` 返回缺少元数据和非零退出码，且不写入任何文件。已授权创建或更新时，应在同一轮执行 `generate_openai_yaml <skill-dir>`，确认成功后再次执行 `quick_validate <skill-dir>`，通过后继续已请求的交付。不能把修复命令留作最终答复而停止任务。

只有文件确实缺失才按上述路径补全；损坏 YAML 或不安全资源仍是阻塞，不删除原文件重试。仅请求检查时保留只读边界。生成器没有被实际调用，或没有它的退出结果时，不将校验失败描述成生成器崩溃、宿主中断或生成成功。

默认图标按机器 ID 的 SHA-256 生成，尺寸 128 和 512，重复生成保持字节一致。自定义图标必须是根目录内的普通文件，不接受符号链接或越界路径；小图不超过 512 KiB，大图不超过 2 MiB。支持 SVG、PNG、JPEG、WebP，内容须与扩展名匹配。SVG 禁止脚本、事件、外部引用和活动内容。

生成器可选参数以 `python3 -m scripts.generate_openai_yaml --help` 为准。扩展字段同样接受敏感内容检查，不因藏在合法 YAML 结构中而放行。

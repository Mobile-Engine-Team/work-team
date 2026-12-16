# 生图服务（公众版 · 宿主 ImageGen）

对标 `teleagent_pptx/references/shared/image-gen.md`：公众版模型自带文生图 / 读图能力，**禁止**调用独立生图网关与聚智 VL。

权威策略仍见 `SPEC.md` §1.1（何时配图、何时降级色块）。本文件只说明**怎么调宿主工具**。

## Hard（禁网关）

| 禁止 | 正确做法 |
|------|----------|
| `mobilework_auth_request` / `juzhi_*` / `aippt_image_gen_*` | 不鉴权、不注入网关凭证 |
| `python scripts/image_gen.py` | 宿主 **ImageGen** 工具 |
| `ensure_img_desc` 调聚智 VL / `describe_images` 烧 VL | 宿主 **Read** 直接读 PNG/JPG（多模态）写图意 |
| 随意公网生图 API | 只用宿主 ImageGen |

`scripts/image_gen_config.can_image_gen()` 恒为 False；误跑 `image_gen.py` 会立刻失败并打印 `ACT=`。

## 何时生图

要配图且这一页没有对得上的源图时（`image_option` 不是 `none`）才生图。  
服务失败 / 画面对不上页题 → 再试 1 次 → 仍不行只降该槽为色块。  
连续多张失败 → 放弃剩余生图槽；已挂源图保留。

## 调用（宿主 ImageGen）

1. 写清 prompt：这一页要讲的具体对象（产品、界面、流程、对照物）。图不承载必须可读的精确数字或长中文标题。
2. 按槽位比例选尺寸（推荐默认 **1280×720**；左文右图可按槽比改高）。
3. 调用宿主 **ImageGen**；返回后**同回合**重命名为语义名并移到工程：

```text
<project>/images/slide-{页}-{主题}.png
```

4. 用宿主 **Read** 读该 PNG，核对构图是否对得上页题。对不上再 ImageGen 1 次；仍对不上 → 状态「已降级」，不挂进 HTML，改形状。
5. 生图服务合规水印不判 FAIL。

## 材料图图意（宿主 Read）

有用户/文档抽图时：

1. 可用 `postprocess --action ensure_img_desc` 只写**文件名+尺寸 stub**（公众版不调 VL）。
2. 需要语义挂图时：宿主 **Read** 打开 `images/*.png|jpg`，把图意写入 `img_desc.json` 的 `desc`（或按文件名/题注挂图）。
3. **禁止**问用户描述图；**禁止** `mobilework_auth_request`。

## 约束摘要

- Prompt / 读图核对 / 降级规则与质量档、快速档相同（SPEC §1.1）。
- 禁止 CDN 外链；禁止把 `scripts/image_gen.py` 当备用网关。

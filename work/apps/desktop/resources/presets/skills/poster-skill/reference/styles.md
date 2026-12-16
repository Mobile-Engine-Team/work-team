# 风格预设

按提示词情绪选一行；用户指定品牌色时，用品牌色替换 `--accent`，其余按明度关系推算。

## 暗色科技

```css
:root {
  --bg: #070b14;
  --surface: #121a2b;
  --text: #e8eefc;
  --muted: #8b9bb8;
  --accent: #3d8bfd;
  --accent-2: #00e5c0;
}
```

- 显示字：`Space Grotesk` / `Orbitron` / `Syne`
- 正文：`DM Sans` / `IBM Plex Sans`
- 装饰：细网格、对角扫光、`radial-gradient` 青蓝光斑

## 明亮清新

```css
:root {
  --bg: #f3faf6;
  --surface: #ffffff;
  --text: #14352a;
  --muted: #5c7a6e;
  --accent: #1faa74;
  --accent-2: #ffb703;
}
```

- 显示字：`Fredoka` / `Outfit` / `Nunito`
- 正文：`Plus Jakarta Sans`
- 装饰：大圆色块、柔和斜切、少阴影

## 复古文艺

```css
:root {
  --bg: #f1e6d4;
  --surface: #efe0c8;
  --text: #2c1810;
  --muted: #7a5c4a;
  --accent: #b33a2b;
  --accent-2: #c6a15b;
}
```

- 显示字：`Cormorant Garamond` / `Playfair Display` / `ZCOOL XiaoWei`（中文可配思源宋体类）
- 正文：`Source Serif 4` / `Noto Serif SC`
- 装饰：双细线框、轻微纸纹噪点、饰线分隔

## 专业商务

```css
:root {
  --bg: #f4f6fb;
  --surface: #ffffff;
  --text: #12203a;
  --muted: #5b6b86;
  --accent: #0b57d0;
  --accent-2: #c9a227;
}
```

- 显示字：`Archivo` / `Sora` / `Noto Sans SC` Black
- 正文：`Manrope` / `Noto Sans SC`
- 装饰：**页眉色带**、细网格、强调色竖线、议程序号、底部金/蓝细条；不要靠大留白撑场
- 办公活动默认用这一套，除非用户明确要求极简空版

## 舞台演出

```css
:root {
  --bg: #050505;
  --surface: #141414;
  --text: #ffffff;
  --muted: #a0a0a0;
  --accent: #ff2bd6;
  --accent-2: #2bffc8;
}
```

- 显示字：`Bebas Neue` / `Rubik Mono One` / `Oswald`
- 正文：`Work Sans`
- 装饰：霓虹 `text-shadow`、倾斜标题、径向光晕（勿过曝）

## 校园 / 社团

```css
:root {
  --bg: #0f2744;
  --surface: #1a3a5c;
  --text: #fff8e7;
  --muted: #b8c9de;
  --accent: #ff6b4a;
  --accent-2: #ffd166;
}
```

- 显示字：`Anton` / `Black Han Sans` / `Noto Sans SC` Black
- 正文：`Noto Sans SC`
- 装饰：斜切色带、数字超大年份、贴纸感色块（仍避免 emoji）

## 字体配对原则

1. 标题与正文最多 **2 个家族**（中文可再加 1 个 Noto/思源作 CJK fallback）
2. 标题字重对比要强（Black/Bold vs Regular）
3. 英文显示字 + `Noto Sans SC` / `Noto Serif SC` 作中文回退是稳妥默认
4. 避免把 Inter / Roboto / Arial 当唯一英雄字体

## 反模式

- 默认紫→靛渐变白底
- 到处圆角小卡片堆叠（议程用编号列表即可）
- 同一海报超过 3 种强调色
- 灰字压在中灰底上
- 标题+日期之后大面积留白

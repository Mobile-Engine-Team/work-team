"""快速档视觉配方。整数取规格第 2.3 节各区间内的一个值。

Pill 的标签圆角是高的一半。编号圆点高 36px，所以标签变量写 18。
卡片圆角、图框圆角、内边距、间距仍用表内整数，不跟着标签变。
"""

from __future__ import annotations

import re

RECIPES = ("Sharp", "Soft", "Rounded", "Pill")

# pad / gap / block 取区间内整数：Sharp 16/19/38，Soft 22/24/54，
# Rounded 32/41/77，Pill 40/51/96。卡片、标签、图框圆角按表内单值。
METRICS = {
    "Sharp": {"card": 4, "tag": 0, "frame": 0, "pad": 16, "gap": 19, "block": 38},
    "Soft": {"card": 13, "tag": 6, "frame": 10, "pad": 22, "gap": 24, "block": 54},
    "Rounded": {"card": 26, "tag": 13, "frame": 19, "pad": 32, "gap": 41, "block": 77},
    "Pill": {"card": 38, "tag": 18, "frame": 32, "pad": 40, "gap": 51, "block": 96},
}

_DECL = re.compile(
    r'data-recipe="(?:Sharp|Soft|Rounded|Pill)"\s+style="'
    r"--card-r:\d+px;--tag-r:\d+px;--frame-r:\d+px;"
    r"--pad:\d+px;--gap:\d+px;--block:\d+px;"
)


def declaration(recipe: str) -> str:
    if recipe not in METRICS:
        raise ValueError(recipe)
    item = METRICS[recipe]
    return (
        f'data-recipe="{recipe}" style="'
        f'--card-r:{item["card"]}px;--tag-r:{item["tag"]}px;--frame-r:{item["frame"]}px;'
        f'--pad:{item["pad"]}px;--gap:{item["gap"]}px;--block:{item["block"]}px;'
    )


def stamp_html(html: str, recipe: str) -> str:
    """把槽根上的配方变量改成这一个配方。没有 data-recipe 时原样返回。"""
    if recipe not in METRICS:
        raise ValueError(recipe)
    return _DECL.sub(declaration(recipe), html, count=1)

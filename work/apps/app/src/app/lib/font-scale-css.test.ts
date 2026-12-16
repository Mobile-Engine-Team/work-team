import { describe, expect, test } from "bun:test";

import {
  FONT_SCALE_CSS_VAR,
  collectFontScaleVariables,
  createFontScalePostcssPlugin,
  scaleFontDeclaration,
  type FontScaleDeclaration,
} from "./font-scale-css";

/** 用声明数组模拟 PostCSS 根节点，跑一遍插件的 OnceExit。 */
function applyPlugin(declarations: FontScaleDeclaration[]): FontScaleDeclaration[] {
  const plugin = createFontScalePostcssPlugin();
  plugin.OnceExit({ walkDecls: (visit) => declarations.forEach(visit) });
  return declarations;
}

const scaled = (value: string) => `calc(${value} * var(${FONT_SCALE_CSS_VAR}, 1))`;

describe("字号 CSS 缩放插件", () => {
  test("插件名固定，便于在构建配置中核对", () => {
    expect(createFontScalePostcssPlugin().postcssPlugin).toBe("mobilework-font-scale");
  });

  test("px / rem 字号与行高包成 calc，布局属性不动", () => {
    const declarations: FontScaleDeclaration[] = [
      { prop: "font-size", value: "14px" },
      { prop: "line-height", value: "22px" },
      { prop: "font-size", value: ".875rem" },
      { prop: "padding", value: "14px" },
      { prop: "width", value: "180px" },
    ];

    applyPlugin(declarations);

    expect(declarations).toEqual([
      { prop: "font-size", value: scaled("14px") },
      { prop: "line-height", value: scaled("22px") },
      { prop: "font-size", value: scaled(".875rem") },
      { prop: "padding", value: "14px" },
      { prop: "width", value: "180px" },
    ]);
  });

  test("Tailwind 命名档位的主题变量一并缩放（--text-sm）", () => {
    const declarations: FontScaleDeclaration[] = [
      { prop: "--text-sm", value: ".875rem" },
      { prop: "--text-sm--line-height", value: "calc(1.25/.875)" },
      { prop: "--text-shadow-sm", value: "0 1px 2px #0000001a" },
      { prop: "font-size", value: "var(--text-sm)" },
      { prop: "line-height", value: "var(--tw-leading, var(--text-sm--line-height))" },
    ];

    applyPlugin(declarations);

    expect(declarations[0].value).toBe(scaled(".875rem"));
    // 行高比例值没有单位，随字号自然缩放，不应再包一层。
    expect(declarations[1].value).toBe("calc(1.25/.875)");
    expect(declarations[2].value).toBe("0 1px 2px #0000001a");
    expect(declarations[3].value).toBe("var(--text-sm)");
  });

  test("被字号引用的自定义属性按名识别，不受命名习惯限制", () => {
    const declarations: FontScaleDeclaration[] = [
      { prop: "--mw-sidebar-action-font-size", value: "14px" },
      { prop: "--atomic-editor-body-size", value: ".875rem" },
      { prop: "--mw-sidebar-width", value: "184px" },
      { prop: "font-size", value: "var(--mw-sidebar-action-font-size)" },
      { prop: "font-size", value: "var(--atomic-editor-body-size)" },
    ];

    applyPlugin(declarations);

    expect(declarations[0].value).toBe(scaled("14px"));
    expect(declarations[1].value).toBe(scaled(".875rem"));
    // 只被布局使用的变量不能缩放，否则宽度会跟着字号变。
    expect(declarations[2].value).toBe("184px");
  });

  test("相对单位、复合值与无关声明保持原样", () => {
    const declarations: FontScaleDeclaration[] = [
      { prop: "font-size", value: "1em" },
      { prop: "font-size", value: "80%" },
      { prop: "font-size", value: "inherit" },
      { prop: "font-size", value: "clamp(12px, 1vw, 18px)" },
      { prop: "line-height", value: "1.5" },
      { prop: "line-height", value: "normal" },
      { prop: "font-size", value: "var(--unknown-size)" },
    ];
    const before = declarations.map((decl) => decl.value);

    applyPlugin(declarations);

    expect(declarations.map((decl) => decl.value)).toEqual(before);
  });

  test("重复处理不会层层叠加", () => {
    const declarations: FontScaleDeclaration[] = [{ prop: "font-size", value: "14px" }];
    applyPlugin(declarations);
    const once = declarations[0].value;
    applyPlugin(declarations);
    expect(declarations[0].value).toBe(once);
  });

  test("变量收集只看字号/行高引用", () => {
    const names = collectFontScaleVariables([
      { prop: "font-size", value: "var(--text-sm)" },
      { prop: "line-height", value: "var(--tw-leading, var(--text-sm--line-height))" },
      { prop: "padding", value: "var(--mw-module-pad-x)" },
    ]);

    expect(Array.from(names).sort()).toEqual(
      ["--text-sm", "--text-sm--line-height", "--tw-leading"].sort(),
    );
  });

  test("不用于字号的属性不返回缩放结果（保留给直接调用方）", () => {
    expect(scaleFontDeclaration({ prop: "padding", value: "14px" }, new Set())).toBeNull();
    expect(scaleFontDeclaration({ prop: "font-size", value: "14px" }, new Set())).toBe(
      scaled("14px"),
    );
    expect(
      scaleFontDeclaration({ prop: "--text-lg", value: "1.125rem" }, new Set(["--text-lg"])),
    ).toBe(scaled("1.125rem"));
  });
});

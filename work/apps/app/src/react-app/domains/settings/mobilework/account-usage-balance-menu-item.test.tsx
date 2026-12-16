// 头像下拉「用量余额」：主行积分/刷新/箭头、副行进度条与百分比，按剩余比例三档上色。
// 数值口径见 usage-points.ts；这里只锁渲染结果（文案、宽度、颜色、加载态）。

import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { DropdownMenu } from "@/components/ui/dropdown-menu";
import { AccountUsageBalanceMenuItem } from "./account-usage-balance-menu-item";

const render = (balance: number | null, total: number | null = 3000, loading = false) =>
  renderToStaticMarkup(
    <DropdownMenu open>
      <AccountUsageBalanceMenuItem
        balance={balance}
        total={total}
        loading={loading}
        onRefresh={() => {}}
      />
    </DropdownMenu>,
  );

test("主行显示千分位两位小数的积分，副行显示百分比与对应颜色（82% 绿）", () => {
  const html = render(2460);
  // 文案走 i18n；全量套件里 i18n 可能被其他用例 mock 成返回 key，因此这里只锁数值与结构。
  expect(html).toContain("2,460.00");
  expect(html).toContain("82%");
  expect(html).toContain("bg-[var(--mw-success-normal)]");
  expect(html).toContain("width:82%");
  expect(html).toContain("bg-[var(--mw-gray-7)]");
});

test("30% 用黄色、10% 用红色", () => {
  expect(render(900)).toContain("bg-[var(--mw-notice)]");
  expect(render(900)).toContain("30%");
  expect(render(300)).toContain("bg-[var(--mw-error)]");
  expect(render(300)).toContain("10%");
});

test("分母取云端下发的当月总积分：400/1000 = 40%（绿）", () => {
  const html = render(400, 1000);
  expect(html).toContain("40%");
  expect(html).toContain("width:40%");
  expect(html).toContain("bg-[var(--mw-success-normal)]");
});

test("总额缺失时百分比显示「—」，剩余数值照常显示", () => {
  const html = render(900, null);
  expect(html).toContain("900.00");
  expect(html).toContain("—");
  expect(html).toContain("width:0%");
});

test("未取到时数值与百分比都显示「—」，进度条为空且刷新图标旋转", () => {
  const html = render(null, null, true);
  expect(html.match(/—/g)?.length).toBe(2);
  expect(html).not.toContain("积分");
  expect(html).toContain("width:0%");
  expect(html).toContain("animate-spin");
  expect(html).toContain("disabled");
});

// 消息尾部消耗统计行的组成与顺序：需求给的是逐字文案与顺序
// （共消耗 · 积分值 · t/s · 耗时 · 状态），各项逐项判空、全空时整块不渲染。
// 最终行展示接口 3 查到的积分（报错显示「—」，不带「积分」单位）；实时行按产品
// 20261102 口径只保留速率，不再展示 token 消耗。

import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { t } from "@/i18n";
import { MessageUsageStats } from "./message-usage-stats";

test("最终行：共消耗 + 积分值 + t/s + 耗时 + 状态，顺序与需求一致", () => {
  const html = renderToStaticMarkup(
    <MessageUsageStats
      points={44}
      rate="23.12t/s"
      durationLabel="1m25s"
      status="success"
    />,
  );
  const order = [
    t("session.usage_consumed_final"),
    "44.00",
    "23.12t/s",
    "1m25s",
    t("session.usage_status_success"),
  ];
  const positions = order.map((text) => html.indexOf(text));
  expect(positions.every((p) => p >= 0)).toBe(true);
  // 顺序必须是需求给的顺序（逐项比较，出现逆序即失败）。
  expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  // 产品 20261102：只展示数值，不再带「积分」单位。
  expect(html).not.toContain(t("mw_settings.account.usage_points_unit"));
  expect(html).not.toContain("万token");
  // 悬浮提示是 portal + 打开态才渲染的，静态标记里看不到它——提示文案由下面那条
  // 「需求逐字锁定」用例守住，这里只断言可见项。
});

test("积分项使用高保的双币叠加图标（不是旧的双圆币）", () => {
  const html = renderToStaticMarkup(<MessageUsageStats points={44} />);
  // 高保 678:53481 的第二段路径（上币外环）起始特征；旧图标没有这段。
  expect(html).toContain("M7.999918453125,2.1337890625");
});

test("实时行：只保留速率，不再展示 token 消耗", () => {
  const html = renderToStaticMarkup(<MessageUsageStats rate="23.12t/s" />);
  expect(html).toContain("23.12t/s");
  expect(html).not.toContain(t("session.usage_consumed_final"));
  expect(html).not.toContain("万token");
  // 没给耗时与状态，这两项不该渲染（状态文案是唯一可判据）。
  expect(html).not.toContain(t("session.usage_status_success"));
  expect(html).not.toContain(t("session.usage_status_failed"));
});

test("没有任何可见项时整块不渲染（本轮第一步还没结束）", () => {
  const html = renderToStaticMarkup(<MessageUsageStats rate={null} />);
  expect(html).toBe("");
});

test("没有积分数据时只隐藏消耗项：耗时与终态照常显示", () => {
  // 引擎常在 step 结束前就报错/被拦截，本轮一个 token 都没有——终态正是那时最该看到的，
  // 不能因为没消耗就整块连坐消失。
  const html = renderToStaticMarkup(
    <MessageUsageStats durationLabel="1m25s" status="fail" />,
  );
  expect(html).not.toContain(t("session.usage_consumed_final"));
  expect(html).toContain("1m25s");
  expect(html).toContain(t("session.usage_status_failed"));
  // 分割线数 = 可见项数（缺项不留空分割线）。
  expect(html.match(/h-\[13px\]/g)?.length).toBe(2);
});

test("最终行接口报错时仍保留消耗项：共消耗 —，不隐藏也不猜数值", () => {
  const html = renderToStaticMarkup(
    <MessageUsageStats points={null} durationLabel="1m25s" status="fail" />,
  );
  expect(html).toContain(t("session.usage_consumed_final"));
  expect(html).toContain("—");
  expect(html).not.toContain("NaN");
  expect(html).not.toContain("undefined");
  expect(html).toContain("1m25s");
  expect(html.match(/h-\[13px\]/g)?.length).toBe(3);
});

test("失败轮按产品口径展示 0 分（云端已返还），不显示「—」", () => {
  const html = renderToStaticMarkup(<MessageUsageStats points={0} status="fail" />);
  expect(html).toContain(t("session.usage_consumed_final"));
  expect(html).toContain("0.00");
  expect(html).not.toContain("—");
});

test("五档终态各有独立文案与独立图形，互不复用", () => {
  const labelOf = (status: Parameters<typeof MessageUsageStats>[0]["status"]) =>
    renderToStaticMarkup(<MessageUsageStats points={12} status={status} />);
  // 统计块里最后一个 svg 就是状态图形（前面还有消耗图标）。
  const statusGlyph = (status: Parameters<typeof MessageUsageStats>[0]["status"]) => {
    const html = labelOf(status);
    return html.slice(html.lastIndexOf("<svg"), html.lastIndexOf("</svg>") + 6);
  };

  expect(labelOf("fail")).toContain(t("session.usage_status_failed"));
  expect(labelOf("timeout")).toContain(t("session.usage_status_timeout"));
  expect(labelOf("stop")).toContain(t("session.usage_status_stopped"));
  expect(labelOf("intercept")).toContain(t("session.usage_status_blocked"));

  const glyphs = {
    success: statusGlyph("success"),
    fail: statusGlyph("fail"),
    timeout: statusGlyph("timeout"),
    stop: statusGlyph("stop"),
    intercept: statusGlyph("intercept"),
  };
  for (const glyph of Object.values(glyphs)) expect(glyph).toContain("<svg");
  // 五档图形两两不同：停止（圆环减号）与拦截（盾牌加叉）曾有自己的一版高保图标，
  // 这里锁住「不能退回复用失败图形」。
  expect(new Set(Object.values(glyphs)).size).toBe(5);
});

test("结算中：消耗项显示「计算中...」，不显示「—」也不显示旧数值", () => {
  const html = renderToStaticMarkup(
    <MessageUsageStats points={null} pointsPending durationLabel="1m25s" status="success" />,
  );
  expect(html).toContain(t("session.usage_consumed_final"));
  expect(html).toContain(t("session.usage_points_calculating"));
  expect(html).not.toContain("—");
  // 其他项照常显示，不因积分还在算而整块只剩一句「计算中」。
  expect(html).toContain("1m25s");
  expect(html).toContain(t("session.usage_status_success"));
});

test("结算完成：恢复数值，不再显示计算中文案", () => {
  const html = renderToStaticMarkup(<MessageUsageStats points={9.56} pointsPending={false} />);
  expect(html).toContain("9.56");
  expect(html).not.toContain(t("session.usage_points_calculating"));
});

test("悬浮提示文案与需求逐字一致（改文案会红——这正是本用例的目的）", () => {
  // 需求原文：总计消耗积分 / 每秒生成 Token 数 / 执行耗时 / 执行状态。
  // 这几句是产品点名的，不是可自由润色的 UI 文案，故在此锁死。
  expect(t("session.usage_points_tip")).toBe("总计消耗积分");
  expect(t("session.usage_rate_tip")).toBe("每秒生成 Token 数");
  expect(t("session.usage_duration_tip")).toBe("执行耗时");
  expect(t("session.usage_status_tip")).toBe("执行状态");
});

test("hideConsumptionItem：外部模型轮隐藏积分项，耗时与终态照旧", () => {
  const html = renderToStaticMarkup(
    <MessageUsageStats points={44} hideConsumptionItem durationLabel="1m25s" status="fail" />,
  );
  expect(html).not.toContain(t("session.usage_consumed_final"));
  expect(html).not.toContain("万token");
  expect(html).toContain("1m25s");
  expect(html).toContain(t("session.usage_status_failed"));
});

test("hideConsumptionItem 且无其他项时整块不渲染", () => {
  const html = renderToStaticMarkup(<MessageUsageStats points={44} hideConsumptionItem />);
  expect(html).toBe("");
});

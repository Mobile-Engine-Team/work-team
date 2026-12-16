import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { MobileWorkAuthProvider } from "../src/react-app/domains/auth/auth-provider";
import { t } from "../src/i18n";
import { AutomationResultCard } from "../src/components/chat/automation-result-card";
import type { AutomationReceipt } from "../src/react-app/domains/automation/automation-result";

const BASE_JOB = {
  id: "automation-2026-10-19-10-00-00",
  name: "明早9点天气预报",
  prompt: "先生成一份当天的天气预报摘要。",
  schedule: "每天上午 9 点",
  enabled: true,
};

function render(receipt: AutomationReceipt) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <MobileWorkAuthProvider prepareModels={async () => {}}>
        <AutomationResultCard receipt={receipt} />
      </MobileWorkAuthProvider>
    </MemoryRouter>,
  );
}

describe("AutomationResultCard", () => {
  test("单任务显示名称、下次执行时刻、指令及两个操作按钮", () => {
    const html = render({
      jobs: [{ ...BASE_JOB, nextRun: new Date(2026, 9, 20, 9, 0, 0).getTime() }],
    });
    expect(html).not.toContain("<table");
    expect(html).toContain(BASE_JOB.name);
    expect(html).toContain("2026/10/20 09:00:00");
    expect(html).toContain(t("automation.chat.open"));
    expect(html).toContain(t("automation.chat.run_now"));
    expect(html).toContain(BASE_JOB.prompt);
  });

  test("单任务缺省下次执行时间时显示占位符", () => {
    expect(render({ jobs: [{ ...BASE_JOB }] })).toContain("—");
  });

  test.each([2, 3, 5])("%i 条任务保留汇总表格，并逐条展示带操作按钮的卡片", count => {
    const jobs = Array.from({ length: count }, (_, index) => ({
      ...BASE_JOB,
      id: `job-${index}`,
      name: `任务 ${index + 1}`,
      prompt: `任务 ${index + 1} 的独立指令`,
      nextRun: new Date(2026, 9, 20, 9 + index, 0, 0).getTime(),
    }));
    const html = render({ jobs, explanation: "不同执行时刻拆成多条任务" });
    expect(html).toContain("<table");
    expect(html.match(/<table\b/g)?.length).toBe(1);
    expect(html.match(/<tr\b/g)?.length).toBe(count + 1);
    expect(html).toContain(t("automation.receipt.col_task"));
    expect(html).toContain(t("automation.receipt.col_schedule"));
    expect(html).toContain(t("automation.receipt.col_next"));
    expect(html.indexOf("<table")).toBeLessThan(html.indexOf("<section"));
    expect(html.match(/<section\b/g)?.length).toBe(count);
    expect(html.match(/<button\b/g)?.length).toBe(count * 2);
    expect(html.split(t("automation.chat.open")).length - 1).toBe(count);
    expect(html.split(t("automation.chat.run_now")).length - 1).toBe(count);
    for (const [index, job] of jobs.entries()) {
      expect(html).toContain(job.name);
      expect(html).toContain(job.prompt);
      expect(html).toContain(`2026/10/20 ${String(9 + index).padStart(2, "0")}:00:00`);
    }
    expect(html.split("不同执行时刻拆成多条任务").length - 1).toBe(1);
  });

  test("多任务中缺省下次执行时间不影响其他卡片和操作按钮", () => {
    const html = render({ jobs: [
      { ...BASE_JOB, id: "job-1", nextRun: new Date(2026, 9, 20, 9, 0, 0).getTime() },
      { ...BASE_JOB, id: "job-2" },
    ] });
    expect(html).toContain("2026/10/20 09:00:00");
    expect(html).toContain("—");
    expect(html.match(/<section\b/g)?.length).toBe(2);
    expect(html.match(/<button\b/g)?.length).toBe(4);
  });
});

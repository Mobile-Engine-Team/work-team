import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { messageGroupRunStatus, ProcessSection } from "./message-segment";
import { t } from "@/i18n";

test("failed output recovery never labels the execution process completed", () => {
  const html = renderToStaticMarkup(<ProcessSection status="failed" durationLabel="10s"
    hasSteps={true} open={true} onOpenChange={() => {}}>saved progress</ProcessSection>);
  expect(html).toContain(t("session_status.error"));
  expect(html).not.toContain(t("session_status.done"));
  expect(html).toContain("saved progress");
});

test("only an error owned by the message group marks that completed turn failed", () => {
  expect(messageGroupRunStatus(false, false)).toBe("finished");
  expect(messageGroupRunStatus(false, true)).toBe("failed");
  expect(messageGroupRunStatus(true, true)).toBe("running");
});


test("压缩续接不再显示任务状态头部，完成后工具过程仍可见", () => {
  const statuses: Array<"running" | "finished" | "failed"> = ["running", "finished", "failed"];
  for (const status of statuses) {
    const html = renderToStaticMarkup(<ProcessSection continuation status={status} durationLabel="37s"
      hasSteps open={false} onOpenChange={() => {}}>续接工具结果</ProcessSection>);
    expect(html).toContain("续接工具结果");
    expect(html).not.toContain("37s");
    expect(html).not.toContain(t("session_status.done"));
    expect(html).not.toContain(t("session_status.running"));
    expect(html).not.toContain('height:0');
  }
});

test("人工介入显示执行停止，不显示报错或已完成", () => {
  expect(messageGroupRunStatus(false, true, true)).toBe("stopped");
  expect(messageGroupRunStatus(true, true, true)).toBe("running");
  const html = renderToStaticMarkup(<ProcessSection status="stopped" durationLabel="9s"
    hasSteps open onOpenChange={() => {}}>保留的执行内容</ProcessSection>);
  expect(html).toContain(t("session.usage_status_stopped"));
  expect(html).not.toContain(t("session_status.error"));
  expect(html).not.toContain(t("session_status.done"));
  expect(html).toContain("保留的执行内容");
});

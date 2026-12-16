import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { t } from "@/i18n";
import { CompactionProgress, CompactionDivider } from "./compaction-feedback";

test("自动压缩进行中只有轻量状态，不带头像、完成卡片或消耗", () => {
  const html = renderToStaticMarkup(<CompactionProgress reason="auto" icon={<span data-testid="loading" />} />);
  expect(html).toContain('role="status"');
  expect(html).toContain('data-testid="loading"');
  expect(html).toContain(t("session.context_compacting_auto"));
  expect(html).toContain(t("session.context_compacting_manual"));
  expect(html).toContain("mw-compaction-shimmer");
  for (const hidden of ["compaction-completed", "avatar", t("context_usage.completed"), t("session.usage_consumed_final")]) {
    expect(html).not.toContain(hidden);
  }
});

test("自动压缩完成仅显示分隔线，不显示独立任务与内部摘要", () => {
  const html = renderToStaticMarkup(<CompactionDivider messageId="summary-id" />);
  expect(html).toContain('role="separator"');
  expect(html).toContain('data-message-id="summary-id"');
  expect(html).toContain(t("context_usage.compacted"));
  expect(html).toContain("completed.svg");
  expect(html).not.toContain("mw-compaction-shimmer");
  for (const hidden of ["compaction-completed", "button", t("context_usage.completed"), t("session.usage_consumed_final")]) {
    expect(html).not.toContain(hidden);
  }
});

test("手动压缩只显示扫光分隔线，不显示自动压缩提示", () => {
  const html = renderToStaticMarkup(<CompactionProgress reason="manual" icon={<span data-testid="loading" />} />);
  expect(html).toContain(t("session.context_compacting_manual"));
  expect(html).toContain("mw-compaction-shimmer");
  expect(html).toContain("inline.svg");
  for (const hidden of ["compaction-auto-progress", 'data-testid="loading"', t("context_usage.compacted"), "avatar", "button"]) {
    expect(html).not.toContain(hidden);
  }
});

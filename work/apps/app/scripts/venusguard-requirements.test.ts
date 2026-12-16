import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { BehaviorDto, MessageDto, MessageListStats, RuleHit, SessionDto, VenusGuardOk } from "../src/react-app/domains/settings/mobilework/venusguard/api-types";
import {
  DEFAULT_AUDIT_FILTERS,
  allowedMessageCount,
  fetchAllCursorRows,
  joinRuleNames,
  paginateRows,
  sortBehaviorsNewestFirst,
  sortMessagesNewestFirst,
  sortSessionsNewestFirst,
  toVenusguardAuditQuery,
} from "../src/react-app/domains/settings/mobilework/venusguard/audit-requirements";
import { buildVenusguardQuery, VenusGuardError } from "../src/react-app/domains/settings/mobilework/venusguard/client";
import {
  actionTextClass,
  auditLoadErrorMessage,
  behaviorCategoryLabel,
  directionLabel,
  riskBadgeClass,
  riskTextClass,
} from "../src/react-app/domains/settings/mobilework/venusguard/display";
import { t } from "../src/i18n";
import {
  ActionState,
  DirectionBadge,
  KindBadge,
  PagerBar,
  RiskBadge,
  StatCard,
} from "../src/react-app/domains/settings/mobilework/venusguard/audit-kit";
import { SecurityPage } from "../src/react-app/domains/settings/mobilework/pages/security";

describe("VenusGuard requirement alignment", () => {
  test("uses the security-and-audit page title from the specification", () => {
    const html = renderToStaticMarkup(createElement(SecurityPage));

    expect(html).toContain("安全与审计");
    expect(html).toContain("Guard安全拦截");
    expect(html).toContain("行为审计");
    expect(html).toContain("会话审计");
    expect(html).not.toContain(">安全防护<");
    expect(html).not.toContain("MAF防火墙");
  });

  test("defaults both audit lists to blocked records", () => {
    expect(DEFAULT_AUDIT_FILTERS).toEqual({
      action: "blocked",
      riskLevel: "all",
      from: "",
      to: "",
    });
  });

  test("maps audit controls to VenusGuard native filters and local-day boundaries", () => {
    expect(
      toVenusguardAuditQuery({
        action: "blocked",
        riskLevel: "high",
        from: "2026-08-01",
        to: "2026-08-22",
      }),
    ).toEqual({
      action: "blocked",
      risk: "high",
      from: new Date(2026, 7, 1, 0, 0, 0, 0).toISOString(),
      to: new Date(2026, 7, 22, 23, 59, 59, 999).toISOString(),
    });

    expect(
      toVenusguardAuditQuery({ action: "all", riskLevel: "all", from: "", to: "" }),
    ).toEqual({});
  });

  test("serializes every native list filter without inventing all-valued parameters", () => {
    expect(
      buildVenusguardQuery({
        limit: 100,
        cursor: "opaque cursor",
        kind: "injection",
        action: "allowed",
        risk: "critical",
        from: "2026-08-01T00:00:00.000Z",
        to: "2026-08-22T23:59:59.999Z",
        tool: "read",
        sessionId: "session-1",
        flaggedOnly: false,
      }),
    ).toBe(
      "?limit=100&cursor=opaque+cursor&kind=injection&action=allowed&risk=critical&from=2026-08-01T00%3A00%3A00.000Z&to=2026-08-22T23%3A59%3A59.999Z&tool=read&sessionId=session-1&flaggedOnly=false",
    );
  });

  test("loads every opaque-cursor page from the server-filtered dataset", async () => {
    const cursors: Array<string | undefined> = [];
    const pages = new Map<string | undefined, VenusGuardOk<number[], { total: number }>>([
      [undefined, { ok: true, data: [1, 2], stats: { total: 3 }, page: { nextCursor: "next", hasMore: true } }],
      ["next", { ok: true, data: [3], stats: { total: 3 }, page: { nextCursor: null, hasMore: false } }],
    ]);

    const result = await fetchAllCursorRows(async (cursor) => {
      cursors.push(cursor);
      const page = pages.get(cursor);
      if (!page) throw new Error("unexpected cursor");
      return page;
    });

    expect(cursors).toEqual([undefined, "next"]);
    expect(result).toEqual({ rows: [1, 2, 3], stats: { total: 3 } });

    // 分页游标内部断言（英文）不能当用户话术：审核面板只该看到本地化兜底文案。
    await expect(fetchAllCursorRows<number, { total: number }>(async () => ({
      ok: true,
      data: [1],
      stats: { total: 1 },
      page: { nextCursor: "loop", hasMore: true },
    }))).rejects.toThrow("repeated pagination cursor");
    expect(auditLoadErrorMessage(new Error("VenusGuard returned a repeated pagination cursor")))
      .toBe(t("mw_settings.vg.error.load_failed"));
  });

  test("paginates the filtered dataset in groups of fifteen", () => {
    expect(paginateRows(Array.from({ length: 16 }, (_, index) => index + 1), 1, 15)).toEqual([16]);
  });

  test("keeps the localised VenusGuard reason, falls back for anything else", () => {
    // 客户端已本地化的错误：原样展示（用户拿得到可行动的原因）。
    expect(auditLoadErrorMessage(new VenusGuardError("SERVER_DOWN", t("mw_settings.vg.error.disconnected"))))
      .toBe(t("mw_settings.vg.error.disconnected"));
    // 非 Error 的抛出值同样收敛到兜底，不做 String() 直出。
    expect(auditLoadErrorMessage("boom")).toBe(t("mw_settings.vg.error.load_failed"));
  });

  test("orders behavior events newest first for the audit table", () => {
    const rows = [
      behavior("older", "2026-08-23T14:00:00.000Z", "allowed", "none", "tool_call"),
      behavior("newer", "2026-08-23T14:01:00.000Z", "allowed", "none", "tool_call"),
    ];

    expect(sortBehaviorsNewestFirst(rows).map((row) => row.eventId)).toEqual(["newer", "older"]);
  });

  test("orders task sessions newest first for the left audit list", () => {
    const rows = [
      session("older", "2026-08-23T14:00:00.000Z"),
      session("newer", "2026-08-23T14:01:00.000Z"),
    ];

    expect(sortSessionsNewestFirst(rows).map((row) => row.sessionId)).toEqual(["newer", "older"]);
  });

  test("orders session messages newest first for the audit table", () => {
    const rows = [
      message("older", "2026-08-23T14:00:00.000Z", "allowed", "none"),
      message("newer", "2026-08-23T14:01:00.000Z", "allowed", "none"),
    ];

    expect(sortMessagesNewestFirst(rows).map((row) => row.messageId)).toEqual(["newer", "older"]);
  });

  test("keeps risk badges on one horizontal line", () => {
    const html = renderToStaticMarkup(createElement(RiskBadge, { level: "high" }));

    expect(html).toContain("whitespace-nowrap");
    expect(html).toContain("shrink-0");
  });

  test("renders the next page number as an interactive button", () => {
    const html = renderToStaticMarkup(
      createElement(PagerBar, {
        pageIndex: 0,
        hasMore: true,
        onPrev: () => undefined,
        onNext: () => undefined,
      }),
    );

    expect(html).toContain(">2</button>");
  });

  test("derives allowed messages from the binary disposition totals", () => {
    const stats: MessageListStats = {
      totalMessages: 8,
      blockedMessages: 2,
      flaggedMessages: 5,
      riskLevel: "critical",
    };

    expect(allowedMessageCount(stats)).toBe(6);
  });

  test("uses the requirement labels for direction and rule content", () => {
    const hits: RuleHit[] = [
      {
        ruleId: "r1",
        ruleType: "injection",
        ruleName: "提示词注入",
        severity: "high",
        action: "blocked",
        category: "prompt-injection",
        matchedText: "ignore previous instructions",
      },
      {
        ruleId: "r2",
        ruleType: "sensitive",
        ruleName: "敏感信息",
        severity: "medium",
        action: "blocked",
        category: "secret",
        matchedText: "token",
      },
    ];

    expect(directionLabel("input")).toBe("输入");
    expect(directionLabel("output")).toBe("输出");
    expect(joinRuleNames(hits)).toBe("提示词注入、敏感信息");
    expect(joinRuleNames([])).toBe("-");
  });

  test("shows requirement categories instead of raw tool identifiers", () => {
    expect(behaviorCategoryLabel(behavior("read", "2026-08-22T08:00:00.000Z", "allowed", "none", "tool_call"))).toBe("文件读取");
    expect(behaviorCategoryLabel({
      ...behavior("command", "2026-08-22T08:00:00.000Z", "blocked", "high", "tool_call"),
      tool: "bash",
    })).toBe("命令执行");
  });

  test("uses the requirement risk and action color hierarchy", () => {
    expect(riskTextClass("none")).toContain("var(--mw-audit-risk-normal)");
    expect(riskTextClass("low")).toContain("var(--mw-audit-risk-low)");
    expect(riskTextClass("medium")).toContain("var(--mw-audit-risk-medium)");
    expect(riskTextClass("high")).toContain("var(--mw-audit-risk-high)");
    expect(riskTextClass("critical")).toContain("var(--mw-audit-risk-critical)");
    expect(actionTextClass("allowed")).toContain("var(--mw-audit-action-allowed)");
    expect(actionTextClass("blocked")).toContain("var(--mw-audit-action-blocked)");
    expect(riskBadgeClass("high")).toContain("var(--mw-audit-risk-high-bg)");
    expect(riskBadgeClass("critical")).toContain("var(--mw-audit-risk-critical-bg)");
  });

  test("keeps the security switch color in the design token center", () => {
    const css = readFileSync(new URL("../src/app/index.css", import.meta.url), "utf8");
    const kit = readFileSync(new URL("../src/react-app/domains/settings/mobilework/kit.tsx", import.meta.url), "utf8");

    // 安全开关现在直接取语义色 --mw-success-normal（原先经 --mw-security-switch-on
    // 中转，那个别名已无消费方，按死配置删除）。断言仍是「token 中心取值 + 无字面色」。
    expect(css).toContain("--mw-success-normal:");
    expect(kit).toContain("bg-[var(--mw-success-normal)]");
    expect(kit).not.toContain("bg-[#20c779]");
    expect(kit).not.toContain("bg-[#22ce76]");
  });

  test("renders high-fidelity audit stat card geometry and tokenized background", () => {
    const html = renderToStaticMarkup(createElement(StatCard, {
      label: "风险等级",
      value: "严重",
      variant: "critical",
    }));

    expect(html).toContain("h-[120px]");
    expect(html).toContain("var(--mw-audit-stat-critical-bg)");
    expect(html).toContain('data-audit-stat-icon="risk"');
    expect(html).toContain("items-start");
  });

  test("renders detection type and direction as the colored MasterGo tags", () => {
    const behavior = renderToStaticMarkup(createElement(KindBadge, { kind: "tool_call" }));
    const injection = renderToStaticMarkup(createElement(KindBadge, { kind: "injection" }));
    const input = renderToStaticMarkup(createElement(DirectionBadge, { direction: "input" }));
    const output = renderToStaticMarkup(createElement(DirectionBadge, { direction: "output" }));

    expect(behavior).toContain("var(--mw-audit-kind-behavior-bg)");
    expect(injection).toContain("var(--mw-audit-kind-injection-bg)");
    expect(input).toContain("var(--mw-audit-direction-input-bg)");
    expect(output).toContain("var(--mw-audit-direction-output-bg)");
  });

  test("renders disposition as a status dot with neutral text", () => {
    const allowed = renderToStaticMarkup(createElement(ActionState, { action: "allowed" }));
    const blocked = renderToStaticMarkup(createElement(ActionState, { action: "blocked" }));

    expect(allowed).toContain("var(--mw-audit-action-allowed)");
    expect(blocked).toContain("var(--mw-audit-action-blocked)");
    expect(allowed).toContain("size-[6px]");
    expect(allowed).toContain("text-[var(--mw-gray-2)]");
  });

  test("keeps only the single task-list refresh control in session audit", () => {
    const source = readFileSync(
      new URL("../src/react-app/domains/settings/mobilework/venusguard/session-audit-dialog.tsx", import.meta.url),
      "utf8",
    );

    expect(source.match(/<RefreshButton/g)?.length).toBe(1);
  });

  test("restores the requirement-default filters after each audit dialog closes", () => {
    const dialogSources = [
      "behavior-audit-dialog.tsx",
      "session-audit-dialog.tsx",
    ].map((fileName) => readFileSync(
      new URL(`../src/react-app/domains/settings/mobilework/venusguard/${fileName}`, import.meta.url),
      "utf8",
    ));

    for (const source of dialogSources) {
      expect(source).toContain("if (open) return;");
      expect(source).toContain("setFilters({ ...DEFAULT_AUDIT_FILTERS });");
    }
  });
});

function behavior(
  eventId: string,
  occurredAt: string,
  action: BehaviorDto["action"],
  riskLevel: BehaviorDto["riskLevel"],
  kind: BehaviorDto["kind"],
): BehaviorDto {
  return {
    eventId,
    kind,
    occurredAt,
    sessionId: "session-1",
    tool: kind === "tool_call" ? eventId : null,
    toolArgs: null,
    argsTruncated: false,
    action,
    status: action,
    riskLevel,
    ruleHits: [],
    durationMs: null,
  };
}

function message(
  messageId: string,
  createdAt: string,
  action: MessageDto["action"],
  riskLevel: MessageDto["riskLevel"],
): MessageDto {
  return {
    messageId,
    sessionId: "session-1",
    createdAt,
    direction: "input",
    content: messageId,
    contentTruncated: false,
    action,
    disposition: action,
    riskLevel,
    ruleHits: [],
  };
}

function session(sessionId: string, lastActiveAt: string): SessionDto {
  return {
    sessionId,
    title: sessionId,
    lastActiveAt,
    riskLevel: "none",
    status: "idle",
    messageCount: 0,
    blockedCount: 0,
    flaggedCount: 0,
  };
}

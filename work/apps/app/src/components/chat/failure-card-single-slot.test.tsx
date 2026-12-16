/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClientProvider } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { MessageList } from "./message-list";
import { MessageListProvider } from "./message-list-provider";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { installLocalStorageMock } from "../../test/helpers/mock-window";
import { t } from "@/i18n";
import { createSessionErrorUIMessage } from "@/react-app/domains/session/sync/usechat-adapter";
import { resolveMobileWorkError } from "@/react-app/domains/shared/errors/mobilework-error";

/**
 * 会话页是**单卡槽**：只有最新一次失败出卡，历史轮次只留一行文字。
 * 两轮失败曾经各出一张一模一样的「会话失败」卡（历史卡留在原位的旧规则）。
 */

const events = new EventTarget();
installLocalStorageMock({
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
});

const firstFailure = resolveMobileWorkError("networkDns");
const secondFailure = resolveMobileWorkError("modelStreamIdleTimeout");

function turn(turnKey: string, created: number, failure: ReturnType<typeof resolveMobileWorkError> | null): UIMessage[] {
  return [
    { id: `u-${turnKey}`, role: "user", parts: [{ type: "text", text: `第 ${turnKey} 轮` }] },
    {
      id: `a-${turnKey}`,
      role: "assistant",
      parts: [{ type: "text", text: `第 ${turnKey} 轮回答`, state: "done" }],
      metadata: { opencode: { providerID: "mw-auto", modelID: "auto", created, completed: created + 1_000, finish: "stop" } },
    },
    ...(failure ? [createSessionErrorUIMessage(`a-${turnKey}`, failure, { created: created + 1_000 })] : []),
  ];
}

function render(messages: UIMessage[], interruptedRecoveryCardVisible = false) {
  return renderToStaticMarkup(
    <QueryClientProvider client={getReactQueryClient()}>
      <MessageListProvider workspaceId="single-slot-ws" sessionId="single-slot-session" showThinking={false} developerMode={false} providerConnectedCount={1} dispatchAction={() => {}} setPrompt={() => {}} onRevertToUserMessage={() => {}} onForkAtMessage={() => {}} skillDisplayNames={{}} interruptedRecoveryCardVisible={interruptedRecoveryCardVisible}>
        <MessageList messages={messages} status="ready" />
      </MessageListProvider>
    </QueryClientProvider>,
  );
}

const count = (html: string, needle: string) => (html.match(new RegExp(needle, "g")) ?? []).length;

test("两轮失败：只有当前轮出卡，历史轮只留一行文字", () => {
  const html = render([...turn("1", 1_000, firstFailure), ...turn("2", 10_000, secondFailure)]);

  expect(count(html, "data-failure-state=")).toBe(1);
  expect(count(html, "data-failure-text=")).toBe(1);
  // 历史轮的文字只有标题与说明（不展示错误码），且出现在卡片之前（原位）。
  expect(html).toContain(`${firstFailure.title}：${firstFailure.description}`);
  expect(html).not.toContain(firstFailure.code);
  expect(html.indexOf("data-failure-text")).toBeLessThan(html.indexOf("data-failure-state"));
  // 当前轮的卡片保留操作区。
  expect(html).toContain("重新发送");
  // 高保卡右上角的关闭按钮：只有占卡位的那张卡有，历史轮文字没有。
  expect(count(html, `aria-label="${t("session.failure.dismiss")}"`)).toBe(1);
});

test("只有一轮失败：一张卡，没有多余文字", () => {
  const html = render([...turn("1", 1_000, null), ...turn("2", 10_000, secondFailure)]);

  expect(count(html, "data-failure-state=")).toBe(1);
  expect(count(html, "data-failure-text=")).toBe(0);
});

test("中断恢复卡已显示时，同轮异常不再重复出卡或文字，历史失败仍保留", () => {
  const messages = [...turn("1", 1_000, firstFailure), ...turn("2", 10_000, secondFailure)];
  const html = render(messages, true);

  expect(count(html, "data-failure-state=")).toBe(0);
  expect(count(html, "data-failure-text=")).toBe(1);
  expect(html).toContain(`${firstFailure.title}：${firstFailure.description}`);
  expect(html).not.toContain(secondFailure.description);
  // 恢复卡退场后，未被处理的新错误仍可正常占据卡位。
  expect(count(render(messages), "data-failure-state=")).toBe(1);
});

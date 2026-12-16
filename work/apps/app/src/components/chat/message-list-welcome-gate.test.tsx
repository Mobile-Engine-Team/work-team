/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClientProvider } from "@tanstack/react-query";

import { getReactQueryClient } from "@/react-app/infra/query-client";
import { WELCOME_HERO_TITLE } from "@/react-app/shell/brand";
import { installLocalStorageMock } from "../../test/helpers/mock-window";
import { MessageList } from "./message-list";
import { MessageListProvider } from "./message-list-provider";

/**
 * 新建任务欢迎页的显示权只属于会话页的统一内容阶段选择器：
 * MessageList 只按显式 showEmptyWelcome 渲染，不再根据「过滤后消息为空」自行推断。
 * 这里钉住契约：false 不出现欢迎页，true 才出现（真正没有历史消息的新任务）。
 */

const events = new EventTarget();
installLocalStorageMock({
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
});

function renderEmptyList(showEmptyWelcome: boolean) {
  return renderToStaticMarkup(
    <QueryClientProvider client={getReactQueryClient()}>
    <MessageListProvider
      workspaceId="welcome-gate-ws"
      sessionId="welcome-gate-session"
      showThinking={false}
      developerMode={false}
      providerConnectedCount={1}
      dispatchAction={() => {}}
      setPrompt={() => {}}
      onRevertToUserMessage={() => {}}
      onForkAtMessage={() => {}}
      skillDisplayNames={{}}
    >
      <MessageList messages={[]} showEmptyWelcome={showEmptyWelcome} status="ready" />
    </MessageListProvider>
    </QueryClientProvider>,
  );
}

test("showEmptyWelcome 为 false 时不渲染新建任务欢迎页", () => {
  expect(renderEmptyList(false)).not.toContain(WELCOME_HERO_TITLE);
});

test("showEmptyWelcome 为 true 时才渲染新建任务欢迎页", () => {
  expect(renderEmptyList(true)).toContain(WELCOME_HERO_TITLE);
});

import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClientProvider } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { MessageList } from "./message-list";
import { MessageListProvider } from "./message-list-provider";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { installLocalStorageMock } from "../../test/helpers/mock-window";

const events = new EventTarget();
installLocalStorageMock({
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
});
const messages: UIMessage[] = [
  { id: "user", role: "user", parts: [{ type: "text", text: "你好" }] },
  { id: "assistant", role: "assistant", parts: [{ type: "text", text: "你好，我可以帮你处理任务。", state: "done" }], metadata: { opencode: { providerID: "mw-auto", modelID: "auto", responseModel: "deepseek-v4-flash", created: 1000, completed: 2000, finish: "stop" } } },
];
function render(status: "ready" | "streaming") {
  return renderToStaticMarkup(
    // 尾部统计会为已结束的轮次查询积分（useQuery），测试也要给同一个 QueryClient。
    <QueryClientProvider client={getReactQueryClient()}>
      <MessageListProvider workspaceId="completion-test" sessionId="session" showThinking={false} developerMode={false} providerConnectedCount={1} dispatchAction={() => {}} setPrompt={() => {}} onRevertToUserMessage={() => {}} onForkAtMessage={() => {}} skillDisplayNames={{}}>
        <MessageList messages={messages} status={status} />
      </MessageListProvider>
    </QueryClientProvider>,
  );
}
test("重开历史纯对话：整组渲染成功，正文、实际模型和完成时间一起保留", () => {
  const html = render("ready");
  expect(html).toContain("你好，我可以帮你处理任务。");
  expect(html).toContain("自动（deepseek-v4-flash）");
  expect(html).toContain("生成完成时间");
});
test("纯对话生成中：整组渲染成功，尚不显示完成信息", () => {
  const html = render("streaming");
  expect(html).toContain("你好，我可以帮你处理任务。");
  expect(html).not.toContain("自动（deepseek-v4-flash）");
});

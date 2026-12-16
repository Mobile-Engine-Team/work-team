import { describe, expect, test } from "bun:test";
import { createSearchPlugin } from "./search-tool-core.js";

const WAF_FIXTURE = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Access Denied - 请求被拦截</title></head>
<body>
  <h1>请求被网站安全防护拦截</h1>
  <p>Web Application Firewall detected an unusual request.</p>
  <p>请完成安全验证，输入验证码后继续访问。</p>
  <p>Request ID: WAF-TEST-001</p>
</body>
</html>`;
const UNUSABLE_NOTICE = "WEBFETCH_UNUSABLE_CONTENT: 目标页面为访问拦截或人机验证页面，未获得有效正文。不得将该页面作为资料来源，不要自动重试、更换工具或尝试绕过验证。";

async function executeAfter(tool: string, output?: { output?: string }) {
  const plugin = await createSearchPlugin()();
  await plugin["tool.execute.after"]({ tool }, output);
  return output?.output;
}

describe("webfetch content guard", () => {
  test("replaces the reproduced WAF challenge instead of returning it as source content", async () => {
    const result = await executeAfter("webfetch", { output: WAF_FIXTURE });
    expect(result).toBe(UNUSABLE_NOTICE);
    expect(result).not.toContain("Access Denied");
    expect(result).not.toContain("验证码后继续访问");
  });

  test("leaves ordinary HTML and explanatory WAF prose unchanged", async () => {
    const ordinary = "<html><head><title>产品文档</title><style>body { color: red; }</style><script>window.location = 'https://example.com';</script></head><body><nav>首页 产品 文档</nav><main>这是有效的网页正文。</main></body></html>";
    const explanation = "Web Application Firewall（WAF）是一种网站防护技术。本文介绍安全验证、验证码和 Checking your browser 的用途。";
    expect(await executeAfter("webfetch", { output: ordinary })).toBe(ordinary);
    expect(await executeAfter("webfetch", { output: explanation })).toBe(explanation);
  });

  test("does not discard a long article that mentions a challenge", async () => {
    const article = `${"这是正常的网页正文，包含可供核验的事实。".repeat(100)} Access Denied. Web Application Firewall detected an unusual request. Verify you are human.`;
    expect(await executeAfter("webfetch", { output: article })).toBe(article);
  });

  test("does not affect other tools or tolerate missing output", async () => {
    expect(await executeAfter("read", { output: WAF_FIXTURE })).toBe(WAF_FIXTURE);
    expect(await executeAfter("webfetch")).toBeUndefined();
    expect(await executeAfter("webfetch", {})).toBeUndefined();
  });
});

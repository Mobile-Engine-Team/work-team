import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DEFAULT_VL_MODEL,
  MAX_IMAGE_BYTES,
  VL_API_KEY_ENV,
  VL_BASE_URL_ENV,
  describeImageWithVl,
  imageMimeForExtension,
  resolveImagePath,
  resolveVlEndpointConfig,
} from "./read-image-core.js";
import MobileWorkReadImage from "./mobilework-read-image.js";

// 1x1 红色 PNG。
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("resolveVlEndpointConfig", () => {
  test("直连覆盖：缺少 baseURL / apiKey 之一时不走直连", () => {
    expect(
      resolveVlEndpointConfig({ [VL_BASE_URL_ENV]: "http://x/llm/v1" }),
    ).toMatchObject({ ok: false });
    expect(
      resolveVlEndpointConfig({ [VL_API_KEY_ENV]: "k" }),
    ).toMatchObject({ ok: false });
  });

  test("直连覆盖：base 不带 /chat/completions 时自动补上，模型缺省为 pz/qwen3-vl-235b", () => {
    const config = resolveVlEndpointConfig({
      [VL_BASE_URL_ENV]: "http://gw:9070/llm/v1/",
      [VL_API_KEY_ENV]: "exact-test",
    });
    expect(config).toEqual({
      ok: true,
      url: "http://gw:9070/llm/v1/chat/completions",
      apiKey: "exact-test",
      model: DEFAULT_VL_MODEL,
    });
  });

  test("直连覆盖：base 已带 /chat/completions 时原样使用，模型可被 MOBILEWORK_VL_MODEL 覆盖", () => {
    const config = resolveVlEndpointConfig({
      [VL_BASE_URL_ENV]: "http://gw:9070/llm/v1/chat/completions",
      [VL_API_KEY_ENV]: "exact-test",
      MOBILEWORK_VL_MODEL: "custom-vl",
    });
    expect(config).toMatchObject({
      ok: true,
      url: "http://gw:9070/llm/v1/chat/completions",
      model: "custom-vl",
    });
  });

  test("签名代理路径：读端口文件拼 /p/<provider> 路由，provider 取模型 id 前缀", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vl-proxy-port-"));
    const portFile = join(dir, "model-proxy-port");
    await writeFile(portFile, "35073\n");
    try {
      const config = resolveVlEndpointConfig({
        MOBILEWORK_MODEL_PROXY_PORT_PATH: portFile,
      });
      expect(config).toEqual({
        ok: true,
        url: "http://127.0.0.1:35073/p/pz/chat/completions",
        apiKey: "model-proxy",
        model: DEFAULT_VL_MODEL,
      });
      const custom = resolveVlEndpointConfig({
        MOBILEWORK_MODEL_PROXY_PORT_PATH: portFile,
        MOBILEWORK_VL_MODEL: "foo/bar-vl",
      });
      expect(custom).toMatchObject({
        ok: true,
        url: "http://127.0.0.1:35073/p/foo/chat/completions",
        model: "foo/bar-vl",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("端口文件缺失或内容非法时返回未就绪错误", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vl-proxy-port-"));
    try {
      expect(
        resolveVlEndpointConfig({
          MOBILEWORK_MODEL_PROXY_PORT_PATH: join(dir, "missing"),
        }),
      ).toMatchObject({ ok: false });
      const badFile = join(dir, "model-proxy-port");
      await writeFile(badFile, "not-a-port");
      expect(
        resolveVlEndpointConfig({ MOBILEWORK_MODEL_PROXY_PORT_PATH: badFile }),
      ).toMatchObject({ ok: false });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("imageMimeForExtension", () => {
  test("常见格式识别", () => {
    expect(imageMimeForExtension(".PNG")).toBe("image/png");
    expect(imageMimeForExtension(".jpeg")).toBe("image/jpeg");
    expect(imageMimeForExtension(".txt")).toBeUndefined();
  });
});

describe("resolveImagePath", () => {
  let workspace = "";

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "read-image-path-"));
    await mkdir(join(workspace, ".mobilework", "inbox", "ses_x"), { recursive: true });
    await writeFile(join(workspace, ".mobilework", "inbox", "ses_x", "a.png"), Buffer.from(TINY_PNG_BASE64, "base64"));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const INBOX_REL = ".mobilework/inbox/ses_x/a.png";
  const INBOX_ABS_SUFFIX = join(".mobilework", "inbox", "ses_x", "a.png");

  test("工作区相对路径（CWD=工作区根）严格解析即通过", () => {
    expect(resolveImagePath(workspace, undefined, INBOX_REL)).toBe(join(workspace, INBOX_ABS_SUFFIX));
  });

  test("模型误加的 ../ 前缀：CWD=工作区根时按工作区相对路径容错", () => {
    expect(resolveImagePath(workspace, undefined, `../${INBOX_REL}`)).toBe(join(workspace, INBOX_ABS_SUFFIX));
  });

  test("模型误加的 ../ 前缀：CWD=时间目录时向祖先容错到工作区", () => {
    const tsDir = join(workspace, "2026-09-03-16-10-18");
    expect(resolveImagePath(tsDir, undefined, `../${INBOX_REL}`)).toBe(join(workspace, INBOX_ABS_SUFFIX));
  });

  test("CWD=时间目录、附件在工作区根：无 ../ 前缀也按存在性向祖先容错", () => {
    const tsDir = join(workspace, "2026-09-03-16-10-18");
    expect(resolveImagePath(tsDir, undefined, INBOX_REL)).toBe(join(workspace, INBOX_ABS_SUFFIX));
  });

  test("真实越界的输入被归一化回工作区内（找不到由上层报文件不存在）", () => {
    expect(resolveImagePath(workspace, undefined, "../escape.png")).toBe(join(workspace, "escape.png"));
  });

  test("绝对路径原样解析", () => {
    const abs = join(workspace, INBOX_ABS_SUFFIX);
    expect(resolveImagePath(undefined, undefined, abs)).toBe(abs);
  });
});

describe("describeImageWithVl", () => {
  const config = { url: "http://vl.test/chat/completions", apiKey: "k", model: "pz/qwen3-vl-235b" };

  test("请求体为 OpenAI 多模态格式，返回文本内容", async () => {
    let seenBody = "";
    let seenAuth = "";
    const fetchImpl = async (_url: string, init: RequestInit) => {
      seenBody = String(init?.body ?? "");
      seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
      return new Response(JSON.stringify({
        choices: [{ message: { content: "图中是一只猫" } }],
      }));
    };

    const answer = await describeImageWithVl({
      config,
      mime: "image/png",
      imageBase64: TINY_PNG_BASE64,
      question: "图里有什么？",
      fetchImpl,
    });
    expect(answer).toBe("图中是一只猫");
    expect(seenAuth).toBe("Bearer k");
    const body = JSON.parse(seenBody);
    expect(body.model).toBe("pz/qwen3-vl-235b");
    expect(body.stream).toBe(true);
    const parts = body.messages[0].content;
    expect(parts[0].type).toBe("image_url");
    expect(parts[0].image_url.url).toBe(`data:image/png;base64,${TINY_PNG_BASE64}`);
    expect(parts[1]).toEqual({ type: "text", text: "图里有什么？" });
  });

  test("兼容 content 为数组的响应", async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({
        choices: [{ message: { content: [
          { type: "text", text: "第一段" },
          { type: "image_url", image_url: { url: "ignored" } },
          { type: "text", text: "第二段" },
        ] } }],
      }));
    const answer = await describeImageWithVl({
      config, mime: "image/png", imageBase64: TINY_PNG_BASE64, question: "q", fetchImpl,
    });
    expect(answer).toBe("第一段\n第二段");
  });

  test("HTTP 非 2xx 抛错并带上响应片段", async () => {
    const fetchImpl = async () =>
      new Response("upstream exploded", { status: 502 });
    await expect(describeImageWithVl({
      config, mime: "image/png", imageBase64: TINY_PNG_BASE64, question: "q", fetchImpl,
    })).rejects.toThrow("HTTP 502");
  });

  test("响应非 JSON 时给出明确错误", async () => {
    const fetchImpl = async () =>
      new Response("<html>gateway</html>", { status: 200 });
    await expect(describeImageWithVl({
      config, mime: "image/png", imageBase64: TINY_PNG_BASE64, question: "q", fetchImpl,
    })).rejects.toThrow("非 JSON");
  });

  test("content 为空时给出明确错误", async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "" } }] }));
    await expect(describeImageWithVl({
      config, mime: "image/png", imageBase64: TINY_PNG_BASE64, question: "q", fetchImpl,
    })).rejects.toThrow("没有可用的文本内容");
  });

  function sseResponse(chunks: string[], contentType = "text/event-stream"): Response {
    const body = chunks.map((c) => `data: ${c}\n\n`).join("") + "data: [DONE]\n\n";
    return new Response(body, { headers: { "Content-Type": contentType } });
  }

  test("流式 SSE 响应聚合 delta.content", async () => {
    const fetchImpl = async () =>
      sseResponse([
        JSON.stringify({ choices: [{ delta: { content: "图中是" } }] }),
        JSON.stringify({ choices: [{ delta: { content: "一只猫" } }] }),
      ]);
    const answer = await describeImageWithVl({
      config, mime: "image/png", imageBase64: TINY_PNG_BASE64, question: "q", fetchImpl,
    });
    expect(answer).toBe("图中是一只猫");
  });

  test("SSE 中的 reasoning_content 不计入答案，错误帧抛出", async () => {
    const fetchImpl = async () =>
      sseResponse([
        JSON.stringify({ choices: [{ delta: { reasoning_content: "思考中", content: "" } }] }),
        JSON.stringify({ choices: [{ delta: { content: "答案" } }] }),
      ]);
    const answer = await describeImageWithVl({
      config, mime: "image/png", imageBase64: TINY_PNG_BASE64, question: "q", fetchImpl,
    });
    expect(answer).toBe("答案");

    const errorFetch = async () => sseResponse([JSON.stringify({ error: { message: "boom" } })]);
    await expect(describeImageWithVl({
      config, mime: "image/png", imageBase64: TINY_PNG_BASE64, question: "q", fetchImpl: errorFetch,
    })).rejects.toThrow("boom");
  });

  test("SSE 正文被错误标成 application/json 时按内容嗅探照样解析", async () => {
    const fetchImpl = async () =>
      sseResponse([JSON.stringify({ choices: [{ delta: { content: "嗅探成功" } }] })], "application/json");
    const answer = await describeImageWithVl({
      config, mime: "image/png", imageBase64: TINY_PNG_BASE64, question: "q", fetchImpl,
    });
    expect(answer).toBe("嗅探成功");
  });
});

describe("mobilework-read-image 插件（含真实 HTTP 回路）", () => {
  let server: Server | undefined;
  let workDir = "";
  const envBackup: Record<string, string | undefined> = {};

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "read-image-test-"));
    await writeFile(join(workDir, "sample.png"), Buffer.from(TINY_PNG_BASE64, "base64"));
    for (const key of [VL_BASE_URL_ENV, VL_API_KEY_ENV, "MOBILEWORK_VL_MODEL", "MOBILEWORK_MODEL_PROXY_PORT_PATH"]) {
      envBackup[key] = process.env[key];
    }
  });

  afterEach(async () => {
    for (const [key, value] of Object.entries(envBackup)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise<void>((resolvePromise) => {
      if (!server) return resolvePromise();
      server.close(() => resolvePromise());
    });
    server = undefined;
    await rm(workDir, { recursive: true, force: true });
  });

  async function startMockVl(handler: (body: string) => { status?: number; payload: unknown }) {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        const { status = 200, payload } = handler(body);
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      });
    });
    await new Promise<void>((resolvePromise) => server!.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server!.address() as AddressInfo;
    process.env[VL_BASE_URL_ENV] = `http://127.0.0.1:${port}/llm/v1`;
    process.env[VL_API_KEY_ENV] = "exact-test";
    delete process.env.MOBILEWORK_VL_MODEL;
  }

  async function executeTool(args: Record<string, unknown>): Promise<string> {
    const hooks = await MobileWorkReadImage();
    return hooks.tool["read-image"].execute(args, { directory: workDir });
  }

  test("入口只导出插件函数，工具名为 read-image", async () => {
    const mod = await import("./mobilework-read-image.js");
    const distinct = [...new Set(Object.values(mod))];
    expect(distinct.length).toBe(1);
    expect(typeof distinct[0]).toBe("function");
    const hooks = await MobileWorkReadImage();
    expect(Object.keys(hooks.tool)).toEqual(["read-image"]);
  });

  test("端到端：相对路径读图 → VL 请求 → 返回描述文本", async () => {
    let seenBody = "";
    await startMockVl((body) => {
      seenBody = body;
      return { payload: { choices: [{ message: { content: "一张测试图片" } }] } };
    });
    const output = await executeTool({ file_path: "sample.png", question: "这是什么？" });
    expect(output).toBe("一张测试图片");
    const parsed = JSON.parse(seenBody);
    expect(parsed.model).toBe(DEFAULT_VL_MODEL);
    expect(parsed.messages[0].content[0].image_url.url.startsWith("data:image/png;base64,")).toBe(true);
  });

  test("文件不存在 / 格式不支持 / 越界输入都返回可读错误", async () => {
    await startMockVl(() => ({ payload: {} }));
    expect(await executeTool({ file_path: "missing.png" })).toContain("文件不存在");
    await writeFile(join(workDir, "notes.txt"), "hello");
    expect(await executeTool({ file_path: "notes.txt" })).toContain("不支持的图片格式");
    // 越界输入被归一化回工作区内，找不到即报文件不存在，绝不读到工作区外
    expect(await executeTool({ file_path: "../escape.png" })).toContain("文件不存在");
  });

  test("超过大小上限的图片被拒绝", async () => {
    await startMockVl(() => ({ payload: {} }));
    await writeFile(join(workDir, "huge.png"), Buffer.alloc(MAX_IMAGE_BYTES + 1, 0));
    expect(await executeTool({ file_path: "huge.png" })).toContain("图片过大");
  });

  test("VL 配置缺失时返回未就绪提示", async () => {
    delete process.env[VL_BASE_URL_ENV];
    delete process.env[VL_API_KEY_ENV];
    delete process.env.MOBILEWORK_MODEL_PROXY_PORT_PATH;
    const output = await executeTool({ file_path: "sample.png" });
    expect(output).toContain("VL 识图服务未就绪");
  });

  test("上游报错时把错误透传为工具文本", async () => {
    await startMockVl(() => ({ status: 500, payload: { error: { message: "boom" } } }));
    const output = await executeTool({ file_path: "sample.png" });
    expect(output).toContain("HTTP 500");
  });
});

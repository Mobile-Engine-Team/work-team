/**
 * MobileWork `read-image` 工具的核心逻辑（与插件入口分离，便于单测）。
 *
 * 主会话模型是纯文本模型，图片理解走一条独立通道：工具读图 → base64 →
 * OpenAI 兼容的 chat/completions 请求发给 VL 模型（默认 pz/qwen3-vl-235b），
 * 把视觉模型的文字回答作为工具结果返回给主模型。
 *
 * VL 端点解析（按优先级）：
 * 1. 显式直连：MOBILEWORK_VL_BASE_URL + MOBILEWORK_VL_API_KEY（OpenAI 兼容
 *    bearer 端点，用于独立部署或联调）。
 * 2. 本地签名代理（桌面端默认路径）：中移网关要求逐请求 MD5 签名头 + Host 路由，
 *    裸 bearer 直连会被拒，必须经 model-proxy（127.0.0.1 回环）。端口在调用时读
 *    MOBILEWORK_MODEL_PROXY_PORT_PATH 指向的端口文件（桌面端
 *    desktopPathHostEnv 注入），代理路由为 /p/<providerId>，providerId 取模型
 *    id 的 `/` 前缀（pz/qwen3-vl-235b → pz）。
 * 模型 id 可用 MOBILEWORK_VL_MODEL 覆盖，缺省 pz/qwen3-vl-235b。
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";

import { resolveSourcePath } from "./tool-source-path.js";

export const VL_BASE_URL_ENV = "MOBILEWORK_VL_BASE_URL";
export const VL_API_KEY_ENV = "MOBILEWORK_VL_API_KEY";
export const VL_MODEL_ENV = "MOBILEWORK_VL_MODEL";
export const MODEL_PROXY_PORT_PATH_ENV = "MOBILEWORK_MODEL_PROXY_PORT_PATH";
export const DEFAULT_VL_MODEL = "pz/qwen3-vl-235b";

/** 原始图片上限。base64 会放大约 4/3，网关侧对单请求体积有限。 */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const REQUEST_TIMEOUT_MS = 300_000;

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};

export const SUPPORTED_IMAGE_EXTENSIONS = Object.keys(MIME_BY_EXTENSION);

export function imageMimeForExtension(extension: string): string | undefined {
  return MIME_BY_EXTENSION[extension.toLowerCase()];
}

/**
 * 图片路径解析：按「候选真实存在」在多个基准目录间选择。
 *
 * 背景：会话 CWD 有两种形态（工作区根 / 其下的任务时间目录），模型又可能把工作区
 * 相对路径（附件标记的 `.mobilework/inbox/<sid>/a.png`）按它以为的 CWD 改写成
 * `../.mobilework/...`。严格解析（resolveSourcePath）只保证结构不越界：CWD 是时间
 * 目录时，`.mobilework/...` 解析结果合法但指向时间目录下不存在的文件。因此这里按
 * CWD → 其至多 3 级祖先逐层生成候选（候选必须落在该基准之内），接受第一个真实存在
 * 的；输入同时尝试原样与剥掉前导 `../`、`./` 两种形态。都不存在时返回第一个结构合法
 * 的候选，由上层报「文件不存在」；全部越界才抛严格解析的原始错误。绝对路径原样解析。
 */
export function resolveImagePath(
  directory: string | undefined,
  worktree: string | undefined,
  input: string,
): string {
  if (isAbsolute(input)) return resolve(input);
  const base = (directory?.trim() || worktree?.trim() || "");
  if (!base) return resolveSourcePath(directory, worktree, input);
  const roots: string[] = [];
  let root = resolve(base);
  for (let depth = 0; depth <= 3; depth += 1) {
    roots.push(root);
    const parent = dirname(root);
    if (parent === root) break;
    root = parent;
  }
  const stripped = input.replace(/^(\.\.?[/\\])+/, "");
  const inputs = stripped === input ? [input] : [input, stripped];
  let firstValid: string | null = null;
  for (const candidateInput of inputs) {
    for (const candidateRoot of roots) {
      const candidate = resolve(candidateRoot, candidateInput);
      if (candidate === candidateRoot || !candidate.startsWith(candidateRoot + sep)) continue;
      firstValid ??= candidate;
      if (existsSync(candidate)) return candidate;
    }
  }
  if (firstValid !== null) return firstValid;
  return resolveSourcePath(directory, worktree, input);
}

export type VlEndpointConfig =
  | { ok: true; url: string; apiKey: string; model: string }
  | { ok: false; error: string };

function readModelProxyPort(portFilePath: string): number | null {
  let raw: string;
  try {
    raw = readFileSync(portFilePath, "utf8").trim();
  } catch {
    return null;
  }
  const port = Number(raw);
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : null;
}

export function resolveVlEndpointConfig(
  env: Record<string, string | undefined>,
): VlEndpointConfig {
  const model = (env[VL_MODEL_ENV] ?? "").trim() || DEFAULT_VL_MODEL;
  const baseUrl = (env[VL_BASE_URL_ENV] ?? "").trim();
  const apiKey = (env[VL_API_KEY_ENV] ?? "").trim();
  if (baseUrl && apiKey) {
    const url = /\/chat\/completions\/?$/.test(baseUrl)
      ? baseUrl
      : `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
    return { ok: true, url, apiKey, model };
  }

  // 桌面端默认路径：经本地签名代理转发（网关注销裸 bearer 直连，必须带 MD5 签名头）。
  const portFilePath = (env[MODEL_PROXY_PORT_PATH_ENV] ?? "").trim();
  const providerId = model.split("/")[0]?.trim() ?? "";
  const port = portFilePath ? readModelProxyPort(portFilePath) : null;
  if (port && providerId) {
    return {
      ok: true,
      url: `http://127.0.0.1:${port}/p/${encodeURIComponent(providerId)}/chat/completions`,
      // 签名代理不校验入站 Authorization，真正的鉴权由代理逐请求签名完成。
      apiKey: "model-proxy",
      model,
    };
  }
  return {
    ok: false,
    error:
      "VL 识图服务未就绪：本地模型签名代理端口不可用" +
      `（${MODEL_PROXY_PORT_PATH_ENV}），且未配置 ${VL_BASE_URL_ENV} / ${VL_API_KEY_ENV} 直连端点。` +
      "请确认桌面端已启动，或联系管理员确认视觉模型接入配置。",
  };
}

type ChatCompletionResponse = {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
  error?: { message?: string };
};

function extractAnswerText(payload: ChatCompletionResponse): string {
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("\n")
      .trim();
  }
  return "";
}

type SseChunk = {
  choices?: Array<{ delta?: { content?: string } }>;
  error?: { message?: string };
};

/**
 * 聚合 SSE 流式响应里的 delta.content（reasoning_content 不计入答案）。
 * 逐行解析 `data: {...}` / `data: [DONE]`，跨 chunk 的行边界由缓冲区拼接。
 */
async function readStreamingAnswer(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("VL 模型响应缺少可读取的流。");
  const decoder = new TextDecoder();
  let buffer = "";
  let answer = "";
  let streamError = "";
  const handleLine = (line: string): void => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let chunk: SseChunk;
    try {
      chunk = JSON.parse(data) as SseChunk;
    } catch {
      return; // 非 JSON 的 data 行（注释/心跳）跳过
    }
    if (chunk.error?.message) streamError = chunk.error.message;
    const delta = chunk.choices?.[0]?.delta?.content;
    if (typeof delta === "string") answer += delta;
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      handleLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  if (buffer.trim()) handleLine(buffer);
  if (streamError) throw new Error(`VL 模型调用失败：${streamError}`);
  return answer.trim();
}

/** 调用 VL 模型识别图片，返回文字结果；失败抛出 Error，由入口转成工具文本。 */
export async function describeImageWithVl(options: {
  config: { url: string; apiKey: string; model: string };
  mime: string;
  imageBase64: string;
  question: string;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}): Promise<string> {
  const { config, mime, imageBase64, question } = options;
  const fetchFn = options.fetchImpl ?? fetch;
  const response = await fetchFn(config.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.apiKey}`,
    },
    // stream:true 是硬性要求，不是优化：VL 大图生成要 40-70s，非流式时上游要等
    // 整段生成完才回响应头，会撞上签名代理的 60s「收到响应头」超时（实测约一半
    // 请求被切断）。流式下响应头秒回，只受 180s 块间空闲超时约束。
    body: JSON.stringify({
      model: config.model,
      stream: true,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: `data:${mime};base64,${imageBase64}` },
            },
            { type: "text", text: question },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(
      `VL 模型调用失败（HTTP ${response.status}）：${errorBody.slice(0, 500)}`,
    );
  }

  // 上游/代理可能忽略 stream 参数直接回 JSON（或网关把 SSE 标成
  // application/json），两种形态都接：先按内容嗅探。
  if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const answer = await readStreamingAnswer(response);
    if (!answer) throw new Error("VL 模型响应中没有可用的文本内容。");
    return answer;
  }

  const rawBody = await response.text();
  if (rawBody.trimStart().startsWith("data:")) {
    // 内容嗅探为 SSE 但 content-type 不是 event-stream（网关实测会标错）。
    const answer = await readStreamingAnswer(
      new Response(rawBody, { headers: { "Content-Type": "text/event-stream" } }),
    );
    if (!answer) throw new Error("VL 模型响应中没有可用的文本内容。");
    return answer;
  }

  let payload: ChatCompletionResponse;
  try {
    payload = JSON.parse(rawBody) as ChatCompletionResponse;
  } catch {
    throw new Error(`VL 模型返回了非 JSON 响应：${rawBody.slice(0, 200)}`);
  }
  if (payload.error?.message) {
    throw new Error(`VL 模型调用失败：${payload.error.message}`);
  }
  const answer = extractAnswerText(payload);
  if (!answer) {
    throw new Error("VL 模型响应中没有可用的文本内容。");
  }
  return answer;
}

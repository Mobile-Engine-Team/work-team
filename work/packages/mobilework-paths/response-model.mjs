import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { mobileworkRoot } from "./index.mjs";

export const RESPONSE_MODEL_TURN_HEADER = "x-mobilework-response-model-turn";

/** 追踪轮次可能包含后台调用；只有正常任务 agent 可以提供回复模型归属。 */
export function responseModelTurnId(agent, messageId) {
  if (typeof agent !== "string" || !agent.trim() || ["title", "summary", "compaction"].includes(agent)) return "";
  return typeof messageId === "string" ? messageId.trim() : "";
}

// 按会话和用户消息保存本轮最后一次响应的模型；不存正文、凭据，也不依赖上报开关。
export function createResponseModelStore(directory) {
  const root = path.resolve(directory);
  function sessionDir(sessionId) {
    if (!/^[a-zA-Z0-9_-]+$/.test(sessionId)) return null;
    return path.join(root, sessionId);
  }

  function modelFile(sessionId, turnId) {
    const dir = sessionDir(sessionId);
    return dir && /^[a-zA-Z0-9_-]+$/.test(turnId) ? path.join(dir, `${turnId}.json`) : null;
  }

  function validateName(value) {
    if (typeof value !== "string") return null;
    const name = value.trim();
    // 只接受模型名称，避免把错误响应中的地址、控制字符等当成公开名称展示。
    return name && name.length <= 200 && !/[\u0000-\u001f\u007f]|:\/\/|[?#@]/.test(name) ? name : null;
  }

  function write(sessionId, turnId, model) {
    const file = modelFile(sessionId, turnId);
    const name = validateName(model);
    if (!file || !name) return;
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(temporary, JSON.stringify({ model: name }), { mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  function read(sessionId, turnId) {
    const file = modelFile(sessionId, turnId);
    if (!file) return null;
    try {
      return validateName(JSON.parse(readFileSync(file, "utf8")).model);
    } catch (error) {
      if (error?.code !== "ENOENT") console.warn("[response-model] 无法读取模型记录", error?.code ?? error?.name);
      return null;
    }
  }

  function remove(sessionId) {
    const dir = sessionDir(sessionId);
    if (dir) rmSync(dir, { recursive: true, force: true });
  }

  return { write, read, remove };
}

function defaultStore() {
  return createResponseModelStore(path.join(mobileworkRoot(), "response-models"));
}
export function writeResponseModel(sessionId, turnId, model) { defaultStore().write(sessionId, turnId, model); }
export function readResponseModel(sessionId, turnId) { return defaultStore().read(sessionId, turnId); }
export function removeResponseModels(sessionId) { defaultStore().remove(sessionId); }

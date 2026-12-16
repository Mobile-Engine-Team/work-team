// 引擎侧专家管理工具的主进程处理端。路由（expert-manager-control-router.mjs）只做
// HTTP 形状映射；本模块按会话解析目标包并调用既有事务。
//
// 三条不变量：
//
// 1. **目标包只由 sessionID 解析**（expert-session-bindings.mjs），绝不接受调用方传入
//    的 slug。工具的调用方是模型，slug 一旦成为入参，一句提示词注入就能改到别的包。
// 2. **不重复校验**。提案的 schema、限额、路径、身份、revision 乐观锁全部由
//    expert-manager-transaction.mjs 把关（唯一实现）；这里只补它拿不到的上下文
//    （sessionID → slug）并原样透传它的 errorCode / error。
// 3. **只产提案，不落盘**。commit 仍然只能由用户在确认卡上点确认后经渲染层发起。
//
// 返回值一律是 `{ ok: true, ... }` / `{ ok: false, errorCode, error }` 业务结果，交由
// 路由包成 HTTP 200 —— 业务失败要让模型读到并转述给用户，包成 4xx/5xx 会被当成传输
// 故障吞掉。协议级错误（缺 sessionId、未知路径）才由路由给非 200。

import * as engine from "./engine.mjs";
import { resolveExpertSessionBinding } from "./expert-session-bindings.mjs";

/** 提案结构版本由主进程固定，不进模型入参 —— 少一个模型能填错的字段。 */
const PROPOSAL_VERSION = 1;

function missingBinding() {
  return {
    ok: false,
    errorCode: "no-binding",
    error: "当前对话没有正在使用的、可修改的专家；请让用户先召唤一个「我的专家」，"
      + "或到「我的专家」页面直接管理。",
  };
}

export function createExpertManagerControlHost(overrides = {}) {
  const deps = {
    resolveBinding: resolveExpertSessionBinding,
    readContext: engine.prepareExpertManagerContext,
    createProposal: engine.createExpertManagerProposal,
    ...overrides,
  };

  /** 该会话是否绑定了可修改的专家（供插件决定要不要注入工具说明）。 */
  function resolve(sessionId) {
    return { ok: true, binding: deps.resolveBinding(sessionId) ?? null };
  }

  /** 读当前会话专家的源包快照（manifest + 已声明文本资源）。 */
  async function readSource(sessionId) {
    const binding = deps.resolveBinding(sessionId);
    if (!binding) return missingBinding();
    if (!binding.revision) {
      return {
        ok: false,
        errorCode: "binding-revision-missing",
        error: "该专家的版本号尚未核验完成，请让用户重新发送一次消息后再试。",
      };
    }
    const context = await deps.readContext(binding.slug, binding.revision);
    if (!context?.ok) {
      return {
        ok: false,
        errorCode: context?.errorCode ?? "context-failed",
        error: context?.error ?? "读取专家源包失败。",
      };
    }
    return {
      ok: true,
      expert: {
        slug: context.slug,
        kind: context.kind,
        name: binding.displayName,
        primaryAgentId: context.primaryAgentId,
        revision: context.revision,
      },
      manifest: context.manifest,
      resources: context.resources,
      limits: context.limits,
    };
  }

  /**
   * 生成一份待用户确认的修改提案。落盘要等用户在确认卡上点确认，本方法只跑
   * generator + validator 并登记提案。
   */
  async function propose(sessionId, input = {}) {
    const binding = deps.resolveBinding(sessionId);
    if (!binding) return missingBinding();
    const expectedRevision = typeof input.expectedRevision === "string" ? input.expectedRevision.trim() : "";
    if (!expectedRevision) {
      return {
        ok: false,
        errorCode: "expected-revision-required",
        error: "缺少 expected_revision；请先读取源包，再用读回的版本号提交提案。",
      };
    }
    const result = await deps.createProposal(binding.slug, expectedRevision, {
      version: PROPOSAL_VERSION,
      manifest: input.manifest,
      resourceUpdates: input.resourceUpdates,
    });
    if (!result?.ok) {
      return {
        ok: false,
        errorCode: result?.errorCode ?? "proposal-failed",
        error: result?.error ?? "生成专家修改提案失败。",
      };
    }
    // 完整 diff 不回给模型：它已经知道自己改了什么，回灌只会白占上下文。用户看到的
    // 完整差异由渲染层按 proposalId 走 IPC 取。
    return {
      ok: true,
      proposalId: result.proposalId,
      expert: { slug: result.slug, name: binding.displayName },
      summary: result.summary,
      proposedRevision: result.proposedRevision,
      expiresAt: result.expiresAt,
    };
  }

  return { resolve, readSource, propose };
}

import { isMobileWorkIpcErrorBody } from "@openwork/types/ipc-errors";

/**
 * @template T
 * @typedef {Readonly<
 *   | { ok: true, data?: T }
 *   | {
 *       ok: false,
 *       error: import("@openwork/types/ipc-errors").MobileWorkIpcErrorBody,
 *     }
 * >} DigitalEmployeeIpcResponse
 */

/**
 * @template T
 * @param {T} [data]
 * @returns {DigitalEmployeeIpcResponse<T>}
 */
export function success(data) {
  return Object.freeze({ ok: true, data });
}

/**
 * @param {unknown} error
 * @returns {DigitalEmployeeIpcResponse<never>}
 */
export function failure(error) {
  if (!isMobileWorkIpcErrorBody(error)) {
    throw new TypeError("Digital employee failure requires a standard IPC error body");
  }
  return Object.freeze({ ok: false, error });
}

/**
 * 校验数智员工 IPC 出口是否符合统一响应 envelope；成功响应允许不携带 data。
 *
 * @param {unknown} value 待校验的路由返回值。
 * @returns {value is DigitalEmployeeIpcResponse<unknown>} 是否为合法响应。
 */
export function isDigitalEmployeeIpcResponse(value) {
  if (!value || typeof value !== "object" || !Object.hasOwn(value, "ok")) return false;

  const ok = Reflect.get(value, "ok");
  const keys = Object.keys(value);
  if (ok === true) return keys.every((key) => key === "ok" || key === "data");
  if (ok !== false || !Object.hasOwn(value, "error")) return false;
  return keys.every((key) => key === "ok" || key === "error")
    && isMobileWorkIpcErrorBody(Reflect.get(value, "error"));
}
// Renderer 与数智员工主进程模块之间的传输契约
// agent.contract.mjs

/**
 * MobileworkAgent 实体契约
 */
export class MobileworkAgent {
  /**
   * @param {Partial<MobileworkAgent>} [partial] - 部分字段，用于覆盖默认值
   */
  constructor(partial) {
    // 默认值
    this.id = "";
    this.agent_slug = "";
    this.agent_type = "";
    this.org_name = "";
    this.org_id = 0;
    this.org_path = "";
    this.status = 1;
    this.now_edit_version_id = null;
    this.now_pub_version_id = null;
    this.create_time = new Date();
    this.update_time = new Date();
    this.is_deleted = 0;

    // 合并传入字段，覆盖默认
    if (partial && typeof partial === "object") {
      Object.assign(this, partial);
      // 兼容后端/IPC传过来的字符串时间，自动转Date对象
      if (typeof this.create_time === "string") this.create_time = new Date(this.create_time);
      if (typeof this.update_time === "string") this.update_time = new Date(this.update_time);
    }
  }

  /** 场景1：新建默认实例（对应原来的获取默认对象） */
  static default() {
    return new MobileworkAgent();
  }

  /** 场景2：从IPC/接口原始JSON数据构建实例 */
  static fromRaw(jsonObj) {
    return new MobileworkAgent(jsonObj);
  }

  /** 场景3：从数据库返回记录构建实例（别名，语义区分） */
  static fromDb(record) {
    return new MobileworkAgent(record);
  }

  /** 输出纯净JSON，用于Electron IPC传输，Date转ISO字符串 */
  toPlain() {
    return {
      ...this,
      create_time: this.create_time?.toISOString(),
      update_time: this.update_time?.toISOString(),
    };
  }
}

/**
 * MobileworkAgentVersions 实体契约
 */
export class MobileworkAgentVersions {
  /**
   * @param {Partial<MobileworkAgentVersions>} [partial]
   */
  constructor(partial) {
    this.id = 0;
    this.agent_id = "";
    this.agent_name = "";
    this.agent_tag = null;
    this.business_type_id = 0;
    this.business_type_name = "";
    this.first_post_id = 0;
    this.second_post_id = 0;
    this.agent_skills = null;
    this.agent_description = "";
    this.model_config = null;
    this.system_prompt = "";
    this.use_example = "";
    this.agent_mcp = null;
    this.agent_reference = null;
    this.pub_platform = null;
    this.pub_scope = 1;
    this.pub_scope_value = null;
    this.assert_file_path = null;
    this.content_hash = "";
    this.publish_time = null;
    this.create_time = new Date();
    this.update_time = new Date();

    if (partial && typeof partial === "object") {
      Object.assign(this, partial);
      // 时间字符串自动转Date
      if (typeof this.publish_time === "string") this.publish_time = new Date(this.publish_time);
      if (typeof this.create_time === "string") this.create_time = new Date(this.create_time);
      if (typeof this.update_time === "string") this.update_time = new Date(this.update_time);
    }
  }

  /** 默认新建版本实例 */
  static default() {
    return new MobileworkAgentVersions();
  }

  /** 从IPC原始JSON构建 */
  static fromRaw(jsonObj) {
    return new MobileworkAgentVersions(jsonObj);
  }

  /** 从DB记录构建 */
  static fromDb(record) {
    return new MobileworkAgentVersions(record);
  }

  toPlain() {
    return {
      ...this,
      publish_time: this.publish_time ? this.publish_time.toISOString() : null,
      create_time: this.create_time?.toISOString(),
      update_time: this.update_time?.toISOString(),
    };
  }
}

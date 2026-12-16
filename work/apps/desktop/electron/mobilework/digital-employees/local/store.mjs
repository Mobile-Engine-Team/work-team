import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { agentDownloadResultSchema, agentVersionResultSchema } from "../platform/dto.mjs";
import { digitalEmployeeLogger } from "../logger.mjs";
import { getEmployeeInstallDir } from "./domain.mjs";
/** @typedef {import("zod").output<typeof agentDownloadResultSchema>} AgentResult */
/** @typedef {import("zod").output<typeof agentVersionResultSchema>} AgentVersionResult */

// TODO(2026-09-10): 当前仅有平台下载 DTO，先以它作为缓存元数据契约。
// local/domain.mjs 落地安装态领域模型后，改为由 service 映射 DTO，再让本 Store 只依赖 domain。
export const DIGITAL_EMPLOYEE_DATABASE_FILENAME = "digital-employee.sqlite";

/**
 * 获取数据库目录路径（动态调用以确保开发/生产模式的路径一致性）。
 * @returns {string}
 */
function getDatabasePath() {
  return getEmployeeInstallDir();
}

const CREATE_AGENT_RESULTS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS digital_employee_agent (
    agent_id TEXT PRIMARY KEY NOT NULL,
    agent_slug TEXT NOT NULL,
    file_name TEXT NOT NULL,
    url TEXT NOT NULL,
    version TEXT NOT NULL
  )
`;

const UPSERT_AGENT_RESULT_SQL = `
  INSERT INTO digital_employee_agent (
    agent_id,
    agent_slug,
    file_name,
    url,
    version
  ) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(agent_id) DO UPDATE SET
    agent_slug = excluded.agent_slug,
    file_name = excluded.file_name,
    url = excluded.url,
    version = excluded.version
`;

const SELECT_AGENT_RESULT_SQL = `
  SELECT
    agent_id AS agentId,
    agent_slug AS agentSlug,
    file_name AS fileName,
    url,
    version
  FROM digital_employee_agent
  WHERE agent_id = ?
`;

const DELETE_AGENT_RESULT_SQL = `
  DELETE FROM digital_employee_agent
  WHERE agent_id = ?
`;

const agentIdSchema = agentDownloadResultSchema.pick({ agentId: true });

// ── PlatformAgentVersion 表 DDL & SQL ──

const CREATE_AGENT_VERSIONS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS platform_agent_versions (
    agent_id         TEXT    NOT NULL,
    version          TEXT    NOT NULL,
    agents_file_list TEXT,
    skills_file_list TEXT,
    install_time     TEXT,
    status           TEXT,
    PRIMARY KEY (agent_id, version)
  )
`;

const UPSERT_AGENT_VERSION_SQL = `
  INSERT INTO platform_agent_versions (
    agent_id,
    version,
    agents_file_list,
    skills_file_list,
    install_time,
    status
  ) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(agent_id, version) DO UPDATE SET
    agents_file_list = excluded.agents_file_list,
    skills_file_list = excluded.skills_file_list,
    install_time    = excluded.install_time,
    status           = excluded.status
`;

const SELECT_AGENT_VERSIONS_BY_AGENT_SQL = `
  SELECT
    agent_id         AS agentId,
    version,
    agents_file_list AS agentsFileList,
    skills_file_list AS skillsFileList,
    install_time     AS installTime,
    status           AS status
  FROM platform_agent_versions
  WHERE agent_id = ?
  ORDER BY version DESC
`;

const DELETE_AGENT_VERSIONS_BY_AGENT_SQL = `
  DELETE FROM platform_agent_versions
  WHERE agent_id = ?
`;

const SELECT_ALL_AGENT_FILE_NAMES_SQL = `
  SELECT agents_file_list AS fileName
  FROM platform_agent_versions
`;

const agentVersionIdSchema = agentVersionResultSchema.pick({ agentId: true });

/**
 * 校验单个查询或删除操作使用的 Agent 标识。
 *
 * @param {unknown} agentId 未校验的 Agent 标识。
 * @returns {string} 符合平台 DTO 契约的 Agent 标识。
 */
function parseAgentId(agentId) {
  return agentIdSchema.parse({ agentId }).agentId;
}


/**
 * 校验单个查询或删除操作使用的 AgentVersion 标识。
 *
 * @param {unknown} agentId 未校验的 Agent 标识。
 * @returns {string} 符合平台 DTO 契约的 Agent 标识。
 */
function parseAgentVersionId(agentId) {
  return agentVersionIdSchema.parse({ agentId }).agentId;
}

/**
 * 创建数智员工本地 SQLite Store。
 * 调用方应在模块生命周期结束时调用 close() 释放数据库句柄。
 * @returns {{
 *   databasePath: string,
 *   upsertAgentResult: (value: AgentResult) => AgentResult,
 *   getAgentResult: (agentId: string) => AgentResult | null,
 *   deleteAgentResult: (agentId: string) => boolean,
 *   upsertAgentVersionResult: (value: AgentVersionResult) => AgentVersionResult,
 *   getAgentVersionResult: (agentId: string) => AgentVersionResult | null,
 *   deleteAgentVersionResult: (agentId: string) => boolean,
 *   getAgentFileNameList: () => Set<string>,
 *   close: () => void
 * }} 数智员工下载元数据存储接口。
 */
export function createDigitalEmployeeStore() {

  const databaseDir = getDatabasePath();
  const databasePath = path.join(databaseDir, DIGITAL_EMPLOYEE_DATABASE_FILENAME);
  digitalEmployeeLogger.info(`数智员工数据库路径: ${databasePath}`);
  // 确保数据库目录存在
  mkdirSync(databaseDir, { recursive: true });
  const database = new DatabaseSync(databasePath, { timeout: 5000 });
  database.exec(CREATE_AGENT_RESULTS_TABLE_SQL);
  database.exec(CREATE_AGENT_VERSIONS_TABLE_SQL);

  const upsertAgentResult = database.prepare(UPSERT_AGENT_RESULT_SQL);
  const selectAgentResult = database.prepare(SELECT_AGENT_RESULT_SQL);
  const deleteAgentResult = database.prepare(DELETE_AGENT_RESULT_SQL);
  const upsertAgentVersion = database.prepare(UPSERT_AGENT_VERSION_SQL);
  const selectAgentVersion = database.prepare(SELECT_AGENT_VERSIONS_BY_AGENT_SQL);
  const deleteAgentVersion = database.prepare(DELETE_AGENT_VERSIONS_BY_AGENT_SQL);
  const selectAllAgentFileNames = database.prepare(SELECT_ALL_AGENT_FILE_NAMES_SQL);
  let closed = false;

  return Object.freeze({
    databasePath,

    /** 校验平台下载元数据并按 agentId 幂等写入。 */
    upsertAgentResult(value) {
      const result = agentDownloadResultSchema.parse(value);
      upsertAgentResult.run(
        result.agentId,
        result.agentSlug,
        result.fileName,
        result.url,
        result.version,
      );
      return Object.freeze(result);
    },

    /** 查询单个 Agent 的下载元数据；不存在时返回 null。 */
    getAgentResult(agentId) {
      const row = selectAgentResult.get(parseAgentId(agentId));
      if (!row) return null;
      return Object.freeze(agentDownloadResultSchema.parse(row));
    },

    /** 删除单个 Agent 的下载元数据，并返回是否实际删除了记录。 */
    deleteAgentResult(agentId) {
      return deleteAgentResult.run(parseAgentId(agentId)).changes > 0;
    },

    /** 返回版本记录中的逐个 Agent 文件名；空库返回空 Set。 */
    getAgentFileNameList() {
      /** @type {Set<string>} */
      const files = new Set();
      for (const row of selectAllAgentFileNames.all()) {
        if (typeof row.fileName !== "string") continue;
        for (const name of row.fileName.split(",")) {
          const fileName = name.trim();
          if (fileName) files.add(fileName);
        }
      }
      return files;
    },

    /** 查询指定 Agent 的所有版本（按版本号降序）。 */
    getAgentVersionResult(agentId) {
      const row = selectAgentVersion.get(parseAgentVersionId(agentId));
      if (!row) return null;
      return Object.freeze(agentVersionResultSchema.parse(row));
    },

    /** 校验版本元数据并按 (agentId, version) 幂等写入。 */
    upsertAgentVersionResult(value) {
      const result = agentVersionResultSchema.parse(value);
      upsertAgentVersion.run(
        result.agentId,
        result.version,
        result.agentsFileList,
        result.skillsFileList,
        result.installTime,
        result.status,
      );
      return Object.freeze(result);
    },

    /** 删除指定 Agent 的所有版本，并返回是否实际删除了记录。 */
    deleteAgentVersionResult(agentId) {
      return deleteAgentVersion.run(parseAgentVersionId(agentId)).changes > 0;
    },

    /** 幂等关闭数据库连接。 */
    close() {
      if (closed) return;
      closed = true;
      database.close();
    },
  });
}

export function listEmployeeAgentFiles() {
  const store = createDigitalEmployeeStore();
  try {
    return store.getAgentFileNameList();
  } finally {
    store.close();
  }
}

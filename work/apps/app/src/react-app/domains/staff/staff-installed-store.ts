/**
 * 本地已组装数智员工登记表（localStorage）。
 *
 * 数智员工「立即召唤」= 从云端拉包组装到本地（`digitalEmployee:doSummonDev`）+ prompt
 * 门禁 reload，之后即可像专家一样把主 agent 召唤进本地会话。本模块记录哪些员工
 * 已经组装完成，供 composer 的最近召唤合并列表读取（只展示已组装项）。
 *
 * 登记表只保存本地组装状态；召唤时员工仍会写入专家 MRU，与专家共用「最近召唤」。
 */

const KEY = "mobilework.digitalEmployees";
export const DIGITAL_EMPLOYEES_EVENT = "mobilework:digital-employees";

export type InstalledDigitalEmployee = {
  /** 云端业务主键（上报 identity 用）。 */
  agentId: string;
  /** 引擎主 agent id（投影到全局 agents 池后用于会话执行）。 */
  agentSlug: string;
  name: string;
  avatarSrc?: string;
  /** 默认示例提示语（召唤进会话时预填）。 */
  prompt?: string;
  /** 能力介绍（最近召唤悬浮展示）；持久化时截断，避免撑大 localStorage。 */
  description?: string;
  /** 组装完成时间（毫秒）。 */
  installedAt: number;
  /** 最近一次召唤进会话的时间（毫秒）；面板「最近召唤」按它倒序。 */
  lastSummonedAt?: number;
};

function isInstalledDigitalEmployee(value: unknown): value is InstalledDigitalEmployee {
  if (!value || typeof value !== "object") return false;
  const agentId = Reflect.get(value, "agentId");
  const agentSlug = Reflect.get(value, "agentSlug");
  const name = Reflect.get(value, "name");
  return typeof agentId === "string"
    && typeof agentSlug === "string"
    && typeof name === "string"
    && agentId.trim().length > 0
    && agentSlug.trim().length > 0;
}

export function getInstalledDigitalEmployees(): InstalledDigitalEmployee[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isInstalledDigitalEmployee)
      .sort((a, b) => (b.lastSummonedAt ?? b.installedAt) - (a.lastSummonedAt ?? a.installedAt));
  } catch {
    return [];
  }
}

/** 简介是悬浮增强信息，持久化体积上限 300 字符。 */
const DESCRIPTION_MAX_LENGTH = 300;

function write(items: InstalledDigitalEmployee[]): void {
  const persist = (value: InstalledDigitalEmployee[]) => {
    localStorage.setItem(KEY, JSON.stringify(value));
    window.dispatchEvent(new CustomEvent(DIGITAL_EMPLOYEES_EVENT, { detail: value }));
  };
  try {
    persist(items);
  } catch {
    // 配额不足时去掉简介再写一次：员工登记本身不能因悬浮文案丢失。
    try {
      persist(items.map(({ description: _omit, ...item }) => item));
    } catch {
      /* ignore */
    }
  }
}

/** 记录/更新一个已组装员工（按 agentId 去重；保留已有的最近召唤时间与简介）。 */
export function upsertInstalledDigitalEmployee(
  item: Omit<InstalledDigitalEmployee, "installedAt"> & { installedAt?: number },
): void {
  const existing = getInstalledDigitalEmployees().find((entry) => entry.agentId === item.agentId);
  const lastSummonedAt = item.lastSummonedAt ?? existing?.lastSummonedAt;
  const { description: rawDescription, ...itemWithoutDescription } = item;
  const description = (rawDescription ?? existing?.description)?.trim().slice(0, DESCRIPTION_MAX_LENGTH);
  const next: InstalledDigitalEmployee = {
    ...itemWithoutDescription,
    installedAt: item.installedAt ?? existing?.installedAt ?? Date.now(),
    ...(lastSummonedAt ? { lastSummonedAt } : {}),
    ...(description ? { description } : {}),
  };
  const rest = getInstalledDigitalEmployees().filter((entry) => entry.agentId !== next.agentId);
  write([next, ...rest]);
}

/** 标记该员工最近被召唤进会话（面板「最近召唤」排序用）。 */
export function markDigitalEmployeeSummoned(agentId: string): void {
  const target = agentId.trim();
  if (!target) return;
  const items = getInstalledDigitalEmployees();
  const current = items.find((entry) => entry.agentId === target);
  if (!current) return;
  write([
    { ...current, lastSummonedAt: Date.now() },
    ...items.filter((entry) => entry.agentId !== target),
  ]);
}

/** 移除一个已组装员工（卸载后调用）。 */
export function removeInstalledDigitalEmployee(agentId: string): void {
  const target = agentId.trim();
  if (!target) return;
  write(getInstalledDigitalEmployees().filter((entry) => entry.agentId !== target));
}

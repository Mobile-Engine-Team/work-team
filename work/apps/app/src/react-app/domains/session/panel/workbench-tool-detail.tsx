/** @jsxImportSource react */
import * as React from "react";
import { WebsearchTool } from "@/components/tools/websearch";
import type { DynamicToolUIPart, ToolUIPart } from "ai";
import {
  Check,
  CheckCircle2,
  Circle,
  Clock3,
  Code,
  FileEdit,
  FilePenLine,
  FileText,
  FolderSearch,
  Globe,
  ListTodo,
  Loader2,
  Search,
  Sparkles,
  Terminal,
  Users,
  Wrench,
  X,
} from "lucide-react";

import {
  isBashToolPart,
  isCreateSubagentToolPart,
  isEditToolPart,
  isGlobToolPart,
  isGrepToolPart,
  isLspToolPart,
  isReadToolPart,
  isSkillToolPart,
  isTodoWriteToolPart,
  isWebFetchToolPart,
  isWebSearchToolPart,
  isWriteToolPart,
  type BashToolPart,
  type CreateSubagentToolPart,
  type EditToolPart,
  type GlobToolPart,
  type GrepToolPart,
  type LspToolPart,
  type ReadToolPart,
  type SkillToolPart,
  type TodoItem,
  type TodoWriteToolPart,
  type WebFetchToolPart,
  type WebSearchToolPart,
  type WriteToolPart,
} from "@/lib/build-in-tools";
import { cn } from "@/lib/utils";

import { PRODUCT_NAME } from "../../../shell/brand";
import { HTMLPreview } from "../artifacts/preview";

type AnyToolPart = ToolUIPart | DynamicToolUIPart;
type DetailStatus = "loading" | "done" | "error";

// 右栏「工作台」工具调用详情 —— 按 MasterGo「全部会话场景」重绘：
// Gray10 内容卡 + 双层彩色工具图标；标题与对话流卡片命名对齐。

export function detailStatus(part: AnyToolPart): DetailStatus {
  if (part.state === "output-available") return "done";
  if (part.state === "output-error") return "error";
  return "loading";
}

function partOutput(part: AnyToolPart): string {
  if (part.state === "output-available" && typeof part.output === "string") {
    return part.output;
  }
  return "";
}

// 通用渲染兜底：输出可能不是字符串（如 lsp 返回数组），序列化后展示。
function partOutputAny(part: AnyToolPart): string {
  if (part.state !== "output-available" || part.output === undefined || part.output === null) {
    return "";
  }
  if (typeof part.output === "string") return part.output;
  try {
    return JSON.stringify(part.output, null, 2);
  } catch {
    return String(part.output);
  }
}

function partError(part: AnyToolPart): string {
  if (part.state === "output-error") return part.errorText ?? "";
  return "";
}

function parseFilename(filePath: string | undefined): string {
  if (!filePath) return "文件";
  return filePath.replace(/\\/g, "/").split("/").pop() ?? filePath;
}

// OpenCode 的 read 输出常被包在 <content>…</content> 里（含 <type>/行号）。
// 取出正文以便直观展示读取结果。
function extractReadContent(output: string): string {
  const match = /<content>([\s\S]*?)<\/content>/.exec(output);
  return (match?.[1] ?? output).trim();
}

/**
 * MasterGo「全部会话场景」色板（与标题一一对应，勿混用）：
 * 修改=红 / 读取=绿 / 写入·技能=紫 / 联网搜索=红 / 匹配·搜索·助手=蓝 /
 * 执行·通用=橙 / 抓取网页=黄 / lsp=绿
 */
type ToolAccent = "red" | "green" | "blue" | "purple" | "orange" | "yellow" | "neutral";

const TOOL_ACCENT_STYLE: Record<ToolAccent, { blob: string; tile: string }> = {
  red: {
    blob: "linear-gradient(236deg, #FF747C 32%, #FF1987 148%)",
    tile: "rgba(255, 116, 124, 0.32)",
  },
  green: {
    blob: "linear-gradient(225deg, #98E35C 0%, rgba(44, 204, 166, 0.93) 110%)",
    tile: "rgba(152, 227, 92, 0.32)",
  },
  blue: {
    blob: "linear-gradient(224deg, #39C2FD 0%, #4791FF 124%)",
    tile: "rgba(57, 194, 253, 0.32)",
  },
  purple: {
    blob: "linear-gradient(225deg, #DD94FF 0%, #A066FF 117%)",
    tile: "rgba(221, 148, 255, 0.32)",
  },
  orange: {
    blob: "linear-gradient(227deg, #FF9D8F 0%, #F25C2C 122%)",
    tile: "rgba(255, 157, 143, 0.32)",
  },
  yellow: {
    blob: "linear-gradient(220deg, #FFD953 0%, #F5A23F 101%)",
    tile: "rgba(255, 217, 83, 0.32)",
  },
  neutral: {
    blob: "linear-gradient(180deg, #CAD0D6 0%, #AAAEB2 100%)",
    tile: "rgba(170, 174, 178, 0.28)",
  },
};

export function StatusIndicator({ status }: { status: DetailStatus }) {
  if (status === "loading") return <Loader2 className="size-4 shrink-0 animate-spin text-[var(--mw-brand)]" />;
  if (status === "error") return <X className="size-4 shrink-0 text-[var(--mw-error)]" />;
  return <Check className="size-4 shrink-0 text-[var(--mw-success)]" />;
}

function ToolAccentIcon({
  accent,
  children,
}: {
  accent: ToolAccent;
  children: React.ReactNode;
}) {
  const style = TOOL_ACCENT_STYLE[accent];
  return (
    <span className="relative inline-block size-[18px] shrink-0" aria-hidden>
      <span
        className="absolute top-0 right-0 size-[14px] rounded-[4px]"
        style={{ background: style.blob }}
      />
      <span
        className="absolute bottom-0 left-0 flex size-[13px] items-center justify-center rounded-[3.5px] text-white backdrop-blur-[5px]"
        style={{ background: style.tile }}
      >
        {children}
      </span>
    </span>
  );
}

function toolIcon(accent: ToolAccent, glyph: React.ReactNode) {
  return <ToolAccentIcon accent={accent}>{glyph}</ToolAccentIcon>;
}

const glyphClass = "size-2.5";
const glyphStroke = 2.5;

// 工具名称 / 图标统一在此解析，供右栏「返回条」整合展示。
// 标题与 MasterGo「全部会话场景」一致：仅读取 / 修改带具体文件名，其余用场景固定文案。
export function toolDetailMeta(part: AnyToolPart): {
  icon: React.ReactNode;
  title: string;
  accent: ToolAccent;
} {
  if (isTodoWriteToolPart(part)) {
    return {
      accent: "yellow",
      icon: toolIcon("yellow", <ListTodo className={glyphClass} strokeWidth={glyphStroke} />),
      title: "编写待办清单",
    };
  }
  if (isReadToolPart(part)) {
    return {
      accent: "green",
      icon: toolIcon("green", <FileText className={glyphClass} strokeWidth={glyphStroke} />),
      title: `读取 ${parseFilename(part.input.filePath)}`,
    };
  }
  if (isWriteToolPart(part)) {
    return {
      accent: "purple",
      icon: toolIcon("purple", <FilePenLine className={glyphClass} strokeWidth={glyphStroke} />),
      title: "写入文件",
    };
  }
  if (isEditToolPart(part)) {
    return {
      accent: "red",
      icon: toolIcon("red", <FileEdit className={glyphClass} strokeWidth={glyphStroke} />),
      title: `修改 ${parseFilename(part.input.filePath)}`,
    };
  }
  if (isBashToolPart(part)) {
    return {
      accent: "orange",
      icon: toolIcon("orange", <Terminal className={glyphClass} strokeWidth={glyphStroke} />),
      title: "执行命令",
    };
  }
  if (isGrepToolPart(part)) {
    return {
      accent: "blue",
      icon: toolIcon("blue", <Search className={glyphClass} strokeWidth={glyphStroke} />),
      title: "搜索内容",
    };
  }
  if (isGlobToolPart(part)) {
    return {
      accent: "blue",
      icon: toolIcon("blue", <FolderSearch className={glyphClass} strokeWidth={glyphStroke} />),
      title: "匹配文件",
    };
  }
  if (isWebFetchToolPart(part)) {
    return {
      accent: "yellow",
      icon: toolIcon("yellow", <Globe className={glyphClass} strokeWidth={glyphStroke} />),
      title: "抓取网页",
    };
  }
  if (isWebSearchToolPart(part)) {
    return {
      accent: "red",
      icon: toolIcon("red", <Search className={glyphClass} strokeWidth={glyphStroke} />),
      title: "联网搜索",
    };
  }
  if (isCreateSubagentToolPart(part)) {
    return {
      accent: "blue",
      icon: toolIcon("blue", <Users className={glyphClass} strokeWidth={glyphStroke} />),
      title: "创建专家",
    };
  }
  if (isSkillToolPart(part)) {
    return {
      accent: "purple",
      icon: toolIcon("purple", <Sparkles className={glyphClass} strokeWidth={glyphStroke} />),
      title: "加载技能",
    };
  }
  if (isLspToolPart(part)) {
    return {
      accent: "green",
      icon: toolIcon("green", <Code className={glyphClass} strokeWidth={glyphStroke} />),
      title: "lsp分析",
    };
  }
  return {
    accent: "orange",
    icon: toolIcon("orange", <Wrench className={glyphClass} strokeWidth={glyphStroke} />),
    title: "通用工具",
  };
}

// 仅作内容布局容器：标题 / 图标 / 状态已上移到「返回条」整合显示。
function DetailShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">{children}</div>
    </div>
  );
}

/** MasterGo Gray10 内容卡：12px 灰标签 + 分隔线 + 14px 正文。 */
function DetailCard({
  label,
  children,
  className,
  bodyClassName,
}: {
  label?: string;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-[8px] bg-[var(--mw-gray-10)]",
        className,
      )}
    >
      {label ? (
        <>
          <div className="shrink-0 px-4 pt-3 pb-2.5 text-[12px] leading-5 text-[var(--mw-gray-4)]">
            {label}
          </div>
          <div className="h-px shrink-0 bg-[var(--mw-gray-8)]" />
        </>
      ) : null}
      <div
        className={cn(
          "min-h-0 px-4 py-4 text-[14px] leading-[22px] text-[var(--mw-gray-1)]",
          bodyClassName,
        )}
      >
        {children}
      </div>
    </div>
  );
}

function PathBox({ label, value }: { label: string; value: string }) {
  return (
    <DetailCard label={label} className="shrink-0">
      <div className="break-all">{value || "（空）"}</div>
    </DetailCard>
  );
}

function CodeBox({
  label,
  children,
  tone = "default",
  className,
}: {
  label?: string;
  children: React.ReactNode;
  tone?: "default" | "add" | "remove";
  className?: string;
}) {
  const toneClass =
    tone === "add"
      ? "bg-[var(--mw-success-surface)]"
      : tone === "remove"
        ? "bg-[var(--mw-error-surface)]"
        : "bg-[var(--mw-gray-10)]";
  const textClass =
    tone === "add"
      ? "text-[var(--mw-success)]"
      : tone === "remove"
        ? "text-[var(--mw-error)]"
        : "text-[var(--mw-gray-1)]";
  const labelClass =
    tone === "add"
      ? "text-[var(--mw-success)]"
      : tone === "remove"
        ? "text-[var(--mw-error)]"
        : "text-[var(--mw-gray-4)]";

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden rounded-[8px]", toneClass, className)}>
      {label ? (
        <>
          <div className={cn("shrink-0 px-4 pt-3 pb-2.5 text-[12px] leading-5", labelClass)}>
            {label}
          </div>
          <div className="h-px shrink-0 bg-[var(--mw-gray-8)]" />
        </>
      ) : null}
      <pre
        className={cn(
          "min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words px-4 py-4 font-mono text-[14px] leading-[22px]",
          textClass,
        )}
      >
        {children}
      </pre>
    </div>
  );
}

function ErrorBox({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div className="shrink-0 rounded-[8px] bg-[var(--mw-error-surface)] px-4 py-3 text-[14px] leading-[22px] text-[var(--mw-error)]">
      {text}
    </div>
  );
}

function ReadDetail({ part }: { part: ReadToolPart }) {
  const status = detailStatus(part);
  const content = extractReadContent(partOutput(part));
  // MasterGo「读取文件」：单卡展示读取结果（设计稿「路径」为组件占位，产品文案为「读取结果」）。
  return (
    <DetailShell>
      <CodeBox label="读取结果">
        {status === "loading" ? "正在读取…" : content || "（空内容）"}
      </CodeBox>
      <ErrorBox text={partError(part)} />
    </DetailShell>
  );
}

function isHtmlFilePath(filePath: string | undefined): boolean {
  if (!filePath) return false;
  return /\.(html|htm)$/i.test(filePath);
}

function WriteDetail({ part }: { part: WriteToolPart }) {
  const filePath = part.input.filePath ?? "";
  const content = part.input.content ?? "";
  const status = detailStatus(part);
  // MasterGo「写入文件」：输入 = 源码，输出 = 预览/写入结果。

  if (isHtmlFilePath(filePath) && content.trim()) {
    return (
      <DetailShell>
        <CodeBox label="输入" className="shrink-0 flex-none max-h-[40%]">
          {content}
        </CodeBox>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[8px] bg-[var(--mw-gray-10)]">
          <div className="shrink-0 px-4 pt-3 pb-2.5 text-[12px] leading-5 text-[var(--mw-gray-4)]">
            输出
          </div>
          <div className="h-px shrink-0 bg-[var(--mw-gray-8)]" />
          <div className="min-h-0 flex-1 overflow-hidden bg-[var(--mw-surface)]">
            <HTMLPreview type="text" title={parseFilename(filePath)} content={content} />
          </div>
        </div>
        <ErrorBox text={partError(part)} />
      </DetailShell>
    );
  }

  return (
    <DetailShell>
      <CodeBox label="输入">{content || "（空内容）"}</CodeBox>
      <CodeBox label="输出">
        {status === "loading"
          ? "正在写入…"
          : partOutput(part) || (status === "done" ? "写入完成" : "（无输出）")}
      </CodeBox>
      <ErrorBox text={partError(part)} />
    </DetailShell>
  );
}

function EditDetail({ part }: { part: EditToolPart }) {
  return (
    <DetailShell>
      <PathBox label="路径" value={part.input.filePath} />
      <CodeBox label="修改前" tone="remove" className="min-h-[120px] flex-none">
        {part.input.oldString || "（空）"}
      </CodeBox>
      <CodeBox label="修改后" tone="add" className="min-h-[120px] flex-none">
        {part.input.newString || "（空）"}
      </CodeBox>
      <ErrorBox text={partError(part)} />
    </DetailShell>
  );
}

function BashDetail({ part }: { part: BashToolPart }) {
  const status = detailStatus(part);
  return (
    <DetailShell>
      <DetailCard label="命令" className="shrink-0">
        <div className="break-all font-mono">
          {part.input.command || "（空命令）"}
        </div>
      </DetailCard>
      <CodeBox label="输出">
        {status === "loading" ? "正在执行…" : partOutput(part) || "（无输出）"}
      </CodeBox>
      <ErrorBox text={partError(part)} />
    </DetailShell>
  );
}

function SkillDetail({ part }: { part: SkillToolPart }) {
  const status = detailStatus(part);
  const input = part.input;
  // MasterGo「加载技能」：输入 / 输出；输入内容与原先通用详情一致（完整 input JSON）。
  return (
    <DetailShell>
      {input !== undefined && input !== null ? (
        <CodeBox label="输入">{JSON.stringify(input, null, 2)}</CodeBox>
      ) : null}
      <CodeBox label="输出">
        {status === "loading" ? "正在加载…" : partOutput(part) || "（无输出）"}
      </CodeBox>
      <ErrorBox text={partError(part)} />
    </DetailShell>
  );
}

function LspDetail({ part }: { part: LspToolPart }) {
  const status = detailStatus(part);
  const operation = part.input?.operation;
  const filePath = part.input?.filePath?.trim();
  const inputBody = [operation, filePath].filter(Boolean).join("\n") || "（空）";
  // MasterGo「lsp分析」：输入 / 输出。
  return (
    <DetailShell>
      <CodeBox label="输入">{inputBody}</CodeBox>
      <CodeBox label="输出">
        {status === "loading" ? "正在分析…" : partOutputAny(part) || "（无输出）"}
      </CodeBox>
      <ErrorBox text={partError(part)} />
    </DetailShell>
  );
}

function SearchDetail({ part, kind }: { part: GrepToolPart | GlobToolPart; kind: "grep" | "glob" }) {
  const status = detailStatus(part);
  const patternBlock = part.input.path
    ? `${part.input.pattern || "（空）"}\n范围：${part.input.path}`
    : (part.input.pattern || "（空）");
  return (
    <DetailShell>
      <DetailCard label={kind === "grep" ? "搜索关键词" : "匹配模式"} className="shrink-0">
        <div className="whitespace-pre-wrap break-all">{patternBlock}</div>
      </DetailCard>
      <CodeBox label="结果">
        {status === "loading" ? "正在搜索…" : partOutput(part) || "（无结果）"}
      </CodeBox>
      <ErrorBox text={partError(part)} />
    </DetailShell>
  );
}

function WebfetchDetail({ part }: { part: WebFetchToolPart }) {
  const status = detailStatus(part);
  return (
    <DetailShell>
      <DetailCard label="链接" className="shrink-0">
        <a
          href={part.input.url}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all text-[var(--mw-brand)] underline"
        >
          {part.input.url}
        </a>
      </DetailCard>
      <CodeBox label="内容">
        {status === "loading" ? "正在抓取…" : partOutput(part) || "（无内容）"}
      </CodeBox>
      <ErrorBox text={partError(part)} />
    </DetailShell>
  );
}

function WebsearchDetail({ part }: { part: WebSearchToolPart }) {
  const status = detailStatus(part);
  if (status !== "loading") return <DetailShell><WebsearchTool part={part} /></DetailShell>;
  return (
    <DetailShell>
      <DetailCard label="搜索关键词" className="shrink-0">
        <div className="break-words">{part.input.query || "（空）"}</div>
      </DetailCard>
      <CodeBox label="结果">
        {status === "loading" ? "正在搜索…" : partOutput(part) || "（无结果）"}
      </CodeBox>
      <ErrorBox text={partError(part)} />
    </DetailShell>
  );
}

const TODO_BADGE: Record<string, string> = {
  completed: "bg-[var(--mw-success-surface)] text-[var(--mw-success)]",
  in_progress: "bg-[var(--mw-brand-bg)] text-[var(--mw-brand)]",
  pending: "bg-[var(--mw-gray-9)] text-[var(--mw-gray-3)]",
};

const TODO_LABEL: Record<string, string> = {
  completed: "已完成",
  in_progress: "进行中",
  pending: "待办",
};

function TodoStatusIcon({ status }: { status: string }) {
  if (status === "completed") return <CheckCircle2 className="size-4 shrink-0 text-[var(--mw-success)]" />;
  if (status === "in_progress") return <Clock3 className="size-4 shrink-0 text-[var(--mw-brand)]" />;
  return <Circle className="size-4 shrink-0 text-[var(--mw-gray-4)]" />;
}

function TodoWriteDetail({ part }: { part: TodoWriteToolPart }) {
  const todos: TodoItem[] = part.input.todos ?? [];
  const counts = {
    pending: todos.filter((todo) => todo.status === "pending").length,
    in_progress: todos.filter((todo) => todo.status === "in_progress").length,
    completed: todos.filter((todo) => todo.status === "completed").length,
  };
  return (
    <DetailShell>
      <div className="flex shrink-0 flex-wrap gap-2">
        <span className="inline-flex h-[26px] items-center gap-1 rounded-full bg-[var(--mw-gray-9)] px-2 text-[12px] leading-5 text-[#87A0CF]">
          <Circle className="size-3" />
          待办 {counts.pending}
        </span>
        <span className="inline-flex h-[26px] items-center gap-1 rounded-full bg-[var(--mw-brand-bg)] px-2 text-[12px] leading-5 text-[var(--mw-brand)]">
          <Clock3 className="size-3" />
          进行中 {counts.in_progress}
        </span>
        <span className="inline-flex h-[26px] items-center gap-1 rounded-full bg-[#ECFCF4] px-2 text-[12px] leading-5 text-[#22CE76] dark:bg-[var(--mw-success-surface)]">
          <CheckCircle2 className="size-3" />
          已完成 {counts.completed}
        </span>
      </div>
      {todos.length === 0 ? (
        <DetailCard>
          <span className="text-[var(--mw-gray-4)]">暂无待办事项</span>
        </DetailCard>
      ) : (
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
          {todos.map((todo, index) => (
            <div
              key={`${todo.content}-${index}`}
              className="flex items-start gap-2 rounded-[8px] bg-[var(--mw-gray-10)] px-3 py-3"
            >
              <TodoStatusIcon status={todo.status} />
              <div className="min-w-0 flex-1">
                <div className="break-words text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
                  {todo.content}
                </div>
                <span
                  className={cn(
                    "mt-2 inline-block h-[22px] rounded-[4px] px-1 text-[12px] leading-[20px]",
                    TODO_BADGE[todo.status] ?? TODO_BADGE.pending,
                  )}
                >
                  {TODO_LABEL[todo.status] ?? "待办"}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
      <ErrorBox text={partError(part)} />
    </DetailShell>
  );
}

// 子智能体头像沿用 /sub_agent_img/avatar-N.jpg（22 张），按 id/name 稳定哈希取一张，
// 保证同一助手每次渲染拿到同一头像。BASE_URL 兼容打包后的 Electron（file://）。
const SUBAGENT_AVATAR_COUNT = 22;
const SUBAGENT_ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

function subagentAvatarForKey(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return `${SUBAGENT_ASSET_BASE}sub_agent_img/avatar-${(hash % SUBAGENT_AVATAR_COUNT) + 1}.jpg`;
}

function trimmedOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
}

// create_subagent —— MasterGo「创建专家」：Gray10 卡 + 白底名片。
function CreateSubagentDetail({ part }: { part: CreateSubagentToolPart }) {
  const input = part.input ?? {};
  const name = trimmedOr(input.name, "未命名助手");
  const role = trimmedOr(input.role, "角色待定义");
  const motto = trimmedOr(input.motto, "等待分配任务");
  const avatar = subagentAvatarForKey(trimmedOr(input.id, name));

  return (
    <DetailShell>
      <DetailCard label="智能体集群 · 创建专家" className="min-h-0 flex-1" bodyClassName="flex justify-center py-4">
        <div className="w-full max-w-[220px] overflow-hidden rounded-[8px] bg-[var(--mw-surface)] shadow-[0px_4px_10px_0px_rgba(96,142,185,0.08)]">
          <div
            className="px-3 py-1.5 text-[14px] font-medium tracking-wide text-white"
            style={{ background: "var(--mw-gradient)" }}
          >
            {name}
          </div>
          <div className="flex justify-center px-4 pt-4">
            <img src={avatar} alt="" className="size-[120px] rounded-[8px] object-cover" />
          </div>
          <div className="space-y-2 px-4 py-3">
            <div className="text-[16px] leading-tight font-medium text-[var(--mw-gray-1)]">{role}</div>
            <div className="text-[13px] leading-5 text-[var(--mw-gray-3)]">{motto}</div>
            <div className="h-px bg-[var(--mw-gray-8)]" />
            <div className="flex items-center justify-between gap-2">
              <div className="truncate text-[14px] font-medium text-[var(--mw-brand)]">{PRODUCT_NAME}</div>
              <span className="shrink-0 rounded-full bg-[var(--mw-brand-bg)] px-2 py-0.5 text-[10px] text-[var(--mw-brand)]">
                角色说明
              </span>
            </div>
          </div>
        </div>
      </DetailCard>
      <ErrorBox text={partError(part)} />
    </DetailShell>
  );
}

function GenericDetail({ part }: { part: AnyToolPart }) {
  const input = part.input;
  const output = partOutputAny(part);
  return (
    <DetailShell>
      {input !== undefined && input !== null ? (
        <CodeBox label="输入">{JSON.stringify(input, null, 2)}</CodeBox>
      ) : null}
      {output ? <CodeBox label="输出">{output}</CodeBox> : null}
      <ErrorBox text={partError(part)} />
    </DetailShell>
  );
}

export function WorkbenchToolDetail({ part }: { part: AnyToolPart }) {
  if (isTodoWriteToolPart(part)) return <TodoWriteDetail part={part} />;
  if (isReadToolPart(part)) return <ReadDetail part={part} />;
  if (isWriteToolPart(part)) return <WriteDetail part={part} />;
  if (isEditToolPart(part)) return <EditDetail part={part} />;
  if (isBashToolPart(part)) return <BashDetail part={part} />;
  if (isGrepToolPart(part)) return <SearchDetail part={part} kind="grep" />;
  if (isGlobToolPart(part)) return <SearchDetail part={part} kind="glob" />;
  if (isWebFetchToolPart(part)) return <WebfetchDetail part={part} />;
  if (isWebSearchToolPart(part)) return <WebsearchDetail part={part} />;
  if (isCreateSubagentToolPart(part)) return <CreateSubagentDetail part={part} />;
  if (isSkillToolPart(part)) return <SkillDetail part={part} />;
  if (isLspToolPart(part)) return <LspDetail part={part} />;
  return <GenericDetail part={part} />;
}

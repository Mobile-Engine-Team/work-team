/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useState } from "react";

import { Check, ChevronDown, ChevronRight, CircleAlert, X } from "lucide-react";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import addIcon from "../../assets/add-icon.png";
import clearIcon from "../../assets/clear-icon.png";
import closeIcon from "../../assets/icon-close.png";
import deleteActiveIcon from "../../assets/delete-active-icon.png";
import deleteIcon from "../../assets/delete-icon.png";
import drawerIcon from "../../assets/drawer-icon.png";
import emptyIcon from "../../assets/empty-icon.png";
import peopleIcon from "../../assets/people-icon.png";
import settingIcon from "../../assets/setting-icon.png";
import exampleIcon from "../../assets/example-icon.png";

import { ExampleDialog } from "./example-dialog";
import { KnowledgeDialog, type KnowledgeItem } from "./knowledge-dialog";
import { McpDialog, type McpItem } from "./mcp-dialog";
import { PublishDialog } from "./publish-dialog";
import { EllipsisTooltip, SkillNameWithTooltip, toSkillItem, WorkSkillDialog, type SkillApiRecord, type SkillItem } from "./work-skill-dialog";

import { ConfirmDialog } from "../../components/confirm-dialog";
import { toast } from "@/components/ui/sonner";
import {
  getAreaListApi,
  queryEmployee,
  queryEmployeeSkill,
  queryPosition,
  saveEmployee,
} from "../../staff-api";
import { TruncationTooltip } from "@/components/ui/truncation-tooltip";

/** 从错误对象中提取可展示的文案，缺失 message 时回退为「请求失败」。 */
function toErrorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "请求失败";
}

/**
 * TODO(employee4.0): 知识库 / MCP 步骤死代码保留说明
 *
 * 文件下方 `EmployeeKnowledgeStep` 与 `EmployeeMcpStep` 两个函数定义当前未被任何渲染点引用，
 * 相关步骤在 `EMPLOYEE_CREATE_STEPS` 与步骤渲染处均以注释方式隐藏（约 300 行死代码）。
 *
 * 保留原因：知识库、MCP 功能联调尚未完成（接口 / 样式 / 业务字段待对齐），后续版本需要恢复为
 * 完整的「身份 → 工作技能 → 知识库 → MCP」四步创建流程。
 *
 * 恢复步骤（功能确认后）：
 *   1) 取消下方 `EMPLOYEE_CREATE_STEPS` 的注释，恢复四步定义
 *   2) 取消步骤渲染处 `{activeStep === 2 && <EmployeeKnowledgeStep />}` 的注释
 *   3) 取消 `{activeStep === 3 && <EmployeeMcpStep />}` 的注释
 *   4) 同步评估底部步骤进度点是否一并恢复
 *
 * 移除条件：决定不再恢复为四步流程时，直接删除 `EmployeeKnowledgeStep` 与 `EmployeeMcpStep`
 * 整段函数定义与本 TODO 块。
 */
// TODO(employee4.0): 知识库、MCP 两个步骤暂时隐藏，功能确认后恢复
// export const EMPLOYEE_CREATE_STEPS = ["专家身份", "工作技能", "知识库", "MCP"] as const;
export const EMPLOYEE_CREATE_STEPS = ["专家身份", "工作技能"] as const;

const IDENTITY_FORM_LABEL_CLASS =
  "text-[14px] font-normal text-[#121314] dark:text-[#F9FAFC]";

function FormField({
  label,
  labelSuffix,
  action,
  error,
  children,
}: {
  label: string;
  /** 标题后缀（如“（最多3个）”），弱化样式。 */
  labelSuffix?: React.ReactNode;
  action?: React.ReactNode;
  /** 校验失败提示，显示在表单项下方。 */
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className={IDENTITY_FORM_LABEL_CLASS}>
          <span className="mr-1 text-[#FF4D4F]">*</span>
          {label}
          {labelSuffix}
        </span>
        {action}
      </div>
      {children}
      {error && <p className="text-[12px] font-normal text-[#FF4D4F]">{error}</p>}
    </div>
  );
}

/** 所属领域选项。 */
interface EmployeeDomain {
  businessTypeId: number;
  businessTypeName: string;
}

/** getAreaListApi 返回的领域节点（树形结构，仅 parentId 为 "0" 的顶层节点作为领域选项）。 */
interface AreaListNode {
  id: string;
  parentId: string;
  domainName: string;
  choice: boolean;
  children?: AreaListNode[];
}

/** 将接口返回的领域树解析为领域选项（仅取 parentId 为 "0" 的顶层节点）。 */
function toEmployeeDomains(data: AreaListNode[] | null | undefined): EmployeeDomain[] {
  if (!data) return [];
  return data
    .filter((node) => node.parentId === "0")
    .map((node) => ({
      businessTypeId: Number(node.id),
      businessTypeName: node.domainName,
    }));
}

const FORM_SCROLL_CLASS =
  "overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

const FORM_INPUT_CLASS =
  "h-[36px] rounded-[4px] border border-[#E7EBF0] bg-[#FFFFFF] p-2 text-[14px] font-normal text-[#383C40] [&::placeholder]:text-[14px] [&::placeholder]:font-normal [&::placeholder]:text-[#AAAEB2] shadow-none focus-visible:ring-0 focus-visible:border-[#1890FF] dark:border-[#4B4C50] dark:bg-[#2f3034] dark:text-[#F9FAFC] dark:[&::placeholder]:text-[#7C8085] dark:focus-visible:border-[#1890FF]";

/** 校验失败时输入组件的红色边框（与 FormField 表单下方红字同色 #FF4D4F）。 */
const FORM_ERROR_BORDER_CLASS =
  "border-[#FF4D4F] focus-visible:border-[#FF4D4F] dark:border-[#FF4D4F] dark:focus-visible:border-[#FF4D4F]";

const TEXTAREA_MAX_LENGTH = 200;
/** 人设与规则字数上限。 */
const SYSTEM_PROMPT_MAX_LENGTH = 3000;
/** 专家名称字数上限（名称输入框右侧的 0/30 计数与此联动）。 */
const EMPLOYEE_NAME_MAX_LENGTH = 30;
/** 常用示例最多条数（标题提示“（最多3个）”与此联动）。 */
const COMMON_EXAMPLES_MAX = 3;

const FORM_TEXTAREA_CLASS =
  "h-[152px] resize-none rounded-[4px] border border-[#E7EBF0] bg-[#FFFFFF] p-2 text-[14px] font-normal text-[#383C40] [&::placeholder]:text-[14px] [&::placeholder]:font-normal [&::placeholder]:text-[#AAAEB2] shadow-none focus-visible:ring-0 focus-visible:border-[#1890FF] dark:border-[#4B4C50] dark:bg-[#2f3034] dark:text-[#F9FAFC] dark:[&::placeholder]:text-[#7C8085] dark:focus-visible:border-[#1890FF]";

/** 带字数上限与字数统计的表单 textarea。 */
function FormTextarea({
  value,
  onChange,
  placeholder,
  maxLength = TEXTAREA_MAX_LENGTH,
  invalid = false,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** 字数上限（默认 200）。 */
  maxLength?: number;
  /** 校验失败时边框变红。 */
  invalid?: boolean;
}) {
  return (
    <div className="relative">
      <Textarea
        spellCheck={false}
        className={cn(FORM_TEXTAREA_CLASS, invalid && FORM_ERROR_BORDER_CLASS)}
        value={value}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
      <span className="absolute bottom-2 right-3 text-[12px] font-normal text-[#AAAEB2]">
        {value.length}/{maxLength}
      </span>
    </div>
  );
}

/** 级联选择器的选项（叶子可选，中间层仅展开下级）。 */
interface PostOption {
  /** 岗位 id：一级选项为 firstPostId，其子级为 secondPostId。 */
  id: number | string;
  label: string;
  children?: PostOption[];
}

/** queryPosition 接口返回的岗位节点。 */
interface PositionNode {
  id: number | string;
  postName: string;
  children?: PositionNode[];
}

/** 将接口返回的岗位树映射为级联选项（children 为空数组时按叶子处理）。 */
function toPostOptions(nodes: PositionNode[]): PostOption[] {
  return nodes.map((node) => ({
    id: node.id,
    label: node.postName,
    children: node.children?.length ? toPostOptions(node.children) : undefined,
  }));
}

/** 岗位级联选中值：一级/二级岗位 id 与展示文本（"一级 / 二级"）。 */
interface PostSelection {
  firstPostId: number | string;
  secondPostId: number | string | null;
  firstPostName: string;
  secondPostName: string | null;
  label: string;
}

/** 所属岗位级联选择器：逐级展开层级数据，选中叶子节点回填完整路径与岗位 id。 */
function PostCascader({
  options,
  value,
  onChange,
  invalid = false,
}: {
  options: PostOption[];
  value: PostSelection | null;
  onChange: (value: PostSelection) => void;
  /** 校验失败时边框变红。 */
  invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // 记录每一级当前高亮的选项，用于渲染下级列表
  const [activePath, setActivePath] = useState<PostOption[]>([]);

  const levels: PostOption[][] = [options];
  for (const option of activePath) {
    if (!option.children) break;
    levels.push(option.children);
  }

  const selectLeaf = (path: PostOption[]) => {
    onChange({
      firstPostId: path[0].id,
      secondPostId: path.length > 1 ? path[1].id : null,
      firstPostName: path[0].label,
      secondPostName: path.length > 1 ? path[1].label : null,
      label: path.map((option) => option.label).join(" / "),
    });
    setOpen(false);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setActivePath([]);
    } else if (value) {
      // 打开时根据已选值恢复展开路径，使已选岗位在两级列表中均高亮
      const path: PostOption[] = [];
      const first = options.find((o) => o.id === value.firstPostId);
      if (first) {
        path.push(first);
        if (value.secondPostId && first.children) {
          const second = first.children.find((c) => c.id === value.secondPostId);
          if (second) path.push(second);
        }
      }
      setActivePath(path);
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        className={cn(
          FORM_INPUT_CLASS,
          invalid && FORM_ERROR_BORDER_CLASS,
          "flex w-full cursor-pointer items-center justify-between gap-2 text-start outline-none data-[popup-open]:border-[#1890FF]",
          !value && "text-[#AAAEB2] dark:text-[#7C8085]",
        )}
      >
        <span className="truncate">{value?.label ?? "请选择岗位"}</span>
        <ChevronDown className="size-4 shrink-0 text-[var(--mw-gray-4)]" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto flex-row gap-0 rounded-[4px] border border-[#E7EBF0] bg-[#FFFFFF] p-1 shadow-none ring-0 dark:border-[#4B4C50] dark:bg-[#2f3034]"
      >
        {levels.map((options, level) => (
          <div
            key={level}
            className="flex max-h-64 w-44 flex-col overflow-y-auto p-1 [&:not(:last-child)]:border-r [&:not(:last-child)]:border-[#EFF3F8] dark:[&:not(:last-child)]:border-[#4B4C50]"
          >
            {options.map((option) => {
              const isLeaf = !option.children;
              const isActive = activePath[level] === option;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => {
                    if (isLeaf) {
                      selectLeaf([...activePath.slice(0, level), option]);
                      return;
                    }
                    // 展开下级：截断本级之后的选择，再记录本级
                    setActivePath([...activePath.slice(0, level), option]);
                  }}
                  className={cn(
                    "flex h-8 shrink-0 items-center rounded-[4px] px-3 text-start text-[14px] font-normal transition-colors",
                    isActive
                      ? "bg-[#E5F3FF] text-[#1890FF] dark:bg-[#2C4056]"
                      : "text-[#383C40] hover:bg-[var(--mw-hover)] dark:text-[var(--mw-work-input-body-text)]",
                  )}
                >
                  <span className="flex-1 truncate">{option.label}</span>
                  {!isLeaf && <ChevronRight className="size-3.5 shrink-0 opacity-60" />}
                </button>
              );
            })}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function ClearableInput({
  className,
  value,
  onChange,
  placeholder,
  maxLength,
  invalid = false,
}: {
  className?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** 传入后限制字数并在输入框最右侧显示 N/M 计数。 */
  maxLength?: number;
  /** 校验失败时边框变红。 */
  invalid?: boolean;
}) {
  const showCount = maxLength !== undefined;
  return (
    <div className={cn("relative", className)}>
      <Input
        spellCheck={false}
        className={cn(
          FORM_INPUT_CLASS,
          invalid && FORM_ERROR_BORDER_CLASS,
          value && "pr-8",
          showCount && "pr-12",
        )}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        maxLength={maxLength}
      />
      {value && (
        <button
          type="button"
          aria-label="清除"
          onClick={() => onChange("")}
          className={cn(
            "absolute inset-y-0 right-2 flex items-center text-[var(--mw-gray-4)] transition-colors hover:text-[var(--mw-gray-2)]",
            showCount && "right-11",
          )}
        >
          <X className="size-4" />
        </button>
      )}
      {showCount && (
        <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-[12px] font-normal text-[#AAAEB2]">
          {value.length}/{maxLength}
        </span>
      )}
    </div>
  );
}

// 常用示例校验：存在非空行即视为无效（空行不允许提交/进入下一步）。

/** 常用示例条目：稳定 id 用于 React key 与校验红框归属追踪，value 为输入内容。 */
interface IdentityFormExample {
  id: string;
  value: string;
}

/** 为常用示例生成稳定 id（模块级计数器递增，跨抽屉开闭保持唯一）。 */
let nextIdentityFormExampleId = 0;
function genIdentityFormExampleId(): string {
  return `example-${++nextIdentityFormExampleId}`;
}

/** 专家身份步骤表单状态（由 EmployeeCreateDrawer 持有，保存时用于组装创建入参）。 */
interface EmployeeIdentityFormState {
  agentName: string;
  post: PostSelection | null;
  domain: EmployeeDomain | null;
  agentDescription: string;
  systemPrompt: string;
  useExample: IdentityFormExample[];
}

/** 构造一个全新的空身份表单（每次调用生成新的初始示例 id）。 */
function getEmptyIdentityForm(): EmployeeIdentityFormState {
  return {
    agentName: "",
    post: null,
    domain: null,
    agentDescription: "",
    systemPrompt: "",
    useExample: [{ id: genIdentityFormExampleId(), value: "" }],
  };
}

/** 专家身份表单是否通过必填校验。 */
function isIdentityFormValid(form: EmployeeIdentityFormState): boolean {
  return (
    form.agentName.trim() !== "" &&
    form.post !== null &&
    form.domain !== null &&
    form.agentDescription.trim() !== "" &&
    form.systemPrompt.trim() !== "" &&
    form.useExample.length > 0 &&
    !form.useExample.some((example) => !example.value.trim())
  );
}

/** 创建专家接口入参。 */
interface EmployeeCreateParams {
  /** 新建为 null。 */
  agentId: number | string | null;
  /** 新建固定 1。 */
  agentType: number;
  agentName: string;
  businessTypeId: number;
  businessTypeName: string;
  firstPostId: number;
  secondPostId: number | null;
  /** 一级岗位名称。 */
  firstPostName: string;
  /** 二级岗位名称，无二级岗位时为 null。 */
  secondPostName: string | null;
  agentDescription: string;
  systemPrompt: string;
  /** 使用示例，字符串数组。 */
  useExample: string[];
}

/** 工作技能入参：技能 id + 名称 + 版本号。 */
interface AgentSkillParams {
  skillId: string;
  skillName: string;
  versionNo: string;
}

/** 保存专家提交入参：身份表单 + 工作技能。 */
interface EmployeeCreateSubmitParams extends EmployeeCreateParams {
  agentSkills: AgentSkillParams[];
}

/** queryEmployee 接口返回的详情数据（编辑模式回显表单使用）。 */
interface EmployeeDetail {
  agentId: number | string;
  agentName: string;
  businessTypeId: number;
  businessTypeName: string;
  firstPostId: number;
  secondPostId: number | null;
  agentDescription: string;
  systemPrompt: string;
  useExample: string[];
  agentSkills?: Array<{
    skillId: number | string;
    skillName?: string;
    skillDesc?: string;
    versionNo?: string;
    createUserName?: string;
  }>;
}

/** 在岗位树中根据 firstPostId/secondPostId 查找并构造 PostSelection；找不到时返回 null。 */
function findPostById(
  options: PostOption[],
  firstPostId: number,
  secondPostId: number | null,
): PostSelection | null {
  const first = options.find((option) => Number(option.id) === firstPostId);
  if (!first) return null;
  if (secondPostId === null) {
    return {
      firstPostId: first.id,
      secondPostId: null,
      firstPostName: first.label,
      secondPostName: null,
      label: first.label,
    };
  }
  const second = first.children?.find((child) => Number(child.id) === secondPostId);
  if (!second) {
    // 仅有 firstPostId 匹配、secondPostId 未命中时，按只有一级岗位处理
    return {
      firstPostId: first.id,
      secondPostId: null,
      firstPostName: first.label,
      secondPostName: null,
      label: first.label,
    };
  }
  return {
    firstPostId: first.id,
    secondPostId: second.id,
    firstPostName: first.label,
    secondPostName: second.label,
    label: `${first.label} / ${second.label}`,
  };
}

/**
 * 组装创建/编辑专家接口入参。
 * 调用方应已保证 post/domain 非空（必填校验拦截）。
 * 编辑场景下 agentId 为当前编辑员工的 id，新建时为 null。
 */
function buildEmployeeCreateParams(
  form: EmployeeIdentityFormState,
  agentId: number | string | null,
): EmployeeCreateParams {
  const { post, domain } = form!;
  const firstPostId = Number(post!.firstPostId);
  const secondPostId = post!.secondPostId === null ? null : Number(post!.secondPostId);
  return {
    agentId,
    agentType: 1,
    agentName: form.agentName.trim(),
    businessTypeId: domain!.businessTypeId,
    businessTypeName: domain!.businessTypeName,
    firstPostId,
    secondPostId,
    firstPostName: post!.firstPostName,
    secondPostName: post!.secondPostName,
    agentDescription: form.agentDescription.trim(),
    systemPrompt: form.systemPrompt.trim(),
    useExample: form.useExample.map((example) => example.value.trim()),
  };
}

function EmployeeIdentityStep({
  value,
  onChange,
  postOptions,
  domainOptions,
  showErrors,
  validatedExampleIds,
}: {
  value: EmployeeIdentityFormState;
  /** 局部更新表单字段。 */
  onChange: (patch: Partial<EmployeeIdentityFormState>) => void;
  /** 岗位级联选项（由父组件调 queryPosition 加载）。 */
  postOptions: PostOption[];
  /** 所属领域选项（由父组件调 getAreaListApi 加载）。 */
  domainOptions: EmployeeDomain[];
  /** 点击下一步且校验失败后置为 true，各表单项开始显示红字提示。 */
  showErrors: boolean;
  /** 校验失败那一刻已存在的常用示例 id 集合：仅 id 在集合中的示例参与校验红框显示，
   *  校验之后才"添加"出来的新示例不立即标红。 */
  validatedExampleIds: Set<string>;
}) {
  const { agentName, post, domain, agentDescription, systemPrompt, useExample } = value;
  const [exampleDialogOpen, setExampleDialogOpen] = useState(false);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 pb-5">
        <h3 className="text-[16px] font-semibold text-[#121314] dark:text-[#F9FAFC]">专家身份</h3>
        <p className="mt-1 text-[12px] font-normal text-[#7C8085] dark:text-[#CAD0D6]">配置专家的基本信息和身份标识</p>
      </div>
      <div className={cn("min-h-0 flex-1", FORM_SCROLL_CLASS)}>
        <div className="flex flex-col gap-5 pb-5">
        <FormField
          label="名称"
          error={showErrors && agentName.trim() === "" ? "请输入员工名称" : undefined}
        >
          <ClearableInput
            value={agentName}
            onChange={(next) => onChange({ agentName: next })}
            placeholder="请输入员工名称"
            maxLength={EMPLOYEE_NAME_MAX_LENGTH}
            invalid={showErrors && agentName.trim() === ""}
          />
        </FormField>
        <FormField
          label="所属岗位"
          error={showErrors && post === null ? "请选择岗位" : undefined}
        >
          <PostCascader
            options={postOptions}
            value={post}
            onChange={(next) => onChange({ post: next })}
            invalid={showErrors && post === null}
          />
        </FormField>
        <FormField
          label="所属领域"
          error={showErrors && domain === null ? "请选择领域" : undefined}
        >
          <div className="flex flex-wrap gap-2">
            {domainOptions.map((item) => (
              <button
                key={item.businessTypeId}
                type="button"
                onClick={() => onChange({ domain: item })}
                className={cn(
                  "rounded-[221px] border px-5 py-1 text-[14px] font-normal transition-colors",
                  domain?.businessTypeId === item.businessTypeId
                    ? "border-[#1890FF] bg-[#E5F3FF] text-[#1890FF] dark:border-[#1a8bf6] dark:bg-[#2f3034] dark:text-[#1a8bf6]"
                    : "border-[#E7EBF0] bg-[#FFFFFF] text-[#383C40] hover:bg-[var(--mw-hover)] dark:border-[#4B4C50] dark:bg-[#2f3034] dark:text-[#CAD0D6]",
                )}
              >
                {item.businessTypeName}
              </button>
            ))}
          </div>
        </FormField>
        <FormField
          label="专家介绍"
          error={showErrors && agentDescription.trim() === "" ? "请输入专家介绍" : undefined}
          action={
            agentDescription && (
              <button
                type="button"
                className="flex items-center text-[14px] font-normal text-[#1890FF] transition-colors hover:text-[var(--mw-brand-dark)]"
                onClick={() => onChange({ agentDescription: "" })}
              >
                <img src={clearIcon} alt="" className="mr-1 size-4" />
                清空
              </button>
            )
          }
        >
          <FormTextarea
            value={agentDescription}
            onChange={(next) => onChange({ agentDescription: next })}
            placeholder="请描述该员工的职责、专长及适用场景..."
            invalid={showErrors && agentDescription.trim() === ""}
          />
        </FormField>
        <FormField
          label="人设与规则"
          error={showErrors && systemPrompt.trim() === "" ? "请输入人设与规则" : undefined}
          action={
            <div className="flex items-center gap-3">
              {systemPrompt && (
                <button
                  type="button"
                  className="flex items-center text-[14px] font-normal text-[#1890FF] transition-colors hover:text-[var(--mw-brand-dark)]"
                  onClick={() => onChange({ systemPrompt: "" })}
                >
                  <img src={clearIcon} alt="" className="mr-1 size-4" />
                  清空
                </button>
              )}
              <button
                type="button"
                className="flex items-center text-[14px] font-normal text-[#1890FF] transition-colors hover:text-[var(--mw-brand-dark)]"
                onClick={() => setExampleDialogOpen(true)}
              >
                <img src={exampleIcon} alt="" className="mr-1 size-4" />
                示例
              </button>
            </div>
          }
        >
          <FormTextarea
            value={systemPrompt}
            onChange={(next) => onChange({ systemPrompt: next })}
            placeholder="自定义角色设定、能力、工作流程、约束规则、输出规范、沟通风格等"
            maxLength={SYSTEM_PROMPT_MAX_LENGTH}
            invalid={showErrors && systemPrompt.trim() === ""}
          />
        </FormField>
        <FormField
          label="常用示例"
          labelSuffix={<span className="text-[14px] font-normal text-[#AAAEB2]">（最多3个）</span>}
          error={
            showErrors && useExample.some((example) => validatedExampleIds.has(example.id) && !example.value.trim())
              ? "请输入常用示例"
              : undefined
          }
          action={
            <button
              type="button"
              disabled={useExample.length >= COMMON_EXAMPLES_MAX}
              className="group flex items-center text-[14px] font-normal text-[#1890FF] transition-colors hover:text-[var(--mw-brand-dark)] disabled:opacity-50"
              onClick={() =>
                onChange({ useExample: [...useExample, { id: genIdentityFormExampleId(), value: "" }] })
              }
            >
              <img
                src={addIcon}
                alt=""
                className="mr-1 size-4"
              />
              添加
            </button>
          }
        >
          <div className="flex flex-col gap-2">
            {useExample.map((item, index) => (
              <div key={item.id} className="flex flex-1 items-center">
                <ClearableInput
                  className="min-w-0 flex-1"
                  value={item.value}
                  onChange={(next) =>
                    onChange({
                      useExample: useExample.map((it, itemIndex) =>
                        itemIndex === index ? { ...it, value: next } : it,
                      ),
                    })
                  }
                  placeholder="请输入常用示例"
                  invalid={showErrors && validatedExampleIds.has(item.id) && !item.value.trim()}
                />
                <button
                  type="button"
                  disabled={useExample.length === 1}
                  onClick={() =>
                    onChange({
                      useExample: useExample.filter((it) => it.id !== item.id),
                    })
                  }
                  className="group mx-4 flex size-5 shrink-0 items-center justify-center disabled:cursor-not-allowed disabled:opacity-50"
                  aria-label="删除常用示例"
                >
                  <img src={deleteIcon} alt="" className="size-5 group-hover:hidden" />
                  <img src={deleteActiveIcon} alt="" className="hidden size-5 group-hover:block" />
                </button>
              </div>
            ))}
          </div>
        </FormField>
        </div>
      </div>
      <ExampleDialog open={exampleDialogOpen} onOpenChange={setExampleDialogOpen} />
    </div>
  );
}

/** 工作技能下架提示文案（存在下架技能时展示）。 */
const OFF_SHELF_SKILL_WARNING = "存在已下架技能，将无法被员工使用，建议移除并替换为可用技能";
/** 已下架技能卡片的说明文案。 */
const OFF_SHELF_SKILL_DESC = "该技能已从平台下架，无法继续使用。建议移除并替换为可用技能";

function EmployeeSkillsStep({
  value,
  onChange,
  warningText,
}: {
  value: SkillItem[];
  onChange: (skills: SkillItem[]) => void;
  /** 下架提示文案：优先接口 code===200 的 msg，缺省回退常量。 */
  warningText?: string;
}) {
  const [skillDialogOpen, setSkillDialogOpen] = useState(false);
  const hasOffShelf = value.some((skill) => skill.isExist === 2);
  // 仅存在下架技能时展示提示条；移除全部下架技能后自动消失。
  const warning = hasOffShelf ? warningText || OFF_SHELF_SKILL_WARNING : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 pb-5">
        <h3 className="text-[16px] font-semibold text-[#121314] dark:text-[#F9FAFC]">
          工作技能
          <span className="ml-1 text-[14px] font-normal text-[#AAAEB2]">（选填）</span>
        </h3>
        <p className="mt-1 text-[12px] font-normal text-[#7C8085] dark:text-[#CAD0D6]">为专家配置专业技能，提升特定场景处理能力</p>
        {warning && (
           <div className="mt-5 flex items-center gap-2 rounded-[6px] bg-[#FFFAF2] px-6 py-3.25 dark:bg-[#3a3b3f]">
            <div className="flex shrink-0 justify-center items-center size-[20px] rounded-full bg-[#F8B02D] text-[#fff]">!</div>
            <TruncationTooltip
              text={warning}
              className="text-[14px] leading-[22px] text-[#121314] dark:text-[#F9FAFC]"
            />
          </div>
        )}
        <button
          type="button"
          onClick={() => setSkillDialogOpen(true)}
          className="mt-5 flex h-10 w-fit shrink-0 items-center justify-center gap-3 whitespace-nowrap rounded-[4px] border border-[#1890FF] bg-[#E5F3FF] p-3 transition-colors hover:bg-[#D6EBFF] dark:bg-[#2C4056] dark:hover:bg-[#374F6B]"
        >
          <img src={addIcon} alt="" className="size-3 shrink-0" />
          <span className="text-[15px] font-normal text-[#1890FF]">添加技能</span>
          </button>
          {value.length > 0 && (
            <p className="mt-5 text-[14px] font-semibold text-[#7C8085]">
              已添加
              <span className="mx-1.5 text-[14px] font-semibold text-[#1890FF]">
                {value.length}
              </span>
              项技能
            </p>
          )}
      </div>
      <div className={cn("min-h-0 flex-1", FORM_SCROLL_CLASS)}>
        <div className="flex min-h-full w-full min-w-0 flex-col gap-4 bg-[#FFFFFF] pb-4 dark:bg-[#2f3034]">
          {value.length === 0 ? (
            /* 技能列表为空时的占位提示 */
            <div className="flex flex-1 items-center justify-center">
              <div className="flex flex-col items-center">
                <img src={emptyIcon} alt="" className="mb-3 h-[120px] w-[150px]" />
                <p className="text-[14px] font-normal text-[#7C8085] dark:text-[#CAD0D6]">暂未添加任何技能</p>
                <p className="text-[14px] font-normal text-[#7C8085] dark:text-[#CAD0D6]">点击上方按钮从技能列表中选择</p>
              </div>
            </div>
          ) : (
            /* 已添加的技能列表 */
            <div className="flex w-full min-w-0 flex-col gap-4 pr-3">
              {value.map((skill, index) =>
                skill.isExist === 2 ? (
                  <OffShelfSkillCard
                    key={skill.id}
                    skill={skill}
                    onRemove={() => onChange(value.filter((_, i) => i !== index))}
                  />
                ) : (
                  <NormalSkillCard
                    key={skill.id}
                    skill={skill}
                    onRemove={() => onChange(value.filter((_, i) => i !== index))}
                  />
                ),
              )}
            </div>
          )}
        </div>
      </div>
      <WorkSkillDialog
        open={skillDialogOpen}
        onOpenChange={setSkillDialogOpen}
        onConfirm={onChange}
        selectedSkills={value}
      />
    </div>
  );
}

/** 正常技能卡片：名称 + 版本 + 描述 + 所属人。 */
function NormalSkillCard({ skill, onRemove }: { skill: SkillItem; onRemove: () => void }) {
  return (
    <div
      data-tooltip-card
      className="flex w-full min-w-0 shrink-0 flex-col items-start justify-center rounded-[6px] border border-[#E7EBF0] p-4 dark:border-[#4B4C50]"
    >
      <span className="mb-2 flex w-full min-w-0 items-center gap-2 text-[18px] font-bold text-[#383C40] dark:text-[#fff]">
        <SkillNameWithTooltip name={skill.name} />
        {/* TODO(employee4.0): 技能类型标签暂时隐藏，字段确认后恢复 */}
        {/* <span className="shrink-0 rounded-[4px] bg-[#EEF4FF] px-[4px] py-[1px] text-[12px] font-normal text-[#5B8FF9] dark:bg-[#2C4056] dark:text-[#52B9F9]">
          {skill.skillType}
        </span> */}
        <span className="shrink-0 rounded-[4px] bg-[#EEF4FF] px-[4px] py-[1px] text-[12px] font-normal text-[#5B8FF9] dark:bg-[#2C4056] dark:text-[#52B9F9]">
          {skill.versionNo}
        </span>
        <button
          type="button"
          aria-label="删除技能"
          onClick={onRemove}
          className="ml-auto shrink-0 pl-3"
        >
          <X className="size-4 text-[#7C8085] transition-colors hover:text-[#383C40] dark:hover:text-[#F9FAFC]" />
        </button>
      </span>
      {/* TODO(employee4.0): 业务系统标签暂时隐藏，字段确认后恢复 */}
      {/* <div className="mb-2 flex flex-wrap gap-2">
        {skill.businessSystemParamList.map((system, systemIndex) => (
          <span
            key={`${systemIndex}-${system.businessSystemName}`}
            className="flex h-[22px] items-center rounded-[4px] bg-[rgba(135,160,207,0.1)] px-[6px] py-[1px] text-[12px] font-normal text-[#87A0CF]"
          >
            {system.businessSystemName}
          </span>
        ))}
      </div> */}
      <EllipsisTooltip
        className="w-full break-all text-start text-[14px] font-normal text-[#7C8085] line-clamp-2 dark:text-[#CAD0D6]"
        overflowMode="height"
      >
        {skill.desc}
      </EllipsisTooltip>
      <span className="mt-2 flex w-full min-w-0 items-center text-[12px] font-normal text-[#AAAEB2]">
        <img src={peopleIcon} alt="" className="mr-2 size-3.5 shrink-0" />
        <EllipsisTooltip className="min-w-0 truncate" overflowMode="width">
          {skill.people}
        </EllipsisTooltip>
      </span>
    </div>
  );
}

/** 已下架技能卡片：告警图标 + 名称 + 版本 + status 标签 + 下架说明文案 + 删除按钮。 */
function OffShelfSkillCard({ skill, onRemove }: { skill: SkillItem; onRemove: () => void }) {
  return (
    <div className="group/skillitem w-full min-w-0 shrink-0 rounded-[8px] border border-[#FFEED2] bg-[#FFFAF2] px-4 py-3.75 transition-colors dark:border-[#444548] dark:bg-[#3a3b3f]">
      <div className="flex items-center gap-2">
        <CircleAlert className="size-4 shrink-0 text-[#F8B02D]" />
        <p className="flex-1 truncate max-w-fit text-[16px] leading-[22px] font-bold text-[#383C40] dark:text-[#F9FAFC]">
          <span title={skill.name}>{skill.name}</span>
        </p>
        {skill.versionNo && (
          <span className="shrink-0 rounded-[4px] bg-[#EEF4FF] px-2 py-0.5 text-[12px] leading-[20px] text-[#5B8FF9] dark:bg-[#2C4056] dark:text-[#52B9F9]">
            {skill.versionNo}
          </span>
        )}
        <span className="shrink-0 rounded-[4px] bg-[#FEF3E1] px-2 py-0.5 text-[12px] leading-[20px] text-[#F8B02D] dark:bg-[#5f4c3e]">
          {skill.status || "已下架"}
        </span>
        <button
          type="button"
          aria-label="删除技能"
          onClick={onRemove}
          className="ml-auto shrink-0 pl-3"
        >
          <X className="size-4 text-[#7C8085] transition-colors hover:text-[#383C40] dark:hover:text-[#F9FAFC]" />
        </button>
      </div>
      <p className="mt-2 w-full break-all text-start text-[14px] leading-[22px] font-normal text-[#7C8085] dark:text-[#CAD0D6]">
        {skill.errorMsg || OFF_SHELF_SKILL_DESC}
      </p>
    </div>
  );
}

function EmployeeKnowledgeStep() {
  // 面板表单名称的悬浮提示（hover 名称时在上方显示黑底文字）
  const HOVER_TIPS: Record<string, string[]> = {
    检索模式: ["agentic:AI自主判断是否检索知识库", "static:用户每轮消息均强制检索"],
    返回片段数: ["单次检索最多返回的知识库文本片段条数"],
    相似度阈值: ["仅保留相似度达标片段，留空则不做过滤"],
    对话展示原文: ["仅static模式生效，对话中展示检索匹配到的知识库片段"],
    持久保留检索内容: ["仅static模式生效，检索素材长期留存对话上下文，回答后不清空"],
  };
  const LabelWithTooltip = ({ text }: { text: string }) => (
    <span className="group relative shrink-0 text-[14px] font-normal text-[#383C40] dark:text-[#FFFFFF]">
      {text}
      {HOVER_TIPS[text] && (
        <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-[8px] hidden w-max -translate-x-1/2 flex-col rounded-[4px] bg-[#000000] px-2 py-1 text-[12px] font-normal text-[#FFFFFF] group-hover:flex">
          {HOVER_TIPS[text].map((line) => (
            <span key={line}>{line}</span>
          ))}
          {/* 向下小箭头：旋转方块，锚定在气泡底边中央 */}
          <span className="absolute left-1/2 top-full -mt-[4px] h-[8px] w-[8px] -translate-x-1/2 rotate-45 rounded-[1px] bg-[#000000]" />
        </span>
      )}
    </span>
  );

  const [knowledgeDialogOpen, setKnowledgeDialogOpen] = useState(false);
  const [settingOpen, setSettingOpen] = useState(false);
  // 知识库设置面板表单值
  const [retrievalMode, setRetrievalMode] = useState("Agentic");
  const [snippetCount, setSnippetCount] = useState("3");
  const [similarityThreshold, setSimilarityThreshold] = useState("0.5");
  const [showSourceText, setShowSourceText] = useState(false);
  const [persistRetrieval, setPersistRetrieval] = useState(false);
  const [knowledgeList, setKnowledgeList] = useState<KnowledgeItem[]>([]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 pb-5">
        <div className="flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#121314] dark:text-[#F9FAFC]">
            知识库
            <span className="ml-1 text-[14px] font-normal text-[#AAAEB2]">（选填）</span>
          </h3>
          <Popover open={settingOpen} onOpenChange={setSettingOpen}>
            <PopoverTrigger
              className="flex size-6 items-center justify-center rounded-[4px] outline-none"
              aria-label="知识库设置"
            >
              <img src={settingIcon} alt="设置" className="size-6" />
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className="flex h-[192px] w-[210px] flex-col gap-3 rounded-[8px] border-none bg-[#FFFFFF] p-[14px] shadow-[0px_2px_8px_0px_rgba(0,0,0,0.15)] ring-0 dark:bg-[#444548]"
            >
              {/* TODO(employee4.0): 检索模式选项接入真实接口 */}
              <label className="flex items-center justify-between gap-2">
                <LabelWithTooltip text="检索模式" />
                <Select
                  value={retrievalMode}
                  onValueChange={(next) => {
                    if (next !== null) setRetrievalMode(next);
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="h-[26px] w-[100px] shrink-0 rounded-[4px] border border-[#E7EBF0] bg-[#FFFFFF] px-2 text-[14px] font-normal text-[#383C40] shadow-none outline-none ring-0 dark:border-[#4B4C50] dark:bg-[#2f3034] dark:text-[#F9FAFC]"
                  >
                    <span className="min-w-0 flex-1 text-start">{retrievalMode}</span>
                  </SelectTrigger>
                  <SelectContent align="start" className="text-[14px]">
                    {["Agentic", "Static"].map((mode) => (
                      <SelectItem
                        key={mode}
                        value={mode}
                        className="rounded-[4px] text-[14px] focus:bg-[#22CE76] focus:text-[#FFFFFF]"
                      >
                        {mode}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              <label className="flex items-center justify-between gap-2">
                <LabelWithTooltip text="返回片段数" />
                <Input
                  className="h-[26px] w-[100px] shrink-0 rounded-[4px] border border-[#E7EBF0] bg-[#FFFFFF] px-2 text-[14px] font-normal text-[#383C40] shadow-none outline-none ring-0 focus-visible:border-[#E7EBF0] focus-visible:ring-0 dark:border-[#4B4C50] dark:bg-[#2f3034] dark:text-[#F9FAFC] dark:focus-visible:border-[#4B4C50]"
                  value={snippetCount}
                  onChange={(event) => setSnippetCount(event.target.value)}
                />
              </label>
              <label className="flex items-center justify-between gap-2">
                <LabelWithTooltip text="相似度阈值" />
                <Input
                  className="h-[26px] w-[100px] shrink-0 rounded-[4px] border border-[#E7EBF0] bg-[#FFFFFF] px-2 text-[14px] font-normal text-[#383C40] shadow-none outline-none ring-0 focus-visible:border-[#E7EBF0] focus-visible:ring-0 dark:border-[#4B4C50] dark:bg-[#2f3034] dark:text-[#F9FAFC] dark:focus-visible:border-[#4B4C50]"
                  value={similarityThreshold}
                  onChange={(event) => setSimilarityThreshold(event.target.value)}
                />
              </label>
              <label className="flex items-center justify-between">
                <LabelWithTooltip text="对话展示原文" />
                <Switch
                  size="sm"
                  checked={showSourceText}
                  onCheckedChange={setShowSourceText}
                  className="cursor-pointer data-checked:border-[#22CE76] data-checked:bg-[#22CE76]"
                />
              </label>
              <label className="flex items-center justify-between">
                <LabelWithTooltip text="持久保留检索内容" />
                <Switch
                  size="sm"
                  checked={persistRetrieval}
                  onCheckedChange={setPersistRetrieval}
                  className="cursor-pointer data-checked:border-[#22CE76] data-checked:bg-[#22CE76]"
                />
              </label>
            </PopoverContent>
          </Popover>
        </div>
        <p className="mt-1 text-[12px] font-normal text-[#7C8085] dark:text-[#CAD0D6]">
          绑定知识库，使员工能够检索专业知识进行问答
        </p>
        <button
          type="button"
          onClick={() => setKnowledgeDialogOpen(true)}
          className="mt-5 flex h-10 w-fit shrink-0 items-center justify-center gap-3 whitespace-nowrap rounded-[4px] border border-[#1890FF] bg-[#E5F3FF] p-3 transition-colors hover:bg-[#D6EBFF] dark:bg-[#2C4056] dark:hover:bg-[#374F6B]"
        >
          <img src={addIcon} alt="" className="size-3 shrink-0" />
          <span className="text-[16px] font-normal text-[#1890FF]">添加知识库</span>
        </button>
        {knowledgeList.length > 0 && (
          <p className="mt-5 text-[14px] font-semibold text-[#7C8085]">
            已关联
            <span className="mx-1.5 text-[14px] font-semibold text-[#1890FF]">
              {knowledgeList.length}
            </span>
            个知识库
          </p>
        )}
      </div>
      <div className={cn("min-h-0 flex-1", FORM_SCROLL_CLASS)}>
        <div className="flex min-h-full flex-col gap-4 bg-[#FFFFFF] dark:bg-[#2f3034]">
          {knowledgeList.length === 0 ? (
            /* 知识库列表为空时的占位提示 */
            <div className="flex flex-1 items-center justify-center">
              <div className="flex flex-col items-center">
                <img src={emptyIcon} alt="" className="mb-3 h-[120px] w-[150px]" />
                <p className="text-[14px] font-normal text-[#AAAEB2]">暂未关联知识库</p>
                <p className="text-[14px] font-normal text-[#AAAEB2]">
                  点击上方按钮从知识库列表中选择
                </p>
              </div>
            </div>
          ) : (
            /* 已关联的知识库列表 */
            <div className="flex flex-col gap-4 pr-3">
              {knowledgeList.map((knowledge, index) => (
                <div
                  key={knowledge.id}
                  className="flex shrink-0 flex-col items-start justify-center rounded-[6px] border border-[#E7EBF0] p-4 dark:border-[#4B4C50]"
                >
                  <span className="flex w-full items-center">
                    <span className="flex items-center text-[16px] font-semibold text-[#383C40] dark:text-[#F9FAFC]">
                      {knowledge.name}
                      <span className="ml-2 flex h-[26px] items-center rounded-[4px] bg-[#EEF4FF] px-2 py-[3px] text-[12px] font-normal text-[#5B8FF9] dark:bg-[#2C4056] dark:text-[#52B9F9]">
                        {knowledge.type}
                      </span>
                    </span>
                    <button
                      type="button"
                      aria-label="删除知识库"
                      onClick={() =>
                        setKnowledgeList((prev) => prev.filter((_, i) => i !== index))
                      }
                      className="ml-auto pl-3"
                    >
                      <X className="size-4 text-[#7C8085] transition-colors hover:text-[#383C40]" />
                    </button>
                  </span>
                  <span className="mt-2.5 line-clamp-2 text-[14px] font-normal text-[#7C8085] dark:text-[#CAD0D6]">
                    {knowledge.desc}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <KnowledgeDialog
        open={knowledgeDialogOpen}
        onOpenChange={setKnowledgeDialogOpen}
        onConfirm={(knowledges) => setKnowledgeList(knowledges)}
      />
    </div>
  );
}

function EmployeeMcpStep() {
  const [mcpDialogOpen, setMcpDialogOpen] = useState(false);
  const [mcpList, setMcpList] = useState<McpItem[]>([]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 pb-5">
        <h3 className="text-[16px] font-semibold text-[#121314] dark:text-[#F9FAFC]">
          MCP工具
          <span className="ml-1 text-[14px] font-normal text-[#AAAEB2]">（选填）</span>
        </h3>
        <p className="mt-1 text-[12px] font-normal text-[#7C8085] dark:text-[#CAD0D6]">
          从工具市场的已连接列表中选择MCP工具，扩展员工能力
        </p>
        <button
          type="button"
          onClick={() => setMcpDialogOpen(true)}
          className="mt-5 flex h-10 w-fit shrink-0 items-center justify-center gap-3 whitespace-nowrap rounded-[4px] border border-[#1890FF] bg-[#E5F3FF] p-3 transition-colors hover:bg-[#D6EBFF] dark:bg-[#2C4056] dark:hover:bg-[#374F6B]"
        >
          <img src={addIcon} alt="" className="size-3 shrink-0" />
          <span className="text-[16px] font-normal text-[#1890FF]">添加MCP工具</span>
        </button>
        {mcpList.length > 0 && (
          <p className="mt-5 text-[14px] font-semibold text-[#7C8085]">
            已添加
            <span className="mx-1.5 text-[14px] font-semibold text-[#1890FF]">
              {mcpList.length}
            </span>
            项MCP工具
          </p>
        )}
      </div>
      <div className={cn("min-h-0 flex-1", FORM_SCROLL_CLASS)}>
        <div className="flex min-h-full flex-col gap-4 bg-[#FFFFFF] dark:bg-[#2f3034]">
          {mcpList.length === 0 ? (
            /* MCP 工具列表为空时的占位提示 */
            <div className="flex flex-1 items-center justify-center">
              <div className="flex flex-col items-center">
                <img src={emptyIcon} alt="" className="mb-3 h-[120px] w-[150px]" />
                <p className="text-[14px] font-normal text-[#AAAEB2]">暂未添加MCP工具</p>
                <p className="text-[14px] font-normal text-[#AAAEB2]">
                  点击上方按钮从工具市场已连接列表中选择
                </p>
              </div>
            </div>
          ) : (
            /* 已添加的 MCP 工具列表 */
            <div className="flex flex-col gap-4 pr-3">
              {mcpList.map((tool, index) => (
                <div
                  key={tool.id}
                  className="flex shrink-0 flex-col items-start justify-center rounded-[6px] border border-[#E7EBF0] p-4 dark:border-[#4B4C50]"
                >
                  <span className="flex w-full items-center">
                    <span className="flex items-center text-[16px] font-semibold text-[#383C40] dark:text-[#F9FAFC]">
                      {tool.name}
                    </span>
                    <button
                      type="button"
                      aria-label="删除MCP工具"
                      onClick={() => setMcpList((prev) => prev.filter((_, i) => i !== index))}
                      className="ml-auto pl-3"
                    >
                      <X className="size-4 text-[#7C8085] transition-colors hover:text-[#383C40]" />
                    </button>
                  </span>
                  <span className="mt-2.5 line-clamp-2 text-[14px] font-normal text-[#7C8085] dark:text-[#CAD0D6]">
                    {tool.desc}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <McpDialog
        open={mcpDialogOpen}
        onOpenChange={setMcpDialogOpen}
        onConfirm={(tools) => setMcpList(tools)}
      />
    </div>
  );
}

export function EmployeeCreateDrawer({
  open,
  onOpenChange,
  onCreated,
  editAgentId,
  title,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 创建/编辑成功（toast 消失、抽屉关闭）后回调，用于刷新列表页。 */
  onCreated?: () => void;
  /** 编辑模式：传入要编辑的员工 agentId，null/undefined 表示新建。 */
  editAgentId?: number | string | null;
  /** 自定义抽屉标题，未传时按 editAgentId 区分「新建/编辑专家」。 */
  title?: string;
}) {
  const [activeStep, setActiveStep] = useState(0);
  // TODO(employee4.0): 抽屉数据加载状态，接入真实接口后由请求驱动
  const [loading, setLoading] = useState(false);
  // 编辑模式打开抽屉时拉取详情的加载状态，期间使用遮罩覆盖表单
  const [detailLoading, setDetailLoading] = useState(false);
  // 提交中标志：请求期间为 true 防止重复点击；成功后由父级关闭抽屉，重新打开时由 open useEffect 重置
  const [submitting, setSubmitting] = useState(false);
  const [showIdentityErrors, setShowIdentityErrors] = useState(false);
  // 校验失败那一刻已存在的常用示例 id 集合：仅属于该集合的示例才参与校验红框显示。
  // 校验之后才"添加"出来的新示例（id 不在集合中）不立即标红，等下一次点击"下一步"时再纳入校验。
  const [validatedExampleIds, setValidatedExampleIds] = useState<Set<string>>(() => new Set());
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  // 关闭确认弹窗：点击抽屉右上角叉号后二次确认
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  // 专家身份表单（提升到抽屉持有，保存时组装创建入参）
  const [identityForm, setIdentityForm] = useState<EmployeeIdentityFormState>(getEmptyIdentityForm);
  const updateIdentityForm = useCallback((patch: Partial<EmployeeIdentityFormState>) => {
    setIdentityForm((prev) => ({ ...prev, ...patch }));
  }, []);
  // 专家身份表单是否通过必填校验（由 identityForm 派生，单一来源）
  const identityValid = useMemo(() => isIdentityFormValid(identityForm), [identityForm]);
  // 工作技能已选列表（提升到抽屉持有，保存时组装 agentSkills）
  const [selectedSkills, setSelectedSkills] = useState<SkillItem[]>([]);
  // 下架提示文案（编辑模式取 queryEmployeeSkill 的 msg，缺省回退常量）
  const [offShelfWarningMsg, setOffShelfWarningMsg] = useState("");
  // 是否存在已下架技能：存在时需先移除，保存按钮禁用
  const hasOffShelfSkill = useMemo(
    () => selectedSkills.some((skill) => skill.isExist === 2),
    [selectedSkills],
  );
  // 岗位级联选项，抽屉打开时调 queryPosition 加载
  const [postOptions, setPostOptions] = useState<PostOption[]>([]);
  // 所属领域选项，抽屉打开时调 getAreaListApi 加载
  const [domainOptions, setDomainOptions] = useState<EmployeeDomain[]>([]);
  // 是否为编辑模式（由 editAgentId 派生，避免多处重复计算）
  const isEdit = useMemo(() => editAgentId != null, [editAgentId]);

  /**
   * 包装 Dialog 的 onOpenChange：ESC 关闭（Base UI reason === "escape-key"）改为弹出关闭确认，
   * 阻止直接关闭抽屉，避免误触 ESC 丢失未保存内容。其余关闭方式透传给父级。
   */
  const handleDialogOpenChange: NonNullable<DialogPrimitive.Root.Props["onOpenChange"]> = (
    open,
    eventDetails,
  ) => {
    if (!open && eventDetails.reason === "escape-key") {
      setCloseConfirmOpen(true);
      return;
    }
    onOpenChange(open);
  };

  // 每次打开抽屉时重置父级状态（步骤、表单、校验提示、确认弹窗），避免残留上一次的数据
  useEffect(() => {
    if (!open) return;
    setActiveStep(0);
    setIdentityForm(getEmptyIdentityForm());
    setSelectedSkills([]);
    setOffShelfWarningMsg("");
    setSubmitting(false);
    setShowIdentityErrors(false);
    setValidatedExampleIds(new Set());
    setCloseConfirmOpen(false);
    setPublishDialogOpen(false);

    // 编辑模式：拉取详情期间显示遮罩，避免空表单闪现
    if (isEdit) setDetailLoading(true);

    // 岗位树每次打开重新拉取，保证数据新鲜
    const postPromise = queryPosition()
      .then((res) => toPostOptions((res?.data ?? []) as PositionNode[]))
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : "获取岗位失败");
        return [] as PostOption[];
      });
    // 所属领域每次打开重新拉取，保证数据新鲜
    const domainPromise = getAreaListApi()
      .then((res) => toEmployeeDomains(res?.data))
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : "获取领域失败");
        return [] as EmployeeDomain[];
      });
    // 编辑模式额外拉取员工详情，用于回显身份表单
    const detailPromise = isEdit
      ? queryEmployee({ agentId: editAgentId as number | string })
          .then((res) => ((res as { data?: EmployeeDetail | null } | null)?.data ?? null))
          .catch((error: unknown) => {
            toast.error(error instanceof Error ? error.message : "获取详情失败");
            return null;
          })
      : Promise.resolve(null as EmployeeDetail | null);
    // 编辑模式独立拉取工作技能列表（接口返回 SkillApiRecord 同形），驱动工作技能步回显；
    // code === 200 时优先取接口 msg 作为下架提示文案。
    const skillPromise = isEdit
      ? queryEmployeeSkill({ agentId: editAgentId as number | string })
          .then((res) => {
            const envelope = (res ?? {}) as {
              code?: number;
              msg?: string;
              data?: SkillApiRecord[] | null;
            };
            const records = envelope.data ?? [];
            return {
              items: records.map(toSkillItem),
              warning: envelope.code === 200 ? envelope.msg ?? "" : "",
            };
          })
          .catch((error: unknown) => {
            toast.error(error instanceof Error ? error.message : "获取工作技能失败");
            return { items: [] as SkillItem[], warning: "" };
          })
      : Promise.resolve({ items: [] as SkillItem[], warning: "" });

    // 四个请求并行：所有 setState 在 Promise.all 中统一完成，避免中间态闪烁
    Promise.all([postPromise, domainPromise, detailPromise, skillPromise])
      .then(([postOptionsData, domainOptionsData, detailData, skillData]) => {
        setPostOptions(postOptionsData);
        setDomainOptions(domainOptionsData);
        setSelectedSkills(skillData.items);
        setOffShelfWarningMsg(skillData.warning);
        if (!isEdit || detailData === null) return;
        // 在已加载的岗位树中查找 post 选项并构造回显用的 PostSelection
        const post = findPostById(
          postOptionsData,
          Number(detailData.firstPostId),
          detailData.secondPostId,
        );
        // 领域在列表中匹配；未匹配上时按 null 处理（理论上后端会回传一致的领域）
        const domain =
          domainOptionsData.find(
            (item) => item.businessTypeId === detailData.businessTypeId,
          ) ?? null;
        setIdentityForm({
          agentName: detailData.agentName ?? "",
          post,
          domain,
          agentDescription: detailData.agentDescription ?? "",
          systemPrompt: detailData.systemPrompt ?? "",
          // 接口未返回示例时兜底为一行空输入，避免校验误判为「空行」
          useExample: (detailData.useExample?.length ? detailData.useExample : [""]).map(
            (value) => ({ id: genIdentityFormExampleId(), value }),
          ),
        });
      })
      .finally(() => {
        if (isEdit) setDetailLoading(false);
      });
  }, [open, editAgentId, isEdit]);

  /**
   * 确认创建/编辑：必填校验 → 组装入参 → loading 请求 → 关闭抽屉 → 通知父级刷新列表 → 成功 toast。
   */
  const handleConfirmCreate = () => {
    if (submitting) return;
    // 存在已下架技能时禁止保存：需先在「工作技能」步骤移除
    if (hasOffShelfSkill) {
      toast.error("请先移除全部已下架技能");
      return;
    }
    if (!identityValid) {
      setShowIdentityErrors(true);
      setValidatedExampleIds(new Set(identityForm.useExample.map((e) => e.id)));
      setActiveStep(0);
      toast.error("请完善必填项");
      return;
    }
    const isEdit = editAgentId != null;
    // 编辑模式携带当前 agentId，新建模式为 null（由后端判定新增）
    const submitAgentId = isEdit ? editAgentId : null;
    const params = buildEmployeeCreateParams(identityForm, submitAgentId);
    // 保存：专家身份表单 + 工作技能合并为提交入参（表单字段不变，技能数组保留 skillId/skillName/versionNo）
    const mergedParams: EmployeeCreateSubmitParams = {
      ...params,
      agentSkills: selectedSkills.map((skill) => ({
        skillId: skill.id,
        skillName: skill.name,
        versionNo: skill.versionNo,
      })),
    };
    setSubmitting(true);
    setLoading(true);
    saveEmployee(mergedParams)
      .then((res) => {
        const msg = (res as { msg?: string })?.msg;
        setSubmitting(false);
        onOpenChange(false);
        onCreated?.();
        toast.success(msg || (isEdit ? "专家编辑成功" : "专家创建成功"));
      })
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : "操作失败");
        // 失败允许重试
        setSubmitting(false);
      })
      .finally(() => {
        setLoading(false);
      });
  };

  // disablePointerDismissal：点击抽屉外部不关闭，仅通过右上角叉号（带二次确认）或 ESC 关闭
  return (
    <Dialog open={open} onOpenChange={handleDialogOpenChange} disablePointerDismissal>
      <DialogPortal>
        <DialogOverlay className="bg-[rgb(0_0_0/55%)] dark:bg-[rgb(0_0_0/70%)]" />
        <DialogPrimitive.Popup
          data-slot="employee-create-drawer"
          className={cn(
            "fixed inset-y-0 right-0 z-50 flex w-[60%] max-w-[calc(100vw-2rem)] flex-col bg-[var(--mw-surface)] shadow-xl outline-none duration-100 dark:bg-[#2f3034]",
            "data-open:animate-in data-open:slide-in-from-right data-closed:animate-out data-closed:slide-out-to-right",
          )}
        >
          {/* 顶部：标题 + 关闭 */}
          <div className="flex h-[60px] shrink-0 items-center justify-between border-b border-[#F5F7FA] bg-[#F5F7FA] px-6 py-[12px] dark:border-[#3a3b3f] dark:bg-[#3a3b3f]">
            <div className="flex items-center gap-3">
              <img src={drawerIcon} alt="" className="size-8 shrink-0" />
              <DialogPrimitive.Title className="text-[18px] font-medium text-[#121314] dark:text-[#F9FAFC]">
                {title ?? (editAgentId != null ? "编辑专家" : "新建专家")}
              </DialogPrimitive.Title>
            </div>
            <button
              type="button"
              onClick={() => setCloseConfirmOpen(true)}
              className="flex size-8 items-center justify-center rounded-[6px] text-[var(--mw-gray-3)]"
              aria-label="关闭"
            >
              <img src={closeIcon} alt="" className="size-[14px]" />
            </button>
          </div>

          {/* 内容区：左侧导航 + 右侧表单 */}
          <div className="flex min-h-0 flex-1">
            <div className="w-[228px] shrink-0 bg-[#FFFFFF] py-5 pl-6 pr-0 dark:bg-[#2f3034]">
              <p className="text-[14px] font-normal text-[#7C8085] dark:text-[#CAD0D6]">配置步骤</p>
              <div className="mt-4 flex flex-col gap-2">
                {EMPLOYEE_CREATE_STEPS.map((label, index) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setActiveStep(index)}
                    className={cn(
                      "relative flex h-12 items-center rounded-[8px] px-4 py-3 text-left text-[14px] font-normal transition-colors",
                      activeStep === index
                        ? "bg-[#E5F3FF] text-[#1890FF] dark:bg-[#2C4056]"
                        : "text-[#383C40] hover:bg-[var(--mw-hover)] dark:text-[#CAD0D6]",
                    )}
                  >
                    <span
                      className={cn(
                        "mr-3 flex size-6 shrink-0 items-center justify-center rounded-full text-[12px] font-bold transition-colors duration-200",
                        index === 0 && identityValid && activeStep !== 0
                          ? "bg-[#E5F3FF] text-[#1890FF]"
                          : activeStep === index
                            ? "bg-[#1890FF] text-[#FFFFFF]"
                            : "bg-[#F5F7FA] text-[#AAAEB2] dark:bg-[#444548] dark:text-[#CAD0D6]",
                      )}
                    >
                      {/* 第一步（专家身份）必填项全部填写且不在当前 tab 时，数字换成勾选图标；停在当前 tab 时保持选中样式 */}
                      {index === 0 && identityValid && activeStep !== 0 ? (
                        <Check className="size-3.5" strokeWidth={3} />
                      ) : (
                        index + 1
                      )}
                    </span>
                    {label}
                    <ChevronRight
                      className={cn(
                        "absolute right-3 size-4 text-[#1890FF] transition-all duration-200",
                        activeStep === index
                          ? "translate-x-0 opacity-100"
                          : "pointer-events-none translate-x-1 opacity-0",
                      )}
                    />
                  </button>
                ))}
              </div>
            </div>
            <div className="ml-6 flex min-h-0 min-w-0 flex-1 flex-col py-5 pr-6">
              {/* 步骤常驻挂载、用 hidden 切换：切 tab 不卸载组件，表单/已选数据不清空 */}
              <div className={cn("flex min-h-0 flex-1 flex-col", activeStep !== 0 && "hidden")}>
                <EmployeeIdentityStep
                  value={identityForm}
                  onChange={updateIdentityForm}
                  postOptions={postOptions}
                  domainOptions={domainOptions}
                  showErrors={showIdentityErrors}
                  validatedExampleIds={validatedExampleIds}
                />
              </div>
              <div className={cn("flex min-h-0 flex-1 flex-col", activeStep !== 1 && "hidden")}>
                <EmployeeSkillsStep
                  value={selectedSkills}
                  onChange={setSelectedSkills}
                  warningText={offShelfWarningMsg}
                />
              </div>
              {/* TODO(employee4.0): 知识库、MCP 步骤暂时隐藏，功能确认后恢复 */}
              {/* {activeStep === 2 && <EmployeeKnowledgeStep />} */}
              {/* {activeStep === 3 && <EmployeeMcpStep />} */}
            </div>
          </div>

          {/* 底部按钮 */}
          <div className="flex h-[72px] shrink-0 items-center justify-end gap-6 border-t border-[#EFF3F8] px-6 py-[12px] dark:border-[#393a3e] dark:bg-[#2f3034]">
            {/* TODO(employee4.0): 步骤进度点暂时隐藏，功能确认后恢复 */}
            {/* <div className="mr-auto flex items-center gap-2">
              {EMPLOYEE_CREATE_STEPS.map((_, index) => (
                <span
                  key={index}
                  className={
                    index === activeStep
                      ? "h-[6px] w-5 rounded-[10px] bg-[#1890FF] transition-all duration-300"
                      : "size-[6px] rounded-full bg-[#EFF3F8] transition-all duration-300 dark:bg-[#4b4c50]"
                  }
                />
              ))}
              <span className="ml-3 text-[12px] font-normal text-[#AAAEB2]">
                <span className="mx-[3px] text-[#1890FF]">{activeStep + 1}</span>
                /
                <span className="mx-[3px]">{EMPLOYEE_CREATE_STEPS.length}</span>
              </span>
            </div> */}
            {activeStep > 0 && (
              <button
                type="button"
                onClick={() => setActiveStep((step) => Math.max(step - 1, 0))}
                className="mr-auto flex h-10 w-24 items-center justify-center rounded-[4px] border border-[#DCE1E6] bg-[#FFFFFF] text-[16px] font-normal text-[#383C40] transition-colors hover:bg-[var(--mw-hover)] dark:border-[#47484c] dark:bg-[#444548] dark:text-[#F9FAFC] dark:hover:bg-[#56575B]"
              >
                上一步
              </button>
            )}
            {activeStep === EMPLOYEE_CREATE_STEPS.length - 1 ? (
              /* 最后一步（MCP）：确认 / 发布 */
              <>
                {/* 存在已下架技能时保存按钮禁用；禁用态用包裹 span 承接 hover 以展示原因提示 */}
                <Tooltip disabled={!hasOffShelfSkill}>
                  <TooltipTrigger
                    render={
                      <span
                        className={cn(
                          "inline-flex",
                          hasOffShelfSkill && "cursor-not-allowed",
                        )}
                      />
                    }
                  >
                    <button
                      type="button"
                      onClick={handleConfirmCreate}
                      disabled={hasOffShelfSkill}
                      className="flex h-10 w-24 items-center justify-center rounded-[4px] bg-[#1890FF] text-[16px] font-normal text-[#FFFFFF] transition-colors hover:bg-[var(--mw-brand-dark)] disabled:pointer-events-none disabled:opacity-50"
                    >
                      保存
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={6} showArrow>
                    请先移除全部已下架技能
                  </TooltipContent>
                </Tooltip>
                {/* TODO(employee4.0): 发布按钮暂时隐藏，功能确认后恢复 */}
                {/* <button
                  type="button"
                  onClick={() => setPublishDialogOpen(true)}
                  className="flex h-10 w-24 items-center justify-center rounded-[4px] bg-[#1890FF] text-[16px] font-normal text-[#FFFFFF] transition-colors hover:bg-[var(--mw-brand-dark)]"
                >
                  发布
                </button> */}
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    if (activeStep === 0 && !identityValid) {
                      setShowIdentityErrors(true);
                      setValidatedExampleIds(new Set(identityForm.useExample.map((e) => e.id)));
                      toast.error("请完善必填项");
                      return;
                    }
                    setShowIdentityErrors(false);
                    setActiveStep((step) => Math.min(step + 1, EMPLOYEE_CREATE_STEPS.length - 1));
                  }}
                  disabled={activeStep === EMPLOYEE_CREATE_STEPS.length - 1}
                  className="flex h-10 w-24 items-center justify-center rounded-[4px] bg-[#1890FF] text-[16px] font-normal text-[#FFFFFF] transition-colors hover:bg-[var(--mw-brand-dark)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  下一步
                </button>
              </>
            )}
          </div>

          {/* 加载遮罩：详情加载（detailLoading）与保存提交（loading）期间覆盖内容区与底部按钮 */}
          {(loading || detailLoading) && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#FFFFFF/40] backdrop-blur-sm dark:bg-[#3a3b3f/40]">
              <div className="flex flex-col items-center gap-2">
                <span className="size-8 animate-spin rounded-full border-2 border-[#1890FF/60] border-t-[#1890FF]" />
                <span className="text-[16px] font-normal text-[#383C40] dark:text-[#F9FAFC]">
                  {detailLoading ? "正在加载员工信息，请稍候..." : "正在保存员工，请稍候..."}
                </span>
              </div>
            </div>
          )}
        </DialogPrimitive.Popup>
      </DialogPortal>
      <PublishDialog
        open={publishDialogOpen}
        onOpenChange={setPublishDialogOpen}
        onConfirm={() => {
          // TODO(employee4.0): 确认发布专家
          setPublishDialogOpen(false);
        }}
      />
      <ConfirmDialog
        open={closeConfirmOpen}
        onOpenChange={setCloseConfirmOpen}
        title={isEdit ? "确认取消编辑？" : "确认取消创建？"}
        description={isEdit ? "编辑内容将丢弃" : "关闭窗口后，创建内容将丢弃"}
        cancelText="返回"
        confirmText="确认取消"
        onConfirm={() => onOpenChange(false)}
      />
    </Dialog>
  );
}

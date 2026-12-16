/** @jsxImportSource react */
/**
 * 工作输入弹窗：数智员工手动触发前编辑参数表格。
 *
 * 由 `Agent-vue3-PC` 的 `views/digitalEmployee/components/workInput.vue` 迁移而来，
 * Element Plus → 本仓库 Base UI/shadcn 组件。与 Vue 版的两点主要差异：
 *
 * 1. Vue 版通过 `defineExpose(openDialog / tableData / handleClose)` 命令式驱动，
 *    父组件回读子组件内部 `tableData`。这里改为受控：`open` 由父组件持有，
 *    编辑结果经 {@link WorkInputProps.onSubmit} 回传。
 * 2. Vue 版参数类型下拉的 value 是「类型名称」这个显示字符串，并靠字符串相等反查
 *    code。i18n 下显示文案会随语言漂移，所以这里下拉 value 一律用 code，
 *    只在渲染时 `t()`。
 *
 * 密码行提交前做 AES-128-ECB 加密（Vue 版在父组件 `manualTriggerBtn` 里做），
 * 这里连同提交入参的组装一起收进 {@link WorkInput} 的 `handleSubmit`。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download } from "lucide-react";

import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "@/components/ui/autocomplete";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { toast } from "@/components/ui/sonner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { downloadBlob } from "@/react-app/domains/session/bundle/download";
import { StaffApiError, staffApiBaseUrl, staffFetchBlob } from "../staff-http";
import {
  getDownloadUrl,
  selectEnabledShareParams,
  upload,
} from "../staff-api";
import replaceIcon from "../assets/icon-replace.png";
import { encryptNodeVersion } from "../utils";

/* 表格网格线/行高/滚动条 + 本域配色 token。在这里 import 而不是从
   app/index.css @import:样式随组件走,删掉本域即删掉样式。纯原生 CSS 且不含
   @layer,无层样式压得过 Tailwind 的 @layer utilities,与打包顺序无关。 */
import "../staff.css";

/* -------------------------------------------------------------------------- */
/* 参数类型：单一事实来源                                                      */
/* -------------------------------------------------------------------------- */

/** 参数类型 code。替代 Vue 版散落在模板里的 `[5, 6, 8, 14]` 等魔法数字。 */
export const PARAM_TYPE = {
  USERNAME: 0,
  PASSWORD: 2,
  MULTI_SELECT: 5,
  SINGLE_SELECT: 6,
  ARRAY: 7,
  FILE: 8,
  SHARED_VAR: 9,
  STRING: 10,
  NUMBER: 11,
  BOOLEAN: 12,
  PARAM_FILE: 14,
} as const;

/** code → i18n key。替代 Vue 版的 `typeNameList`。 */
const PARAM_TYPE_LABEL_KEYS: Record<number, string> = {
  [PARAM_TYPE.USERNAME]: "workInput.paramType.username",
  [PARAM_TYPE.PASSWORD]: "workInput.paramType.password",
  [PARAM_TYPE.MULTI_SELECT]: "workInput.paramType.multiSelect",
  [PARAM_TYPE.SINGLE_SELECT]: "workInput.paramType.singleSelect",
  [PARAM_TYPE.ARRAY]: "workInput.paramType.array",
  [PARAM_TYPE.FILE]: "workInput.paramType.file",
  [PARAM_TYPE.SHARED_VAR]: "workInput.paramType.sharedVar",
  [PARAM_TYPE.STRING]: "workInput.paramType.string",
  [PARAM_TYPE.NUMBER]: "workInput.paramType.number",
  [PARAM_TYPE.BOOLEAN]: "workInput.paramType.boolean",
  [PARAM_TYPE.PARAM_FILE]: "workInput.paramType.paramFile",
};

function paramTypeLabel(paramType: number): string {
  const key = PARAM_TYPE_LABEL_KEYS[paramType];
  return key ? t(key) : String(paramType);
}

/** 类型不可切换（Vue: `[5, 6, 8, 14].includes(...)` 时只展示纯文本）。 */
const LOCKED_PARAM_TYPES: readonly number[] = [
  PARAM_TYPE.MULTI_SELECT,
  PARAM_TYPE.SINGLE_SELECT,
  PARAM_TYPE.FILE,
  PARAM_TYPE.PARAM_FILE,
];

/** 可与共享变量互换的类型（Vue: `[0, 2, 7, 10, 11, 12].includes(...)`）。 */
const SWAPPABLE_PARAM_TYPES: readonly number[] = [
  PARAM_TYPE.USERNAME,
  PARAM_TYPE.PASSWORD,
  PARAM_TYPE.ARRAY,
  PARAM_TYPE.STRING,
  PARAM_TYPE.NUMBER,
  PARAM_TYPE.BOOLEAN,
];

/** 共享变量行可切换到的全部类型（Vue: `paramType == 9` 分支的 typeOption）。 */
const SHARED_VAR_SWAP_TYPES: readonly number[] = [
  PARAM_TYPE.USERNAME,
  PARAM_TYPE.PASSWORD,
  PARAM_TYPE.ARRAY,
  PARAM_TYPE.SHARED_VAR,
  PARAM_TYPE.STRING,
  PARAM_TYPE.NUMBER,
  PARAM_TYPE.BOOLEAN,
];

/** 纯文本输入（Vue: `[0, 7, 10].includes(...)`）。 */
const TEXT_INPUT_PARAM_TYPES: readonly number[] = [
  PARAM_TYPE.USERNAME,
  PARAM_TYPE.ARRAY,
  PARAM_TYPE.STRING,
];

function isFileParam(paramType: number): boolean {
  return paramType === PARAM_TYPE.FILE || paramType === PARAM_TYPE.PARAM_FILE;
}

/** 上传白名单（沿用 Vue 版 formatArr）。 */
const UPLOAD_FORMATS: readonly string[] = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "pdf",
  "doc",
  "docx",
  "ppt",
  "pptx",
  "txt",
  "xlsx",
  "xls",
  "rar",
  "zip",
  "ipa",
  "nupkg",
  "csv",
  "html",
];

/** 参数文件（type 14）的更窄白名单（沿用 Vue 版 formatArrSkill）。 */
const PARAM_FILE_FORMATS: readonly string[] = ["xls", "xlsx", "csv", "html"];

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_FILE_NAME_LENGTH = 50;
const MAX_NUMBER_LENGTH = 100;
/** 共享变量筛选防抖（沿用 Vue 版的 1s）。 */
const SHARED_VAR_SEARCH_DEBOUNCE_MS = 1000;

/* -------------------------------------------------------------------------- */
/* 类型                                                                        */
/* -------------------------------------------------------------------------- */

export type WorkInputPageState = "view" | "start" | "edit";

/** 后端返回的参数行。 */
export interface WorkInputRow {
  id: number;
  paramId: string;
  paramName: string;
  paramType: number;
  paramValue: string | string[];
  paramDesc: string;
  /** 2 = 运行前替换，1 = 否。 */
  paramClass: number;
  paramOption: string | string[];
  filePath: string | null;
  /** 文件类型参数是否已上传完成。 */
  uploadFlag?: boolean;
}

/** 弹窗内部的行草稿：规范化后的值 + 纯 UI 状态。 */
interface DraftRow extends WorkInputRow {
  /** 多选/单选的选项数组（后端可能给逗号分隔字符串）。 */
  options: string[];
  /** 多选在 view 态下的 tooltip 明细。 */
  tooltipOption: string[];
  /** 类型首次切换前的原值，用于切回时还原。 */
  oldParamType: number;
  oldParamValue: string | string[];
  firstChange: boolean;
  replace: boolean;
  errorFlag: boolean;
  /** 上传进度 0-100；null 表示当前未在上传。 */
  percent: number | null;
}

/** 共享变量下拉项。 */
interface SharedVariable {
  id: number;
  nameEn: string;
}

/** 手动触发接口的入参（Vue: `manualTriggerBtn` 里组装的 `param`）。 */
export interface ManualTriggerParam {
  employeeId: number;
  paramList: WorkInputRow[];
}

export interface WorkInputProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 参数行。仅在 `open` 由 false → true 时读取一次做初始化。 */
  workInputList: WorkInputRow[];
  /** 手动触发的目标员工 id（Vue: `workInputId.id`）。 */
  employeeId: number;
  pageState: WorkInputPageState;
  /** 校验通过后回传手动触发入参；关闭弹窗由父组件决定。 */
  onSubmit: (param: ManualTriggerParam) => void;
}

/* -------------------------------------------------------------------------- */
/* 后端接口                                                                    */
/* -------------------------------------------------------------------------- */

/** 共享变量列表分页（Vue: sharedPageNum / sharedPageSize，Vue 里没有翻页入口，恒取第一页）。 */
const SHARED_VAR_PAGE_NUM = 1;
const SHARED_VAR_PAGE_SIZE = 100;

/**
 * 拉取可用共享变量列表（Vue: `workInput.vue` → `getSharingInfo`）。
 *
 * ⚠️ 用户信息字段暂缺。Vue 版入参里还有三个字段取自
 * `useStore().getUserInfoObj()`：
 *     userId:  userInfo.id
 *     deptId:  userInfo.orgId
 *     orgPath: userInfo.orgPath
 * 本仓库的登录态 `MobileWorkAccount`（domains/auth/mobilework-client.ts）只有
 * id / username / displayName / role / email / phoneNumber，没有 orgId / orgPath，
 * 故这三项先注释掉。后续补上用户信息出口后取消注释即可 —— 在此之前，后端按
 * 组织权限过滤的结果可能与 Vue 版不一致（很可能返回空列表）。
 */
async function fetchSharedVariables(nameEn: string): Promise<SharedVariable[]> {
  const params = {
    nameEn,
    // TODO(用户信息): 等登录态补齐 orgId / orgPath 后放开这三项。
    // userId: userInfo.id,
    // deptId: userInfo.orgId,
    // orgPath: userInfo.orgPath,
    pageNum: SHARED_VAR_PAGE_NUM,
    pageSize: SHARED_VAR_PAGE_SIZE,
  };

  // Vue 里 `sharedPageNum == 1` 时先清空再 concat；这里恒为第一页，
  // 等价于直接用返回值整体替换，故调用方 setSharedVariables(list) 即可。
  const res: any = await selectEnabledShareParams(params);
  const data = res?.data;
  return Array.isArray(data) ? (data as SharedVariable[]) : [];
}

/**
 * 上传参数文件。等价 Vue 版 `changeUpload` 里的 `upload(formData)`。
 *
 * Vue: formData.append('multipartFile', File.raw)，成功后取 `res.data.fileUrl`。
 * 非 200 由 `staffRequest` 抛 `StaffApiError`，调用方 catch 后提示「上传失败」——
 * 与 Vue 版 `res.code != 200` 分支同一效果。
 */
async function uploadParamFile(file: File): Promise<{ filePath: string } | null> {
  const formData = new FormData();
  formData.append("multipartFile", file);
  const res: any = await upload(formData);
  const filePath = res?.data?.fileUrl;
  return filePath ? { filePath } : null;
}

/**
 * 解析文件下载地址。等价 Vue 版 `handleFileDownload` 里的前两行。
 *
 * Vue: `getBaseUrl() + JSON.parse(res.data).path` —— `res.data` 是 JSON 字符串。
 * 这里的基址用 {@link staffApiBaseUrl}（Vue 的 getBaseUrl 等价物，都是 staff 服务前缀）。
 */
async function resolveDownloadUrl(filePath: string): Promise<string | null> {
  const res: any = await getDownloadUrl({ filePath });
  if (typeof res?.data !== "string") return null;
  const path = JSON.parse(res.data)?.path;
  if (!path) return null;
  // staffApiBaseUrl 是 async，必须 await 后再拼接；此前漏了 await，
  // 拼出 "[object Promise]/..." 的坏地址，网关返回的错误体被当成文件存盘。
  const base = await staffApiBaseUrl();
  return `${base}${path}`;
}

/**
 * 参数文件保存结果：写盘完成 / 用户取消了保存对话框 / 环境不支持 File
 * System Access API 时退化为 anchor 下载（完成时机不可感知）。
 */
type ParamFileSaveResult = "saved" | "cancelled" | "fallback";

// lib.dom 有 FileSystemFileHandle/FileSystemWritableFileStream 类型但没有
// `window.showSaveFilePicker`（File System Access API），这里补一个最小签名。
type ShowSaveFilePicker = (options: {
  suggestedName?: string;
}) => Promise<FileSystemFileHandle>;

/**
 * 把下载好的参数文件写盘，等文件真正写完才 resolve，保证「下载成功」提示
 * 不会抢在保存对话框/写盘完成之前弹出（`downloadBlob` 只触发 anchor.click
 * 就返回，拿不到完成时机）。
 *
 * 优先走 File System Access API（Electron/Chromium 支持）：用户选保存位置，
 * `createWritable().write().close()` 逐级 await。API 不可用（Firefox/Safari）
 * 或调用被拒（如点击的 transient activation 在下载期间过期）时退化为
 * `downloadBlob`，文件仍能到达用户，但完成时机不可知，此时不发成功提示。
 */
async function saveParamFile(blob: Blob, fileName: string): Promise<ParamFileSaveResult> {
  if (typeof window === "undefined") return "fallback";
  const picker = (window as { showSaveFilePicker?: ShowSaveFilePicker }).showSaveFilePicker;
  if (typeof picker !== "function") {
    downloadBlob(blob, fileName);
    return "fallback";
  }
  let handle: FileSystemFileHandle;
  try {
    handle = await picker({ suggestedName: fileName });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return "cancelled";
    }
    downloadBlob(blob, fileName);
    return "fallback";
  }
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
  return "saved";
}

/* -------------------------------------------------------------------------- */
/* 工具                                                                        */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/* 规范化                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 后端选项可能是逗号分隔字符串，统一成数组并去掉空项。
 *
 * 非下拉类型的行 `paramOption` 可能是 null（密码类还会塞密文），所以这里对
 * 非字符串/非数组一律返回空数组 —— 对齐 Vue `init()` 的 `typeof === 'string'` 守卫。
 */
function toOptionList(paramOption: unknown): string[] {
  const list = Array.isArray(paramOption)
    ? paramOption
    : typeof paramOption === "string"
      ? paramOption.split(",")
      : [];
  return list.map((item) => String(item).trim()).filter((item) => item !== "");
}

/** 多选值：后端可能给 `a,b` 字符串（中英文逗号都要吃）。 */
function toMultiValue(paramValue: string | string[]): string[] {
  const list = Array.isArray(paramValue)
    ? paramValue
    : String(paramValue ?? "").split(/[,，]/);
  return list.map((item) => String(item).trim()).filter((item) => item !== "");
}

function asText(paramValue: string | string[]): string {
  return Array.isArray(paramValue) ? paramValue.join(",") : paramValue;
}

/** 提交前拿草稿副本用（Vue: `@/ts/utils/commom/common` 的 deepClone）。 */
function deepClone<T>(obj: T): T {
  if (obj === null || typeof obj !== "object") return obj;

  const clone: Record<string, unknown> = Array.isArray(obj)
    ? ([] as unknown as Record<string, unknown>)
    : {};

  for (const key in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
    clone[key] = deepClone((obj as Record<string, unknown>)[key]);
  }

  return clone as T;
}

/**
 * 把后端行规范化为弹窗草稿。等价 Vue 版的 `init()`，但不改写入参。
 *
 * 多选在 view 态保留原字符串（配合计数气泡展示），edit 态转数组供 Select 使用 ——
 * 与 Vue 版同一分歧行为，避免 view 下的原样回显被 trim 掉。
 */
function toDraftRows(
  rows: WorkInputRow[],
  pageState: WorkInputPageState,
): DraftRow[] {
  const isView = pageState === "view";

  return rows.map((row) => {
    const options = toOptionList(row.paramOption);
    const isMulti = row.paramType === PARAM_TYPE.MULTI_SELECT;
    const isSingle = row.paramType === PARAM_TYPE.SINGLE_SELECT;

    // 单选值要 trim（Vue: init() 里 [5, 6] 都走 split → map(trim) → join）。
    // 选项列表在 toOptionList 里已经 trim 过，值不 trim 就匹配不上、下拉回显空白。
    const paramValue: string | string[] = isMulti
      ? isView
        ? row.paramValue
        : toMultiValue(row.paramValue)
      : isSingle
        ? asText(row.paramValue).trim()
        : row.paramValue;

    return {
      ...row,
      options,
      tooltipOption: isMulti && isView ? toMultiValue(row.paramValue) : [],
      oldParamType: row.paramType,
      oldParamValue: paramValue,
      firstChange: true,
      // Vue: paramClass === 2 → replace
      replace: row.paramClass === 2,
      errorFlag: false,
      percent: null,
      paramValue,
    };
  });
}

/** 空值判定：多选看数组长度，其余看 trim 后的字符串。 */
function isEmptyValue(paramValue: string | string[]): boolean {
  if (Array.isArray(paramValue)) return paramValue.length === 0;
  return paramValue.trim() === "";
}

function fileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot < 0 ? "" : fileName.slice(dot + 1).toLowerCase();
}

function fileBaseName(fileName: string): string {
  const parts = fileName.split(".");
  return parts.length > 1 ? parts.slice(0, -1).join(".") : fileName;
}

/* -------------------------------------------------------------------------- */
/* 单元格样式                                                                  */
/* -------------------------------------------------------------------------- */

/** 表格内控件统一「无边框 + 灰底 + 4px 圆角」，对齐 Vue 版覆盖 el-input/el-select 的那段 SCSS。 */
// 注:字号要连 sm:/md: 断点一起写死 —— Input 基类带 `sm:text-sm md:text-sm`,
// 只给 text-[12px] 会在 ≥640px 视口被断点变体覆盖回 14px。
const FIELD_CLASS =
  "h-[30px] w-full rounded-[4px] border-none bg-[var(--mw-gray-9)] dark:bg-[var(--mw-work-input-field-bg)] px-2 text-[12px] sm:text-[12px] md:text-[12px] text-[var(--mw-gray-1)] shadow-none ring-0 before:shadow-none focus-visible:ring-0";

/** 表头单元格：五列只差 min-w,其余(字号/字重/内边距/深色字色)统一走这里。 */
const HEAD_CLASS =
  "py-3 text-[12px] font-semibold text-[var(--mw-gray-1)] dark:text-[var(--mw-work-input-header-text)]";

const ELLIPSIS_CLASS = "block overflow-hidden text-ellipsis whitespace-nowrap";

/**
 * 参数类型 / 参数名称 / 参数描述三列的宽度上限。
 *
 * 必须压在单元格「内部」元素上,压在 td 上没用:表格是 auto layout,Chromium 对
 * 表格单元格的 max-width 只当建议,内容的 max-content 照样把列顶宽。而内部块元素
 * 的 max-content 贡献会被自身 max-width 截断,列宽才跟着收住 —— 于是
 * ELLIPSIS_CLASS 的 overflow-hidden 有了可溢出的边界,省略号才会出现。
 *
 * 数值取自表头的 min-w:名称 150 / 描述 240(描述列表头 min-w 是 180,240 是留给
 * 正文的上限,列宽会取两者较大的)。类型列 100 刚够放「共享变量」+ 下拉箭头。
 */
const COL_TYPE_MAX_W = "max-w-[100px]";
const COL_NAME_MAX_W = "max-w-[150px]";
const COL_DESC_MAX_W = "max-w-[240px]";

/**
 * 文件参数的图标尺寸（下载 14px,替换 12px）。
 *
 * - 按钮要跟着图标尺寸收 —— `size="icon-sm"` 是 32px 见方，会在图标四周各留 9px，
 *   外层 `gap-2` 的 8px 就不再是两个图标之间的实际间距。
 * - 图标上必须显式写尺寸 —— Button 基类的 `[&_svg:not([class*='size-'])]:size-4`
 *   特异性比 `[&_svg]` 后代选择器高，只有在元素上带 `size-*` 才能让它不匹配。
 * - 按钮要带 `border-0` —— 基类有 `border border-transparent`，box-sizing 是
 *   border-box，`size-[12px]` 的按钮内容区实际只有 10px，图标会被压小/顶出去。
 * - `<img>` 还要额外 `shrink-0 max-w-none`，两个独立机制都会把它钉在内容区宽度上：
 *   基类的 `[&_svg]:shrink-0` 只匹配 svg，img 会按 flex 默认 `shrink:1` 收缩；
 *   preflight 的 `img,video{max-width:100%}` 也会截断它（`size-*` 设的是 width，
 *   压不住 max-width）。而 `height` 能被 `size-*` 盖住 —— 少了这两个类的结果是
 *   宽被截、高不变，图标被拉扁而不只是变小。
 */
const FILE_DOWNLOAD_SIZE = "size-[14px]";
const FILE_REPLACE_SIZE = "size-[12px]";
const FILE_ICON_BUTTON_CLASS = "border-0";
const FILE_IMG_CLASS = "shrink-0 max-w-none";

/**
 * 文件上传进度条。Progress 的 className 落在 Root 上,轨道和填充条只能靠
 * data-slot 后代选择器够到(不改公共组件)。
 *
 * 两条覆盖的主题范围故意不一样:
 * - 轨道只覆盖深色。基类 bg-muted 深色解析成 --slate-3(#212225),压在 #4b4c50 的
 *   控件底上是一道死黑的槽;浅色的 #f0f0f3 本来就正常,不动。
 * - 填充条深浅都覆盖。基类 bg-primary 浅色恰好就是 var(--mw-brand),深色却被换成
 *   var(--blue-10)(#3b9eff),和弹窗里其他品牌色元素(确认按钮、下载图标)的
 *   #1890ff 不是一个蓝。直接写死 --mw-brand,浅色是等值空转,同时也不再依赖
 *   「--primary 浅色仍然指向 --mw-brand」这个巧合。
 */
const PROGRESS_CLASS =
  "w-16 shrink-0 [&_[data-slot=progress-track]]:dark:bg-[var(--mw-work-input-surface)] [&_[data-slot=progress-indicator]]:bg-[var(--mw-brand)]";

/**
 * 弹窗底部按钮样式。数智员工下的几个弹窗（工作输入、手动触发状态提示）共用，
 * 所以放在这里导出而不是各写一份 —— 改一处即可全部跟着变。
 *
 * 取消按钮的底色和悬浮色走 `--mw-work-input-cancel-bg` / `cancel-hover` token
 * (index.css 里明暗主题各定义了一份):浅色白底、深色是抬升色 #4b4c50(和表头/
 * 控件同色,避免纯白在 #3a3b3f 上晃眼,同时也解决了弹窗近白文字色写在白底上
 * 看不见的问题)。
 *
 * 确认按钮的 `hover:bg-[...]/80` 是必要的:Button 的 default 变体自带
 * `hover:bg-foreground/80`,不覆盖会在悬浮时跳回主题色。
 *
 * 确认按钮要「无边框」,需要三件事一起做: `border-0` 去掉 Button 基类的
 * `border border-transparent` 和 outline 变体的 `border-border`; `shadow-none`
 * 去掉 `shadow-xs/5` 的外沿投影; `before:shadow-none` 去掉变体用伪元素画的那条
 * 1px 内高光(不清掉仍会看到一条边)。焦点环走 `focus-visible:ring-3`,不受影响。
 *
 * 取消按钮只在浅色下描边(--mw-work-input-cancel-border,深色是 transparent)。
 * hover 态要重写两遍: outline 变体的 `hover:border-foreground/20` 和
 * `dark:hover:border-input/80` 修饰符不同,tailwind-merge 当两个独立冲突组处理,
 * 只写一条压不住另一条,悬浮时边框会跳色。
 */
export const DIALOG_CANCEL_BUTTON_CLASS =
  "h-10 w-[180px] rounded-[4px] border border-[var(--mw-work-input-cancel-border)] bg-clip-border bg-[var(--mw-work-input-cancel-bg)] px-4 py-[11px] text-[var(--mw-gray-1)] shadow-none before:shadow-none hover:border-[var(--mw-work-input-cancel-border)] dark:hover:border-[var(--mw-work-input-cancel-border)] hover:bg-[var(--mw-work-input-cancel-hover)]";
export const DIALOG_CONFIRM_BUTTON_CLASS =
  "h-10 w-[180px] rounded-[4px] border-0 bg-[var(--mw-brand)] px-4 py-[11px] text-white shadow-none before:shadow-none hover:bg-[var(--mw-brand)]/80";

/**
 * 弹窗外观（底色 + 关闭按钮）。和上面的按钮常量一样，数智员工下的几个弹窗共用，
 * 尺寸/布局各自在调用点补。
 *
 * 关闭按钮的底色和圆角由 DialogContent 内部写死（bg-secondary + rounded-4xl），
 * 这里用 data-slot 选择器就近覆盖，不动共享的 dialog.tsx。
 */
export const DIALOG_SURFACE_CLASS =
  "rounded-[8px] dark:bg-[var(--mw-work-input-surface)] [&_[data-slot=dialog-close]]:rounded-none [&_[data-slot=dialog-close]]:bg-transparent [&_[data-slot=dialog-close]]:hover:bg-transparent";

/** 弹窗标题：字号各弹窗自定（工作输入 20px / 状态提示 18px），字重和配色统一。 */
export const DIALOG_TITLE_CLASS =
  "font-medium text-[var(--mw-gray-1)] dark:text-[var(--mw-work-input-title)]";

/**
 * 弹窗底部按钮区：清掉 DialogFooter 自带的 border-t 分割线和 bg-muted/20 色带。
 * `rounded-b-[8px]` 必须跟着 DIALOG_SURFACE_CLASS 一起改:DialogFooter 自带
 * `rounded-b-4xl`,而它用 `-mx-6 -mb-6` 顶到弹窗边缘,自己那层背景的圆角要和外壳
 * 对齐,不然浅色下底部两角会露出一圈错位的灰。
 */
export const DIALOG_FOOTER_CLASS =
  "rounded-b-[8px] border-t-0 sm:justify-center dark:bg-transparent";

/** 计数气泡：多选的「已选 N 项」。 */
function CountBadge({ count }: { count: number }) {
  return (
    <span className="ms-auto inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--mw-brand-bg)] text-[12px] leading-5 text-[var(--mw-brand)] dark:bg-[var(--mw-work-input-count-bg)] dark:text-[var(--mw-work-input-count-text)]">
      {count}
    </span>
  );
}

/**
 * 超长文本 + hover 全文 tooltip。
 *
 * `tooltip={false}` 只保留省略号,不挂浮层 —— 参数名称/参数描述两列按设计要求
 * 不出现 hover 全文。空值占位和省略号样式仍走这里,避免在调用点复制一份。
 */
function EllipsisText({
  text,
  tooltip = true,
  className,
}: {
  text: string;
  tooltip?: boolean;
  className?: string;
}) {
  if (text === "") return <span className="text-[var(--mw-gray-4)]">—</span>;
  if (!tooltip) {
    return (
      <span className={cn(ELLIPSIS_CLASS, "cursor-default", className)}>
        {text}
      </span>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className={cn(ELLIPSIS_CLASS, "cursor-default", className)} />
        }
      >
        {text}
      </TooltipTrigger>
      <TooltipContent align="start" side="top" className="max-w-sm break-all">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

/* -------------------------------------------------------------------------- */
/* 组件                                                                        */
/* -------------------------------------------------------------------------- */

export function WorkInput({
  open,
  onOpenChange,
  workInputList,
  employeeId,
  pageState,
  onSubmit,
}: WorkInputProps) {
  /**
   * 共享变量下拉数据每个组件实例只拉一次（Vue: `init()` 里的 `getShareInfoFlag`）。
   *
   * Vue 那个标记是 data 上的 ref，赋值即生效；React 的 setState 要等下次渲染才可见，
   * 而这里是在同一个 effect 内同步读写，所以必须用 useRef。
   */
  const getShareInfoFlagRef = useRef(false);
  const [uploadFlagObj, setUploadFlagObj] = useState<Record<number, boolean>>({});

  const [rows, setRows] = useState<DraftRow[]>([]);
  const [sharedVariables, setSharedVariables] = useState<SharedVariable[]>([]);
  const [sharedLoaded, setSharedLoaded] = useState(false);
  /** 共享变量下拉的搜索词，按行 id 存；无键表示未在搜索（输入框回显已选值）。 */
  const [sharedQuery, setSharedQuery] = useState<Record<number, string>>({});
  const sharedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 每行一个隐藏 file input，用于「替换文件」。 */
  const fileInputsRef = useRef<Record<number, HTMLInputElement | null>>({});

  const isView = pageState === "view";
  const isStart = pageState === "start";
  /** view / start 都只读（Vue: `['view', 'start'].includes(pageState)`）。 */
  const readOnlyType = isView || isStart;

  const loadSharedVariables = useCallback(async (nameEn: string) => {
    try {
      const list = await fetchSharedVariables(nameEn);
      setSharedVariables(list);
    } catch (error) {
      // Vue: res.code == 202 → '共享变量查询异常!'。这里非 200 一律由
      // staffRequest 抛 StaffApiError，故同一提示放在 catch。
      setSharedVariables([]);
      toast.error(
        error instanceof StaffApiError && error.message
          ? error.message
          : t("workInput.shared.query_failed"),
      );
    } finally {
      // 失败也要置位，否则下拉每次展开都会重复请求。
      setSharedLoaded(true);
    }
  }, []);

  // open 由 false → true 时初始化草稿（等价 Vue 的 openDialog → init）
  useEffect(() => {
    if (!open) return;
    setRows(toDraftRows(workInputList, pageState));
    setSharedQuery({});
    // Vue: init() 里 uploadFlags[item.id] = false —— 每行都从「未上传」开始
    setUploadFlagObj({});

    // Vue: init() 撞到 paramType == 9 的行时调 getSharingInfo()，由 getShareInfoFlag
    // 限成每个实例只拉一次。sharedVariables 与该标记都随组件实例存活、不随弹窗开合
    // 清空 —— 所以这里既不重置 sharedVariables，也不重复请求。
    if (
      !getShareInfoFlagRef.current &&
      workInputList.some((row) => row.paramType === PARAM_TYPE.SHARED_VAR)
    ) {
      getShareInfoFlagRef.current = true;
      void loadSharedVariables("");
    }
    // workInputList / pageState 只在打开这一刻取值，故意不入依赖，避免父组件
    // 每次重渲染都把用户的编辑冲掉。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 卸载时清掉防抖定时器
  useEffect(() => {
    return () => {
      if (sharedTimerRef.current) clearTimeout(sharedTimerRef.current);
    };
  }, []);

  const updateRow = useCallback((id: number, patch: Partial<DraftRow>) => {
    setRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  }, []);

  /** 编辑值时顺带清掉该行的空值报错。 */
  const setValue = useCallback(
    (id: number, paramValue: string | string[]) => {
      updateRow(id, { paramValue, errorFlag: false });
    },
    [updateRow],
  );

  /** 共享变量筛选：防抖后重新拉列表（Vue: sharedFilterMethod）。 */
  const searchSharedVariables = useCallback(
    (keyword: string) => {
      if (sharedTimerRef.current) clearTimeout(sharedTimerRef.current);
      sharedTimerRef.current = setTimeout(() => {
        void loadSharedVariables(keyword);
      }, SHARED_VAR_SEARCH_DEBOUNCE_MS);
    },
    [loadSharedVariables],
  );

  /**
   * 切换参数类型。切回原类型时还原原值，否则清空
   * （Vue: visibleParamType 记录旧值 + changeParamType）。
   */
  const changeParamType = useCallback(
    (row: DraftRow, nextType: number) => {
      const oldParamType = row.firstChange ? row.paramType : row.oldParamType;
      const oldParamValue = row.firstChange
        ? row.paramValue
        : row.oldParamValue;
      const backToOrigin = nextType === oldParamType;

      updateRow(row.id, {
        paramType: nextType,
        oldParamType,
        oldParamValue,
        firstChange: false,
        errorFlag: false,
        paramValue: backToOrigin
          ? oldParamValue
          : nextType === PARAM_TYPE.MULTI_SELECT
            ? []
            : "",
      });

      if (nextType === PARAM_TYPE.SHARED_VAR && !sharedLoaded) {
        void loadSharedVariables("");
      }
    },
    [updateRow, sharedLoaded, loadSharedVariables],
  );

  /** 运行前替换：勾选同时同步 paramClass（Vue: changeCheck）。 */
  const changeReplace = useCallback(
    (row: DraftRow, checked: boolean) => {
      updateRow(row.id, { replace: checked, paramClass: checked ? 2 : 1 });
    },
    [updateRow],
  );

  /** 数值输入限长 100（Vue: handleParam）。 */
  const changeNumber = useCallback(
    (row: DraftRow, raw: string) => {
      setValue(
        row.id,
        raw.length > MAX_NUMBER_LENGTH ? raw.slice(0, MAX_NUMBER_LENGTH) : raw,
      );
    },
    [setValue],
  );

  /** 选择文件 → 校验 → 上传（Vue: changeUpload）。 */
  const changeUpload = useCallback(
    async (row: DraftRow, file: File) => {
      if (fileBaseName(file.name).length > MAX_FILE_NAME_LENGTH) {
        toast.error(
          t("workInput.upload.name_too_long", { max: MAX_FILE_NAME_LENGTH }),
        );
        return;
      }
      if (file.size === 0) {
        toast.error(t("workInput.upload.empty_file"));
        return;
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        toast.error(t("workInput.upload.too_large"));
        return;
      }

      const ext = fileExtension(file.name);
      const allowed =
        row.paramType === PARAM_TYPE.PARAM_FILE
          ? PARAM_FILE_FORMATS
          : UPLOAD_FORMATS;
      if (!allowed.includes(ext)) {
        toast.error(
          t("workInput.upload.bad_format", { formats: allowed.join(", ") }),
        );
        return;
      }

      // Vue: 上传前置状态。uploadFlagObj[id] 同时驱动进度条和「确认」按钮的禁用，
      // 所以下面每条出口都必须把它复位，否则弹窗会被永久锁住。
      updateRow(row.id, { percent: 0, errorFlag: false });
      setUploadFlagObj((prev) => ({ ...prev, [row.id]: true }));

      try {
        const result = await uploadParamFile(file);
        if (!result) {
          // Vue: res.code != 200 → '上传失败，请重试'
          toast.error(t("workInput.upload.failed"));
          setUploadFlagObj((prev) => ({ ...prev, [row.id]: false }));
          return;
        }
        // Vue: 上传成功后更新行数据
        updateRow(row.id, {
          paramValue: file.name,
          filePath: result.filePath,
          percent: 100,
        });
        toast.success(t("workInput.upload.success"));
        // Vue: 1s 后隐藏进度条
        // （Vue 还会清 uploadPartCount，那是被注释掉的分片上传遗留字段，这里不带）
        setTimeout(() => {
          setUploadFlagObj((prev) => ({ ...prev, [row.id]: false }));
          updateRow(row.id, { percent: 0 });
        }, 1000);
      } catch {
        toast.error(t("workInput.upload.failed"));
        setUploadFlagObj((prev) => ({ ...prev, [row.id]: false }));
      }
    },
    [updateRow],
  );

  /**
   * 是否有文件正在上传 —— 有则禁用「确认」，避免提交到还没写回的旧 filePath。
   *
   * Vue 版本来打算用 `emit('btnDisabled', ...)` 做这件事，但那两行躺在被注释掉的
   * 分片上传代码里（workInput.vue:535 / :562），实际从未生效。
   */
  const isUploading = useMemo(
    () => Object.values(uploadFlagObj).some(Boolean),
    [uploadFlagObj],
  );

  /** 下载已上传的参数文件（Vue: handleFileDownload）。 */
  const handleDownload = useCallback(async (row: DraftRow) => {
    if (!row.filePath) return;
    try {
      const url = await resolveDownloadUrl(row.filePath);
      if (!url) {
        toast.error(t("workInput.download.failed"));
        return;
      }
      // 必须走 staffFetchBlob（桌面端经 assets:fetch 主进程代理注入 token 并规避
      // CORS；裸 fetch 在打包后的 app 里会被网关跨域拦截，导致「下载失败」）
      const blob = await staffFetchBlob(url);
      // saveParamFile 走 File System Access API，等文件真正写盘后才 resolve，
      // 「下载成功」提示不会抢在保存对话框/写盘完成之前弹出；用户取消保存
      // 对话框时静默返回 cancelled；环境不支持该 API 时退化为 anchor 下载，
      // 完成时机不可感知，此时不发成功提示。
      const result = await saveParamFile(blob, asText(row.paramValue));
      if (result === "saved") {
        toast.success(t("workInput.download.success"));
      }
    } catch {
      toast.error(t("workInput.download.failed"));
    }
  }, []);

  /**
   * 提交：等价 Vue 版父组件的 `manualTriggerBtn(row, arr, 1)`。
   *
   * Vue 版的处理顺序：
   * 1. `deepClone(tableData)` —— 拿弹窗内草稿的副本，避免加密后的密文回显到表格。
   * 2. 多选（paramType 5）的数组值 `join(',')` 拼回字符串。
   * 3. 密码（paramType 2）且值被改过（`paramOption != paramValue`）时 AES 加密，
   *    key = `paramId + paramName + paramType`，不足 16 位就从头循环补齐；
   *    密文同时写回 `paramValue` 和 `paramOption`。
   * 4. 用 id 匹配把 `paramValue` / `filePath`（密码额外带 `paramOption`）
   *    回填到原始 `workInputList`，其余字段保持接口返回的原值。
   * 5. `{ employeeId, paramList }` 组装后校验空值，有空值报错不提交。
   *
   * 与 Vue 版的唯一差异：第 4 步不写 props 里的对象，改为基于 `workInputList`
   * 生成一份新数组回传，避免静默改写父组件 state。
   */
  const handleSubmit = useCallback(() => {
    // Vue: let tableData = deepClone(workInputRef.value.tableData)
    const draft = deepClone(rows) as DraftRow[];

    // 加密后的值按 id 索引，供回填用
    const patches = new Map<
      number,
      { paramValue: string | string[]; filePath: string | null; paramOption?: string | string[] }
    >();

    draft.forEach((item) => {
      let paramValue = item.paramValue;
      let paramOption = item.paramOption;

      // Vue: paramType == 5 → paramValue.join(',')
      if (item.paramType === PARAM_TYPE.MULTI_SELECT && Array.isArray(paramValue)) {
        paramValue = paramValue.join(",");
      }

      // Vue: paramType == 2 且密码被改过才加密
      if (item.paramType === PARAM_TYPE.PASSWORD && paramOption !== paramValue) {
        // key = paramId + paramName + paramType，不足 16 位从头循环补齐
        const splitKeyList = `${item.paramId}${item.paramName}${item.paramType}`.split("");
        for (let index = 0; index < splitKeyList.length; index++) {
          if (splitKeyList.length < 16) {
            splitKeyList.push(splitKeyList[index]);
          }
        }
        const key = splitKeyList.join("");

        paramValue = encryptNodeVersion(asText(paramValue), key);
        paramOption = paramValue;
      }

      // Vue: arr.forEach 里只回填 paramValue / filePath（密码多带 paramOption）
      patches.set(item.id, {
        paramValue,
        filePath: item.filePath,
        ...(item.paramType === PARAM_TYPE.PASSWORD ? { paramOption } : {}),
      });
    });

    // Vue: param = { employeeId: row.id, paramList: arr }
    // arr 是接口返回的原始行，只有被 patch 的字段被覆盖
    const paramList: WorkInputRow[] = workInputList.map((row) => {
      const patch = patches.get(row.id);
      return patch ? { ...row, ...patch } : { ...row };
    });

    // Vue: paramList.some(item => ['', null, undefined].includes(item.paramValue))
    const invalidIds = new Set(
      paramList.filter((row) => isEmptyValue(row.paramValue)).map((row) => row.id),
    );
    setRows((prev) =>
      prev.map((row) => ({ ...row, errorFlag: invalidIds.has(row.id) })),
    );
    if (invalidIds.size > 0) {
      toast.error(t("workInput.error.value_required"));
      return;
    }

    onSubmit({ employeeId, paramList });
  }, [rows, workInputList, employeeId, onSubmit]);

  const showReplaceColumn = !isStart;

  const sharedVariableItems = useMemo(
    () =>
      sharedVariables.map((item) => ({
        label: item.nameEn,
        value: `${item.nameEn}|${item.id}`,
      })),
    [sharedVariables],
  );

  /* ---------------------------- 参数类型单元格 ---------------------------- */

  function renderParamType(row: DraftRow) {
    if (readOnlyType || LOCKED_PARAM_TYPES.includes(row.paramType)) {
      return (
        <span
          className={cn(
            ELLIPSIS_CLASS,
            "text-[var(--mw-gray-2)]",
            COL_TYPE_MAX_W
          )}
        >
          {paramTypeLabel(row.paramType)}
        </span>
      );
    }

    const swapTypes =
      row.oldParamType === PARAM_TYPE.SHARED_VAR ||
      row.paramType === PARAM_TYPE.SHARED_VAR
        ? SHARED_VAR_SWAP_TYPES
        : SWAPPABLE_PARAM_TYPES.includes(row.paramType)
          ? [row.paramType, PARAM_TYPE.SHARED_VAR]
          : [PARAM_TYPE.SHARED_VAR];

    return (
      <Select
        value={row.paramType}
        onValueChange={(next: number | null) => {
          if (next !== null) changeParamType(row, next);
        }}
      >
        <SelectTrigger size="sm" className={cn(FIELD_CLASS, COL_TYPE_MAX_W)}>
          {/* min-w-0 是必须的:flex-1 默认 min-width:auto,配上 whitespace-nowrap
              后最小尺寸就是整段文字宽,不加则这个 span 永不收缩,反过来把
              trigger 和整列顶宽。 */}
          <span className={cn(ELLIPSIS_CLASS, "min-w-0 flex-1 text-start")}>
            {paramTypeLabel(row.paramType)}
          </span>
        </SelectTrigger>
        <SelectContent align="start" className="text-[12px]">
          {swapTypes.map((type) => (
            <SelectItem key={type} value={type} className="text-[12px]">
              {paramTypeLabel(type)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  /* ------------------------- 参数值单元格（只读） ------------------------- */

  function renderViewValue(row: DraftRow) {
    // 多选：截断文本 + 计数气泡，气泡 hover 列出全部
    if (row.paramType === PARAM_TYPE.MULTI_SELECT) {
      const text = asText(row.paramValue).trim();
      return (
        <div className="flex items-center gap-1">
          <div className={cn(ELLIPSIS_CLASS, "min-w-0 flex-1")}>{text}</div>
          {text === "" ? null : (
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex" />}>
                <CountBadge count={row.tooltipOption.length} />
              </TooltipTrigger>
              <TooltipContent align="end" side="bottom">
                <div className="flex flex-col gap-0.5">
                  {row.tooltipOption.map((item, idx) => (
                    <span key={`${item}-${idx}`}>{item}</span>
                  ))}
                </div>
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      );
    }

    // 文件：文件名 + 下载
    if (isFileParam(row.paramType)) {
      const fileName = asText(row.paramValue);
      return (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <EllipsisText text={fileName} />
          </div>
          {/* 下载入口临时下线，恢复时解开注释即可。 */}
          {/* <Button
            variant="ghost"
            size="icon-sm"
            className={cn(FILE_DOWNLOAD_SIZE, FILE_ICON_BUTTON_CLASS)}
            disabled={!row.filePath}
            aria-label={t("workInput.action.download")}
            onClick={() => void handleDownload(row)}
          >
            <Download
              className={cn(FILE_DOWNLOAD_SIZE, "text-[var(--mw-brand)]")}
            />
          </Button> */}
        </div>
      );
    }

    // 密码：不显示明文
    if (row.paramType === PARAM_TYPE.PASSWORD) {
      return (
        <span className="tracking-widest text-[var(--mw-gray-2)]">
          ········
        </span>
      );
    }

    // 共享变量：值形如 `nameEn|id`，只展示 nameEn
    if (row.paramType === PARAM_TYPE.SHARED_VAR) {
      return <span>{asText(row.paramValue).split("|")[0]}</span>;
    }

    return <EllipsisText text={asText(row.paramValue)} />;
  }

  /* ------------------------- 参数值单元格（编辑） ------------------------- */
  // check
  function renderEditValue(row: DraftRow) {
    const value = row.paramValue;

    if (TEXT_INPUT_PARAM_TYPES.includes(row.paramType)) {
      return (
        <Input
          type="text"
          className={FIELD_CLASS}
          value={asText(value)}
          onChange={(event) =>
            setValue(row.id, event.currentTarget.value.trim())
          }
        />
      );
    }

    if (row.paramType === PARAM_TYPE.PASSWORD) {
      return (
        <Input
          type="password"
          className={FIELD_CLASS}
          value={asText(value)}
          onChange={(event) =>
            setValue(row.id, event.currentTarget.value.trim())
          }
        />
      );
    }

    if (row.paramType === PARAM_TYPE.SINGLE_SELECT) {
      return (
        <Select
          value={asText(value)}
          onValueChange={(next: string | null) => setValue(row.id, next ?? "")}
        >
          <SelectTrigger size="sm" className={FIELD_CLASS}>
            <span className={cn(ELLIPSIS_CLASS, "flex-1 text-start")}>
              {asText(value) || (
                <span className="text-[var(--mw-gray-4)]">
                  {t("workInput.placeholder.select")}
                </span>
              )}
            </span>
          </SelectTrigger>
          <SelectContent align="start" className="text-[12px]">
            {row.options.map((option, idx) => (
              <SelectItem
                key={`${option}-${idx}`}
                value={option}
                className="text-[12px]"
              >
                {option}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }

    // 多选：Base UI Select 的 multiple。回显走 trigger children，
    // 不用 Vue 版那种 #prefix slot + CSS 隐藏原生回显的 hack。
    if (row.paramType === PARAM_TYPE.MULTI_SELECT) {
      const selected = Array.isArray(value) ? value : toMultiValue(value);
      return (
        <Select
          multiple
          value={selected}
          onValueChange={(next: string[]) => setValue(row.id, next)}
        >
          <SelectTrigger size="sm" className={FIELD_CLASS}>
            <span className={cn(ELLIPSIS_CLASS, "min-w-0 flex-1 text-start")}>
              {selected.length === 0 ? (
                <span className="text-[var(--mw-gray-4)]">
                  {t("workInput.placeholder.select")}
                </span>
              ) : (
                selected.join(",")
              )}
            </span>
            {selected.length > 0 ? (
              <CountBadge count={selected.length} />
            ) : null}
          </SelectTrigger>
          <SelectContent align="start" className="text-[12px]">
            {row.options.map((option, idx) => (
              <SelectItem
                key={`${option}-${idx}`}
                value={option}
                className="text-[12px]"
              >
                {option}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }

    if (isFileParam(row.paramType)) {
      const fileName = asText(value);
      return (
        <div className="flex h-[30px] items-center gap-2 rounded-[4px] bg-[var(--mw-gray-9)] px-2 dark:bg-[var(--mw-work-input-field-bg)]">
          <div className={cn(ELLIPSIS_CLASS, "min-w-0 flex-1")}>{fileName}</div>

          {/* Vue: v-if="uploadFlagObj[scope.row.id]" */}
          {uploadFlagObj[row.id] ? (
            <Progress value={row.percent ?? 0} className={PROGRESS_CLASS} />
          ) : null}

          {/* 下载入口临时下线，恢复时解开注释即可。 */}
          {/* <Button
            variant="ghost"
            size="icon-sm"
            className={cn(FILE_DOWNLOAD_SIZE, FILE_ICON_BUTTON_CLASS)}
            disabled={!row.filePath}
            aria-label={t("workInput.action.download")}
            onClick={() => void handleDownload(row)}
          >
            <Download
              className={cn(FILE_DOWNLOAD_SIZE, "text-[var(--mw-brand)]")}
            />
          </Button> */}

          <input
            ref={(element) => {
              fileInputsRef.current[row.id] = element;
            }}
            type="file"
            className="hidden"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) void changeUpload(row, file);
              event.currentTarget.value = "";
            }}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn(FILE_REPLACE_SIZE, FILE_ICON_BUTTON_CLASS)}
            aria-label={t("workInput.action.replace")}
            onClick={() => fileInputsRef.current[row.id]?.click()}
          >
            <img
              src={replaceIcon}
              alt=""
              className={cn(FILE_REPLACE_SIZE, FILE_IMG_CLASS)}
            />
          </Button>
        </div>
      );
    }

    if (row.paramType === PARAM_TYPE.SHARED_VAR) {
      // 可筛选下拉：服务端过滤，故 mode="none" 关掉 Autocomplete 的本地过滤。
      // 输入框同时充当「回显」和「搜索框」——未输入时显示已选 nameEn（Vue 版
      // filterable select 的行为），关闭时清掉搜索词（Vue: focusFilterMethod）。
      const selectedLabel = asText(value).split("|")[0];
      const query = sharedQuery[row.id];
      return (
        <Autocomplete
          mode="none"
          openOnInputClick
          value={query ?? selectedLabel}
          onValueChange={(next: string) => {
            setSharedQuery((prev) => ({ ...prev, [row.id]: next }));
            searchSharedVariables(next.trim());
          }}
          onOpenChange={(nextOpen) => {
            if (nextOpen) {
              if (!sharedLoaded) void loadSharedVariables("");
              return;
            }
            // 收起时丢弃搜索词，回到已选值的回显
            setSharedQuery((prev) => {
              const { [row.id]: _dropped, ...rest } = prev;
              return rest;
            });
          }}
        >
          <AutocompleteInput
            className={FIELD_CLASS}
            placeholder={t("workInput.placeholder.select")}
          />
          <AutocompletePopup>
            <AutocompleteList>
              {sharedVariableItems.length === 0 ? (
                <div className="px-3 py-2 text-[12px] text-[var(--mw-gray-3)]">
                  {t("workInput.shared.empty")}
                </div>
              ) : (
                sharedVariableItems.map((item) => (
                  <AutocompleteItem
                    key={item.value}
                    value={item.value}
                    className="text-[12px] sm:text-[12px]"
                    onClick={() => {
                      setValue(row.id, item.value);
                      setSharedQuery((prev) => {
                        const { [row.id]: _dropped, ...rest } = prev;
                        return rest;
                      });
                    }}
                  >
                    {item.label}
                  </AutocompleteItem>
                ))
              )}
            </AutocompleteList>
          </AutocompletePopup>
        </Autocomplete>
      );
    }

    if (row.paramType === PARAM_TYPE.NUMBER) {
      return (
        <Input
          type="number"
          className={FIELD_CLASS}
          value={asText(value)}
          onChange={(event) => changeNumber(row, event.currentTarget.value)}
        />
      );
    }

    if (row.paramType === PARAM_TYPE.BOOLEAN) {
      return (
        <Select
          value={asText(value)}
          onValueChange={(next: string | null) => setValue(row.id, next ?? "")}
        >
          <SelectTrigger size="sm" className={FIELD_CLASS}>
            <span className={cn(ELLIPSIS_CLASS, "flex-1 text-start")}>
              {asText(value) || (
                <span className="text-[var(--mw-gray-4)]">
                  {t("workInput.placeholder.select")}
                </span>
              )}
            </span>
          </SelectTrigger>
          <SelectContent align="start" className="text-[12px]">
            <SelectItem value="true" className="text-[12px]">
              true
            </SelectItem>
            <SelectItem value="false" className="text-[12px]">
              false
            </SelectItem>
          </SelectContent>
        </Select>
      );
    }

    return <EllipsisText text={asText(value)} />;
  }

  /* -------------------------------- 渲染 -------------------------------- */

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          DIALOG_SURFACE_CLASS,
          "flex max-h-[90vh] w-[calc(100%-4rem)] max-w-[880px] flex-col gap-4 sm:max-w-[880px]"
        )}
      >
        <DialogHeader>
          <DialogTitle className={cn(DIALOG_TITLE_CLASS, "text-[20px]")}>
            {t("workInput.title")}
          </DialogTitle>
        </DialogHeader>

        {/* 网格线(外框 + 行线)、46px 行高、滚动条样式都在
            domains/staff/staff.css 里,靠 .mw-work-input-table /
            .mw-work-input-scroll 两个类挂上来。 */}
        <div className="mw-work-input-scroll max-h-[820px] min-h-0 flex-1 overflow-y-auto rounded-[4px]">
          <Table className="mw-work-input-table text-[12px]">
            <TableHeader className="sticky top-0 z-10 bg-[var(--mw-gray-9)] dark:bg-[var(--mw-work-input-header-bg)]">
              <TableRow>
                <TableHead className={cn(HEAD_CLASS, "min-w-[100px]")}>
                  {t("workInput.column.paramType")}
                </TableHead>
                <TableHead className={cn(HEAD_CLASS, "min-w-[150px]")}>
                  {t("workInput.column.paramName")}
                </TableHead>
                <TableHead className={cn(HEAD_CLASS, "min-w-[180px]")}>
                  {t("workInput.column.paramValue")}
                </TableHead>
                <TableHead className={cn(HEAD_CLASS, "min-w-[180px]")}>
                  {t("workInput.column.paramDesc")}
                </TableHead>
                {showReplaceColumn ? (
                  <TableHead className={cn(HEAD_CLASS, "min-w-[140px]")}>
                    {t("workInput.column.replace")}
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody className="text-[var(--mw-gray-2)] dark:text-[var(--mw-work-input-body-text)]">
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="align-middle">
                    {renderParamType(row)}
                  </TableCell>
                  <TableCell className="align-middle">
                    <EllipsisText
                      text={row.paramName}
                      tooltip={false}
                      className={COL_NAME_MAX_W}
                    />
                  </TableCell>
                  <TableCell className="max-w-[240px] align-middle">
                    {isView ? renderViewValue(row) : renderEditValue(row)}
                    {row.errorFlag ? (
                      <div className="mt-1 text-[12px] text-[var(--mw-danger)]">
                        {t("workInput.error.value_required")}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="align-middle">
                    <EllipsisText
                      text={row.paramDesc}
                      tooltip={false}
                      className={COL_DESC_MAX_W}
                    />
                  </TableCell>
                  {showReplaceColumn ? (
                    <TableCell className="align-middle">
                      <Checkbox
                        checked={row.replace}
                        disabled={isView}
                        onCheckedChange={(checked) =>
                          changeReplace(row, checked === true)
                        }
                      />
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        <DialogFooter className={DIALOG_FOOTER_CLASS}>
          <Button
            variant="outline"
            className={DIALOG_CANCEL_BUTTON_CLASS}
            onClick={() => onOpenChange(false)}
          >
            {t("common.cancel")}
          </Button>
          <Button
            className={DIALOG_CONFIRM_BUTTON_CLASS}
            disabled={isUploading}
            onClick={handleSubmit}
          >
            {t("workInput.action.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

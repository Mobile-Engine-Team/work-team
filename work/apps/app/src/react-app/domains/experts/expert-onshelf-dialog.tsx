/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckIcon, ChevronDown, ChevronLeft, ChevronRight, Loader2, Search, X } from "lucide-react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";

import {
  createAssetId,
  listConstructionTypes,
  listDomains,
  listSuperiorOrgs,
  queryNonsensitiveUsers,
  queryPositions,
  registerAsset,
  uploadAssetResource,
} from "../shared/assets-api";
import { MAX_UPLOAD_BYTES, queryRegisteredAssets, uploadAssetPackageFile, type RegisteredAssetRow } from "../shared/asset-publish-api";
import type { ExpertAssetRegisterParams, NonsensitiveUser, Position, SuperiorOrg } from "../shared/assets-api";
import type { ExpertCatalogEntryView } from "../auth/mobilework-client";
import { bindExpertAssetId, exportExpertPackageZip, getExpertContentMd5 } from "./asset-publish/export-expert-package";
import { useExpertPublishRecord } from "./asset-publish/expert-publish-record";

/** 上架两步：上传安全扫描报告 → 上架设置。对齐高保真步骤条。 */
const ON_SHELF_STEPS = ["上传安全扫描报告", "上架设置"] as const;

/** 使用人员分页每页条数。 */
const PEOPLE_PAGE_SIZE = 10;

/** 岗位级联选项：一级/二级岗位的 { id, label, children }。 */
interface PostOption {
  id: string | number;
  label: string;
  children?: PostOption[];
}

/** 所属领域下拉选项：{ id, name }（id 用于 businessTypeId 提交）。 */
interface DomainOption {
  id: string;
  name: string;
}

/** 建设主体下拉选项：{ key, label }（key 用于 constructionType 提交）。 */
interface BuilderOption {
  key: string;
  label: string;
}

/**
 * 提交表单 versionNum：不自动递增。latestVersion 有返回数据则原样取值，
 * 为空/缺失时回退 1.0.0。
 */
function resolveVersionNum(latestVersion?: string | null): string {
  const base = (latestVersion ?? "").trim();
  return base || "1.0.0";
}

/** 将 queryPositions 返回的岗位树（{ id, postName, children }）映射为级联选项（children 为空时按叶子处理）。 */
function toPostOptions(nodes: Position[]): PostOption[] {
  return nodes.map((node) => ({
    id: node.id ?? "",
    label: node.postName ?? "",
    children: node.children?.length ? toPostOptions(node.children) : undefined,
  }));
}

/** 把 base64 图片 data URI（卡片的 avatarSrc）转为可上传的 File。
 *  SVG 由 canvas 栅格化为 PNG——资源接口仅收「图片、zip、文档」格式、不收 SVG，须转成真图片才能过校验；
 *  其余格式（png/jpg/gif/webp…）按原 MIME 建 File。非 data:/解析/栅格失败返回 null，调用方按无图标处理。 */
async function avatarToUploadFile(dataUri: string, baseName: string): Promise<File | null> {
  const comma = dataUri.indexOf(",");
  if (!dataUri.startsWith("data:") || comma === -1) return null;
  const header = dataUri.slice(0, comma);
  const b64 = dataUri.slice(comma + 1);
  const mime = header.match(/^data:([^;,]+)/)?.[1]?.toLowerCase() ?? "";
  if (mime.includes("svg")) {
    try {
      const img = new Image();
      img.src = dataUri;
      await img.decode();
      const size = Math.max(img.naturalWidth, img.naturalHeight) || 256;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(img, 0, 0, size, size);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      return blob ? new File([blob], `${baseName}.png`, { type: "image/png" }) : null;
    } catch {
      return null;
    }
  }
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const ext = (mime.split("/")[1] ?? "png") || "png";
    return new File([bytes], `${baseName}.${ext}`, { type: mime });
  } catch {
    return null;
  }
}

/**
 * 所属岗位级联选择器：逐级展开层级岗位（一级 → 二级），点叶子回填完整路径（含每级 id 与名称）。
 * 对外 value 为路径展示串（「一级 / 二级」），onChange 回传 PostOption 路径（提交时取 id 组 postIdPath、
 * label 组 postNamePath）。参照数智员工抽屉的 PostCascader；此处按上架弹窗的 mw 视觉规约调整配色与 36px 高度。
 */
function PositionCascader({
  options,
  value,
  onChange,
}: {
  options: PostOption[];
  value: string;
  onChange: (path: PostOption[]) => void;
}) {
  const [open, setOpen] = useState(false);
  // 每一级当前展开的选项，用于渲染下一级列表
  const [activePath, setActivePath] = useState<PostOption[]>([]);
  // 已提交选择的完整路径：叶子选中时记录，重开面板时回显各级选中项。
  const [selectedPath, setSelectedPath] = useState<PostOption[]>([]);

  const levels: PostOption[][] = [options];
  for (const option of activePath) {
    if (!option.children) break;
    levels.push(option.children);
  }

  const selectLeaf = (path: PostOption[]) => {
    onChange(path);
    // 记录已选路径：让二级选中项拥有选中态，重开面板时回显。
    setSelectedPath(path);
    setOpen(false);
  };

  // 打开时以已选路径回显各级选中态；关闭时重置展开层级，避免残留上次浏览层级。
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    setActivePath(next ? selectedPath : []);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        className={cn(
          "flex h-[34px] w-full items-center justify-between gap-2 rounded-[3px] border border-[#DCE1E6] bg-[#FFFFFF] px-3 text-[14px] shadow-none outline-none dark:border-[#4B4C50] dark:bg-[#3a3b3f]",
          !value && "text-[var(--mw-gray-3)]",
        )}
      >
        <span className="truncate">{value || "请选择所属岗位"}</span>
        <ChevronDown className="size-4 shrink-0 text-[var(--mw-gray-3)]" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto flex-row gap-0 rounded-[4px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-1 shadow-none"
      >
        {levels.map((options, level) => (
          <div
            key={level}
            className="flex max-h-64 w-44 flex-col overflow-y-auto p-1 [&:not(:last-child)]:border-r [&:not(:last-child)]:border-[var(--mw-gray-8)]"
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
                    "flex h-8 shrink-0 items-center rounded-[4px] px-3 text-start text-[14px] transition-colors",
                    isActive
                      ? "bg-[#E5F3FF] text-[#1890FF] dark:bg-[#2C4056]"
                      : "text-[var(--mw-gray-1)] hover:bg-[#f5f7fa] dark:hover:bg-[#3a3b3f]",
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

/** 某组织节点当前已加载的子树状态。 */
type OrgTreeState = { nodes: SuperiorOrg[]; loading: boolean; error: boolean };

/** 上级组织节点的展示名（组织名称缺失时的兜底占位）。 */
function orgNodeName(node: SuperiorOrg): string {
  return node.orgName?.trim() ?? String(node.id ?? "未知组织");
}

/** 组织的提交路径：优先 orgPath，缺失时以节点 id 兜底（保证必有可提交值）。 */
function orgPathOf(node: SuperiorOrg): string {
  return node.orgPath?.trim() || String(node.id ?? "");
}

/** 使用组织的选中项形态：提交给表单的 { orgPath, orgName }。orgName 为各级组织的名称用 `/` 拼接的完整路径。 */
type SelectedOrg = { orgPath: string; orgName: string };

/**
 * 从 listSuperiorOrgs（/web/org/vo）返回的组织数组中解包当前层级的组织列表：
 * - 命中请求 id 的包裹节点取其 children（子级接口可能以该组织 id 包裹其子级）；
 * - 单一包裹节点形式（data[0].children 即结果）；
 * - 扁平形式（数组本身就是该层组织列表，一级组织缺省 parentId 时即此形态）。
 * 依序命中，避免子级返回数据却因形态不符而解析为空。
 */
function orgChildrenOf(data: SuperiorOrg[], id?: string): SuperiorOrg[] {
  if (!data || data.length === 0) return [];
  if (id !== undefined) {
    const hit = data.find((node) => String(node.id) === String(id));
    if (hit) return hit.children ?? [];
  }
  if (data.length === 1 && data[0].children) return data[0].children;
  return data;
}

/** 懒加载组织树共享 hook：根 + 子级子树缓存 + 展开态。使用组织/使用人员两棵树共用同一套取数（listSuperiorOrgs + orgChildrenOf）。
 *  可选 initialRoot：由外部（弹窗顶层）在进入上架设置时预载的一级组织状态。树组件挂载即用它作为初始根、不再自行请求根；
 *  未提供时仍按原逻辑挂载即 loadRoot。子级始终懒加载。 */
function useLazyOrgTree(initialRoot?: OrgTreeState) {
  const [root, setRoot] = useState<OrgTreeState>(initialRoot ?? { nodes: [], loading: false, error: false });
  const [childrenMap, setChildrenMap] = useState<Record<string, OrgTreeState>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  /** 已发起过加载的节点集合（含根）：避免重复请求。 */
  const loadedRef = useRef(new Set<string>());
  /** 是否已自行取根：为 true 时不再跟随外部 initialRoot 的后续更新（锚定当前数据源）。 */
  const selfLoadedRootRef = useRef(false);

  /** 懒加载某组织的子级组织（点击展开时按 parentId 拉取）。 */
  const ensureChildren = (orgId: string) => {
    if (loadedRef.current.has(orgId)) return;
    loadedRef.current.add(orgId);
    setChildrenMap((prev) => ({ ...prev, [orgId]: { nodes: [], loading: true, error: false } }));
    void listSuperiorOrgs({ parentId: orgId })
      .then((response) => {
        const nodes = orgChildrenOf(response.data, orgId);
        setChildrenMap((prev) => ({ ...prev, [orgId]: { nodes, loading: false, error: false } }));
      })
      .catch(() => {
        setChildrenMap((prev) => ({ ...prev, [orgId]: { nodes: [], loading: false, error: true } }));
      });
  };

  /** 加载第一级组织（listSuperiorOrgs 不传 parentId 即一级组织列表）。 */
  const loadRoot = () => {
    if (loadedRef.current.has("")) return;
    selfLoadedRootRef.current = true;
    loadedRef.current.add("");
    setRoot((prev) => ({ ...prev, loading: true, error: false }));
    void listSuperiorOrgs()
      .then((response) => {
        setRoot({ nodes: orgChildrenOf(response.data), loading: false, error: false });
      })
      .catch(() => {
        setRoot((prev) => ({ ...prev, loading: false, error: true }));
      });
  };

  // 树挂载时：若外部预载了根则沿用（标记为已加载，不再重复请求根），否则自行预拉第一级组织。
  useEffect(() => {
    if (initialRoot) {
      loadedRef.current.add("");
      return;
    }
    loadRoot();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadRoot/initialRoot 在挂载时定局，幂等
  }, []);

  // 外部预载根可能在树挂载后（切到「指定范围」时根尚未返回）才到来。尚未自行取根时，
  // 以外部最新根为准，覆盖挂载时空壳/loading 初始值，避免组织树永远为空。
  useEffect(() => {
    if (selfLoadedRootRef.current) return;
    if (initialRoot && (initialRoot.nodes.length > 0 || !initialRoot.loading)) {
      setRoot(initialRoot);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在没有自行取数时跟随外部根
  }, [initialRoot]);

  return {
    root,
    expanded,
    /** 某组织已加载的子树状态（未加载过返回 undefined）。 */
    childrenOf: (orgId: string) => childrenMap[orgId],
    /** 展开/收起：箭头点击，懒加载子级。 */
    toggleExpand: (orgId: string) => {
      ensureChildren(orgId);
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(orgId)) next.delete(orgId);
        else next.add(orgId);
        return next;
      });
    },
    /** 子级加载失败后重试：清除已被加载的标记并重新拉取，保持展开态。 */
    retryChildren: (orgId: string) => {
      loadedRef.current.delete(orgId);
      ensureChildren(orgId);
    },
    /** 根加载失败后重试。 */
    retryRoot: () => {
      loadedRef.current.delete("");
      loadRoot();
    },
    /** 收起全部已展开节点（保留已加载的子级缓存，仅清除展开态）。 */
    collapseAll: () => setExpanded(new Set<string>()),
  };
}

/**
 * 使用组织多选下拉树：逐级懒加载组织树（listSuperiorOrgs({ parentId })）。
 * 每个节点行形如「[箭头] [勾选框] 组织名」——箭头展开子级、勾选框独立打勾（不级联，check-strictly），
 * 任意节点都可勾选。触发器回显选中组织 tag、可单个移除。
 * 对外 value 为选中组织的 { orgPath, orgName } 数组（提交契约直达表单）。
 * 子级懒加载后确无子级时去掉箭头（视为叶子）。配色沿用 mw 视觉规约。
 */
function UseOrgTreeSelect({
  value,
  onChange,
  root,
}: {
  value: SelectedOrg[];
  onChange: (value: SelectedOrg[]) => void;
  /** 外部（弹窗顶层）在进入上架设置时预载的一级组织状态。 */
  root: OrgTreeState;
}) {
  const [open, setOpen] = useState(false);
  const { root: managedRoot, expanded, childrenOf, toggleExpand, retryChildren, retryRoot } = useLazyOrgTree(root);

  const handleOpenChange = (next: boolean) => setOpen(next);

  /** 勾选/取消勾选单个节点（父子互不影响，check-strictly）。orgName 为各级名称 `/` 拼接的完整路径。 */
  const toggleSelect = (node: SuperiorOrg, namePath: string[]) => {
    const entry: SelectedOrg = { orgPath: orgPathOf(node), orgName: namePath.join("/") };
    onChange(
      value.some((v) => v.orgPath === entry.orgPath) ? value.filter((v) => v.orgPath !== entry.orgPath) : [...value, entry],
    );
  };

  const removeTag = (orgPath: string) => onChange(value.filter((v) => v.orgPath !== orgPath));

  const renderNode = (node: SuperiorOrg, depth: number, namePath: string[]) => {
    const orgId = String(node.id);
    const state = childrenOf(orgId);
    const isExpanded = expanded.has(orgId);
    const isChecked = value.some((v) => v.orgPath === orgPathOf(node));
    // 已加载且确无子级 → 视为叶子：无箭头（箭头位由空白占位，保证缩进对齐）。
    const isLeaf = state !== undefined && !state.loading && !state.error && state.nodes.length === 0;
    const hasArrow = !isLeaf;
    const childNamePath = [...namePath, orgNodeName(node)];
    return (
      <div key={orgId}>
        <div
          className="flex h-8 items-center gap-2 rounded-[4px] pr-2 hover:bg-[var(--mw-row-active-bg)]"
          style={{ paddingLeft: 4 + depth * 16 }}
        >
          {hasArrow ? (
            <button
              type="button"
              onClick={() => toggleExpand(orgId)}
              aria-label={`展开${orgNodeName(node)}`}
              className="flex size-5 shrink-0 items-center justify-center"
            >
              <ChevronRight
                className={cn("size-3.5 text-[var(--mw-gray-3)] transition-transform", isExpanded && "rotate-90")}
              />
            </button>
          ) : (
            <span className="size-5 shrink-0" aria-hidden />
          )}
          {/* 一级组织（depth===0）隐藏勾选框、不留占位，仅作为分组，可展开子级选择下级组织 */}
          {depth !== 0 && (
            <Checkbox
              checked={isChecked}
              onCheckedChange={() => toggleSelect(node, childNamePath)}
              className="shrink-0 border-[var(--mw-gray-6)] bg-[var(--mw-surface)]"
            />
          )}
          <button
            type="button"
            onClick={depth === 0 ? undefined : () => toggleSelect(node, childNamePath)}
            className={cn(
              "min-w-0 flex-1 truncate text-left text-[14px] leading-[22px]",
              depth === 0 ? "cursor-default" : "cursor-pointer",
              isChecked ? "text-[#1890FF]" : "text-[var(--mw-gray-1)]",
            )}
          >
            {orgNodeName(node)}
          </button>
        </div>
        {hasArrow && isExpanded ? (
          state?.loading ? (
            <div className="flex h-7 items-center gap-1.5 pl-6 text-xs text-[var(--mw-gray-4)]">
              <Loader2 className="size-3.5 animate-spin" />
              加载中...
            </div>
          ) : state?.error ? (
            <button
              type="button"
              onClick={() => retryChildren(orgId)}
              className="h-7 pl-6 text-xs text-[var(--mw-brand)]"
            >
              加载失败，点击重试
            </button>
          ) : state && state.nodes.length > 0 ? (
            state.nodes.map((child) => renderNode(child, depth + 1, childNamePath))
          ) : null
        ) : null}
      </div>
    );
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        className={cn(
          "flex min-h-[34px] w-full items-center gap-1 rounded-[3px] border border-[#DCE1E6] bg-[#FFFFFF] px-2 py-1 text-[14px] shadow-none outline-none dark:border-[#4B4C50] dark:bg-[#3a3b3f]",
          value.length === 0 && "text-[var(--mw-gray-3)]",
        )}
      >
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          {value.length === 0 ? (
            <span className="px-1">请选择使用组织</span>
          ) : (
            <>
              {value.map(({ orgPath, orgName }) => (
                <span
                  key={orgPath}
                  className="flex max-w-full items-center gap-1 rounded bg-[#F5F7FA] px-1.5 py-0.5 text-xs font-normal text-[#7C8085] dark:bg-[#3a3b3f]"
                >
                  <span className="min-w-0 break-words">{orgName}</span>
                  {/* 触发器本身是 button，内部再放 button 会导致「button 嵌套 button」的 hydration 报错，
                      故移除用 span role=button，并阻止事件冒泡以免触发浮层开关。 */}
                  <span
                    role="button"
                    aria-label={`移除${orgName}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeTag(orgPath);
                    }}
                    className="shrink-0 cursor-pointer text-[var(--mw-gray-3)] hover:text-[var(--mw-gray-1)]"
                  >
                    <X className="size-3" />
                  </span>
                </span>
              ))}
              </>
          )}
        </span>
        <ChevronDown className="size-4 shrink-0 text-[var(--mw-gray-3)]" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-(--anchor-width) rounded-[4px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-1 shadow-none"
      >
        {managedRoot.loading && managedRoot.nodes.length === 0 ? (
          <div className="flex h-12 items-center justify-center gap-1.5 text-xs text-[var(--mw-gray-4)]">
            <Loader2 className="size-3.5 animate-spin" />
            加载中...
          </div>
        ) : managedRoot.error && managedRoot.nodes.length === 0 ? (
          <button
            type="button"
            onClick={retryRoot}
            className="h-10 w-full text-center text-xs text-[var(--mw-brand)]"
          >
            加载失败，点击重试
          </button>
        ) : managedRoot.nodes.length === 0 ? (
          <div className="p-3 text-center text-xs text-[var(--mw-gray-4)]">暂无组织</div>
        ) : (
          <div className="max-h-64 overflow-y-auto p-1">
            {managedRoot.nodes.map((node) => renderNode(node, 0, []))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

export interface ExpertOnShelfDialogProps {
  open: boolean;
  /** 被上架的目录条目（已安装专家 / 专家团）；仅用于上架请求身份，不参与本步 UI。 */
  entry: ExpertCatalogEntryView | null;
  /** 卡片（资产）的提交元数据：assetId / assetName / summary / versionNum / hasSkill / tags 直接取自卡片。 */
  card?: {
    assetId: string | null;
    name: string;
    description: string;
    latestVersion?: string;
    hasSkill: boolean;
    /** 卡片标签数组（标签即资产的功能描述）；提交时以 `,` 拼接为字符串，空则省略该字段。 */
    tags?: string[];
    /** 卡片头像（base64 data URI，用于上传后作资产图标 iconPath）；非 data: 前缀视为无。 */
    avatarSrc?: string;
  };
  /** 专家类型：用于打包 zip 包（personal 类型的专家可能没有 catalogEntry） */
  expertKind?: "personal" | "installed" | "preset";
  /** 专家 slug：用于打包 zip 包 */
  expertSlug?: string;
  /** 提交时的资产类型：我的专家页传 `expert`，我的专家团页传 `group`。 */
  assetType: "expert" | "group";
  /** 扩展字段（JSON 对象字符串，如专家团 `{"members":"…"}`）；团队上架由页面拼好传入，专家为 undefined。 */
  extra?: string;
  /**
   * 该卡片本次上架的注册资产原始对象（queryRegisteredAssets 命中卡片 assetId 的那一行）：
   * 仅「有过上架申请」的卡片（rejected/off_shelf 等已注册）有值，进入上架设置时据此回显表单。
   */
  registeredRaw?: unknown;
  onOpenChange: (open: boolean) => void;
}

/** 报告上传状态：驱动「正在上传文件，请等待…」提示与「下一步」可用性。 */
type ReportUploadStatus = "idle" | "uploading" | "done" | "error";

/** 已选文件的类型图标：Word 蓝 / PDF 红 / 其余品牌蓝（不复制第三方品牌标识）。 */
function SelectedFileIcon() {
  return (
    <svg viewBox="0 0 48 48" className="size-10 shrink-0" aria-hidden>
      <path d="M8.39 3h22L40.8 13.57v30.26a1.17 1.17 0 0 1-1.17 1.17H8.39A1.17 1.17 0 0 1 7.22 43.83V4.17A1.17 1.17 0 0 1 8.39 3Z" fill="#4A8DFF" />
      <path d="M30.35 3v9.4a1.17 1.17 0 0 0 1.17 1.17H40.8L30.35 3Z" fill="#94BBFF" />
      <path d="M32.49 36.78c1.01 1.1 2.85.39 2.85-1.1V18.23H32.06v13.21l-6.52-7.14a1.01 1.01 0 0 0-1.55 0l-6.52 7.14V18.23H13.3v17.45c0 1.5 1.85 2.21 2.86 1.1l8.16-8.94 8.16 8.94Z" fill="#FFFFFF" />
    </svg>
  );
}

/** 橙色圆形感叹号（告警条，高保真 486:11809 的 warning icon）。 */
function WarningDotIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" className={className} aria-hidden>
      <circle cx="8" cy="8" r="7" fill="#FAAD14" />
      <path d="M8 4.2a.8.8 0 0 1 .8.8v4a.8.8 0 0 1-1.6 0V5a.8.8 0 0 1 .8-.8Z" fill="#FFFFFF" />
      <circle cx="8" cy="11.4" r=".9" fill="#FFFFFF" />
    </svg>
  );
}
/** 绿色圆形对勾（无技能告警条，可直接进入下一步的 dot icon）。 */
function SuccessDotIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" className={className} aria-hidden>
      <circle cx="8" cy="8" r="7" fill="#22CE76" />
      <path d="M5.2 8.2l2 2 3.6-3.9" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 用户展示名：优先 realName（接口仅在非空时返回），缺失回退 userName。 */
function userDisplayName(user: NonsensitiveUser): string {
  return user.realName ?? user.userName;
}

/**
 * 人员名称 + 所属组织悬浮框：鼠标移入人员名称时，右侧出现黑色悬浮框显示 orgName
 * （人员列表接口返回的字段）。orgName 缺失时退化为纯文本，不包裹 tooltip。
 * 深色模式下同样保持黑底白字，满足「黑色悬浮框」视觉要求。
 */
function UserOrgTip({ user }: { user: NonsensitiveUser }) {
  const tip = user.orgName?.trim();
  const name = userDisplayName(user);
  if (!tip) {
    return <span className="truncate">{name}</span>;
  }
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="truncate">{name}</span>} />
      <TooltipContent
        side="right"
        sideOffset={8}
        showArrow
        className="bg-[#202020] text-[#F9FAFC] dark:bg-[#444548] dark:text-[#FFFFFF] **:data-[slot=tooltip-arrow]:bg-[#202020]! **:data-[slot=tooltip-arrow]:dark:bg-[#444548]!"
      >
        {tip}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * 上传区插画：粉文档 + ZIP 角标 + 点击指示（内联 SVG，避免 public 资源路径 404）。
 * 与技能上传区同一视觉资产；此处独立内联以保持本文件自包含。
 */
function UploadFileIllustration({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      version="1.1"
      width="57"
      height="50"
      viewBox="0 0 57 50"
    >
      <defs>
        <linearGradient x1="0.5" y1="0" x2="0.5" y2="1" id="master_svg0_1456_096438">
          <stop offset="0%" stopColor="#FFECED" stopOpacity="1" />
          <stop offset="100%" stopColor="#FFCECF" stopOpacity="1" />
        </linearGradient>
        <filter
          id="master_svg1_2106_90368"
          filterUnits="objectBoundingBox"
          colorInterpolationFilters="sRGB"
          x="-0.7619047619047619"
          y="-0.5714285714285714"
          width="2.5238095238095237"
          height="2.5238095238095237"
        >
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" />
          <feOffset dy="4" dx="0" />
          <feGaussianBlur stdDeviation="4" />
          <feColorMatrix
            type="matrix"
            values="0 0 0 0 1 0 0 0 0 0.5098039507865906 0 0 0 0 0.5372549295425415 0 0 0 0.20000000298023224 0"
          />
          <feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow" />
          <feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow" result="shape" />
        </filter>
        <linearGradient
          x1="0"
          y1="0.37495118379592896"
          x2="0.9643799066543579"
          y2="0.79937744140625"
          id="master_svg2_1456_096426"
        >
          <stop offset="0%" stopColor="#FF737A" stopOpacity="1" />
          <stop offset="100.00003576278687%" stopColor="#FF4651" stopOpacity="1" />
        </linearGradient>
        <clipPath id="master_svg3_2106_90362">
          <rect x="41" y="29" width="16" height="16" rx="0" />
        </clipPath>
      </defs>
      <path
        d="M53,11L53,35.556004C52.999992,38.010357,51.041458,40,48.625488000000004,40L22.374507,40C19.9585336,40,18,38.010357,18,35.556004L18,4.4439998C18,1.99,19.9588815,0,22.374507,0L42.172009,0L53,11Z"
        fill="url(#master_svg0_1456_096438)"
        fillOpacity="1"
      />
      <path
        d="M42.142486572265625,6.5480013L42.142486572265625,0L52.958662572265624,10.988001L46.51305627226562,10.988001C44.09925587226562,10.988001,42.142486572265625,9.0001459,42.142486572265625,6.5480013Z"
        fill="#FEBEC0"
        fillOpacity="1"
      />
      <path
        d="M28.833332,34L16.166666,34C13.8749998,34,12,32.125,12,29.833332L12,17.166666C12,14.8749998,13.8749998,13,16.166666,13L28.833332,13C31.125,13,33,14.8749998,33,17.166666L33,29.833332C33,32.125,31.125,34,28.833332,34Z"
        fill="url(#master_svg2_1456_096426)"
        fillOpacity="1"
        filter="url(#master_svg1_2106_90368)"
      />
      <path
        d="M23.8599997,26.163666L23.8599997,29.072742C23.8599176,29.265709,23.7722743,29.450722,23.6163998,29.586979C23.4604447,29.723387,23.2490876,29.799999,23.028700399999998,29.799999L21.33130044,29.799999C21.11097938,29.800016,20.89963806,29.723454,20.74360082,29.587097C20.587648779,29.450758,20.5,29.265646,20.5,29.072622L20.5,26.163666L23.8599997,26.163666ZM23.0287271,27.830292999999998L21.33127266,27.830292999999998L21.33127266,29.290976L23.0287271,29.290976L23.0287271,27.830292999999998ZM23.8321815,23.254638L23.8321815,24.715321L22.1627361,24.715321L22.1627361,23.254614L23.8321815,23.254638ZM22.1835454,13L22.1835454,14.4727319L23.8599997,14.4727319L23.8599997,15.9454639L22.1833268,15.9454639L22.1833268,17.3090801L23.8599997,17.3090801L23.8599997,18.7818117L22.1835175,18.7818117L22.1835175,20.2364697L23.8599997,20.2364697L23.8599997,21.6911278L22.1835175,21.6911278L22.1835175,23.145664L20.5,23.145664L20.5,21.6910076L22.176482,21.6910076L22.176482,20.2363505L20.5,20.2363505L20.5,18.7818117L22.176482,18.7818117L22.176482,17.3090801L20.5,17.3090801L20.5,15.8363478L22.176482,15.8363478L22.176482,14.4727319L20.5,14.4727319L20.5,13L22.1835454,13Z"
        fill="#FFFFFF"
        fillOpacity="1"
      />
      <g clipPath="url(#master_svg3_2106_90362)">
        <path
          d="M50.6950006,43.584002L52.041,40.416002L55.263001,43.437002L56.000001,42.650001L52.777,39.6290007L55.853,38.0810013L47.8150005,35.6290007L50.6950006,43.584002ZM48.5910006,32.5040002C48.5910006,32.892,48.278000399999996,33.2060001,47.8910003,33.2060001C47.5030003,33.2060001,47.1890001,32.892,47.1890001,32.5039997L47.1890006,30.70100009C47.1880007,30.31300005,47.5020003,30,47.8910003,30C48.278000399999996,30,48.5910006,30.31300005,48.5910006,30.70100009L48.5910006,32.5040002ZM45.8510003,33.0829999C46.125,33.3559999,46.125,33.8000002,45.8510003,34.0740004C45.5780005,34.3470001,45.1330001,34.3470001,44.8600001,34.0740004L43.585,32.7990003C43.312,32.525999999999996,43.312,32.0820003,43.585,31.809C43.8590001,31.5350001,44.303,31.5350001,44.5760002,31.809L45.8510003,33.0829999ZM49.6760001,32.8180001C49.403000399999996,33.092,49.403000399999996,33.536,49.6760001,33.8100002C49.9489999,34.0830002,50.394001,34.0830002,50.6680002,33.8100002L51.9410009,32.5350003C52.215,32.2620001,52.215,31.8170003,51.9410009,31.544C51.6679993,31.27,51.224000000000004,31.27,50.951000199999996,31.544L49.6760001,32.8180001ZM44.5040002,35.2620006C44.8910003,35.2620006,45.2050004,35.5750003,45.2050004,35.9630003C45.2050004,36.3500004,44.8920002,36.6640005,44.5040002,36.6640005L42.70100009,36.6630001C42.31300005,36.6630001,42,36.3500004,42,35.9620008C42,35.5750003,42.31300005,35.2620006,42.70100009,35.2620006L44.5040002,35.2620006ZM45.3470004,37.7000003C45.6200004,37.427001,46.0640001,37.427001,46.3380003,37.7020006C46.6120005,37.9740009,46.6120005,38.419000600000004,46.3390002,38.6920013L45.0639999,39.9659996C44.7909999,40.240001,44.3459997,40.240001,44.0729997,39.9659996C43.7989997,39.6920004,43.7989997,39.2480001,44.0729997,38.9750004L45.3470004,37.7000003Z"
          fill="#000000"
          fillOpacity="1"
        />
      </g>
    </svg>
  );
}

/** 右栏空态插画：开口纸箱 + 纸飞机（高保真占位，线稿风格）。 */
function EmptySelectionIllustration({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 76.71531677246094 77.3927001953125"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden
    >
      <path
        d="M18.092773,15.877563C18.092773,16.398211,18.374092,16.832039,18.842773,17.092285C19.311455,17.352608,19.874062,17.352608,20.436523,17.092285C20.905281,16.831959,21.186523,16.398178,21.186523,15.877686C21.186523,15.096714,20.436508,14.402588,19.592773,14.402588C18.842827,14.402588,18.092773,15.096745,18.092773,15.877563ZM65.653336,59.259171C64.715897,56.743031,63.872162,54.226898,62.934738,51.710835C61.622406,47.89323,60.216125,44.162422,58.810013,40.344822C58.52874,39.563927,57.778793,39.043354,56.935135,39.043354L43.154526,39.043354L43.154526,38.956631C43.24823,38.869827,43.060745,38.783108,42.967041,38.696304C42.779556,38.609581,42.498283,38.609581,42.310791,38.783108C42.21701,38.869831,42.21701,38.956631,42.123306,38.956631L21.218269,38.956631C20.843292,38.956631,20.468323,38.869827,20.18705,39.043354C19.530884,39.216877,19.155914,39.65073,18.874725,40.258099L18.968422,40.258099C17.656013,43.728577,16.437302,47.199059,15.218673,50.756416L12.499984,58.478348L12.406287,58.651875C12.218795,59.172447,12.03131,59.60622,12.125014,60.213589L12.125014,75.22361C12.125014,75.657455,12.125014,76.438278,12.781264,76.958855C13.249938,77.3927,13.906188,77.3927,14.374862,77.3927C14.468642,77.3927,14.468642,77.3927,14.468642,77.305901L63.778458,77.305901C64.153442,77.305901,64.809692,77.219177,65.278366,76.872124C65.653336,76.525085,65.840912,76.091232,65.840912,75.48394L65.840912,60.300396C65.747131,59.953274,65.747131,59.693024,65.653336,59.259171ZM64.434708,60.647434L64.434708,75.483925Q64.434708,75.830971,64.340927,75.917702L64.247147,76.004494C64.153442,76.091217,63.965866,76.091217,63.778473,76.091217L14.374938,76.091217C14.093673,76.091217,13.718696,76.178017,13.624907,76.004494L13.531203,75.917702C13.343719,75.744171,13.343719,75.483925,13.343719,75.136879L13.343719,60.213589L12.499984,60.213589L13.343719,60.126793C13.249938,59.779747,13.437423,59.432697,13.531203,59.085651L13.624907,58.912125L16.343597,51.190189C17.65593,47.719711,18.874634,44.249229,20.093346,40.691872L19.718369,40.518349L20.18705,40.605152C20.280838,40.431629,20.374535,40.258102,20.562103,40.258102L40.998466,40.258102C40.623489,40.605152,40.24852,40.952198,39.873543,41.385967C39.686058,41.559494,39.686058,41.733021,39.873543,41.993343C40.061028,42.166866,40.24852,42.166866,40.529709,41.993343C41.185959,41.472694,41.654633,40.865398,42.12339,40.344826L57.028839,40.344826C57.216324,40.344826,57.497513,40.518349,57.497513,40.691875L61.622314,52.057888C62.559753,54.574024,63.403488,57.09008,64.340927,59.60622C64.434708,59.779747,64.434708,60.04007,64.434708,60.300396L64.434708,60.647434ZM62.465973,59.345966L47.185631,59.345966C46.716873,59.345966,46.154411,59.43269,45.68573,59.866539C45.217056,60.300388,45.216972,60.99448,45.123184,61.25473C45.02948,62.556198,44.467026,63.77095,43.623291,64.812012C42.592148,65.939957,40.998459,66.720856,39.310997,66.720856C37.998672,66.807571,36.592476,66.37381,35.467468,65.592911C33.967567,64.638481,33.030136,62.989971,32.936348,61.341457C32.842644,60.994488,32.842644,60.213589,32.280182,59.779743C31.811424,59.432697,31.248962,59.345966,30.780289,59.345966L15.499862,59.345966C15.124892,59.345966,14.749915,59.693012,14.749915,60.040062C14.749915,60.387119,15.124892,60.734165,15.499862,60.734165L30.686501,60.734165Q30.967773,60.820961,31.155258,60.820961L31.248962,60.907684C31.342743,60.99448,31.436447,61.341534,31.436447,61.60178C31.530235,63.684151,32.655159,65.679626,34.530029,66.894379C35.842445,67.761993,37.342422,68.282562,38.93602,68.282562C39.123512,68.282562,39.2173,68.19577,39.404785,68.19577C41.467148,68.109047,43.342102,67.241425,44.65451,65.853157C45.873222,64.638557,46.435684,63.076771,46.529381,61.515053C46.623169,61.428257,46.623169,61.081203,46.716873,60.994404L46.810654,60.907684C46.904358,60.820961,46.998138,60.820961,47.279327,60.820961L62.466049,60.820961C62.841019,60.820961,63.216003,60.473915,63.216003,60.126785C63.216003,59.693012,62.841019,59.345966,62.465973,59.345966ZM20.624023,5.8999023Q20.999229,3.036675,23.342773,2.9499512C23.342773,3.0366752,20.624023,1.6485164,20.624023,0Q19.780113,2.6896951,17.999023,3.0367432C18.092812,3.1235435,20.24897,3.9043379,20.624023,5.8999023ZM48.029205,35.139023C49.060425,34.705257,50.091644,33.924358,51.029083,33.143463C51.122787,33.05674,51.216568,32.883137,51.216568,32.796413C51.12278,32.62289,51.029083,32.536087,50.935295,32.449364C50.841599,32.449364,50.654022,32.536163,50.560318,32.536163C49.622879,33.316986,48.685448,33.924358,47.654221,34.444931C47.466736,34.531734,47.372955,34.791981,47.466736,34.965576C47.654221,35.139023,47.841713,35.225826,48.029205,35.139023ZM35.467392,30.887575C35.654877,30.80085,35.842369,30.627325,35.842369,30.453802C35.748665,30.106754,35.748665,29.846506,35.748665,29.49946L36.123642,28.284718C36.311127,27.937668,35.654755,28.892162,35.936035,28.631836C36.12352,28.458313,36.12352,28.284784,35.936035,28.024536C35.748543,27.851013,35.561058,27.851013,35.279785,28.024536C34.248558,29.065681,34.623741,29.152412,34.90493,30.540602C34.998718,30.800926,35.279907,30.974373,35.467392,30.887575ZM52.716553,31.668545C53.466415,30.974377,54.21637,30.106754,54.87262,29.239138C54.9664,29.152412,54.9664,29.065613,54.9664,28.978811C54.87262,28.805365,54.87262,28.805365,54.778831,28.718563C54.685127,28.63184,54.591347,28.63184,54.497559,28.63184C54.403854,28.718563,54.31015,28.718563,54.21637,28.805361C53.466423,29.672983,52.810257,30.453802,52.060226,31.234697C51.872818,31.408222,51.872818,31.581749,52.154015,31.842068C52.341499,31.842068,52.528992,31.842068,52.716553,31.668545ZM38.0923,26.462749C38.186005,26.462749,38.186005,26.462749,38.279785,26.37595C39.311005,25.942175,40.623413,25.768652,41.74826,26.0289C41.935822,26.115702,42.21701,25.942177,42.21701,25.768576C42.310806,25.595127,42.123306,25.334805,41.935745,25.334805C40.717117,24.987757,39.217224,25.16128,37.904724,25.681852C37.717323,25.76865,37.623535,25.942175,37.717323,26.115702C37.717323,26.289225,37.904808,26.462749,38.0923,26.462749ZM44.841919,30.367079C44.841919,30.540602,44.935623,30.627403,45.029411,30.714128C45.216896,30.800854,45.310684,30.800854,45.404388,30.627325C45.498093,30.540602,45.591873,30.453802,45.591873,30.280277C45.404388,28.545038,44.654434,27.243568,43.623215,26.28915C43.43573,26.115705,43.154541,26.202425,42.967049,26.375952C42.779564,26.549475,42.779564,26.723001,43.060753,26.983324C44.091972,27.677422,44.65435,28.805365,44.841919,30.367079ZM39.498489,34.87878C39.404709,35.052303,39.404709,35.312546,39.685982,35.399349C40.623413,35.833122,41.467072,36.093445,42.404587,36.266972L42.498291,36.266972C42.685776,36.266972,42.873268,36.093449,42.873268,35.919922C42.967056,35.746399,42.685776,35.572872,42.498291,35.486073C41.654556,35.399349,40.904694,35.139023,40.060867,34.791981C39.873474,34.618458,39.685982,34.705257,39.498489,34.87878ZM45.685654,32.275841C45.591873,32.189114,45.498093,32.102318,45.404388,32.102318C45.216904,32.015591,44.935623,32.275841,44.935623,32.449368C44.841919,33.490509,44.560654,34.444931,44.279465,35.399349C44.09198,35.399349,43.904488,35.486073,43.810699,35.486073C43.623215,35.486073,43.43573,35.659595,43.43573,35.833126C43.43573,36.006653,43.623215,36.180176,43.810699,36.180176L43.998192,36.180176C43.810699,36.527222,43.623215,36.874268,43.43573,37.308121C43.342026,37.481644,43.342026,37.741966,43.623215,37.82877C43.810699,37.915489,44.091972,37.915489,44.18576,37.65517C44.466949,37.221397,44.654434,36.700748,44.935623,36.180252C45.3106,36.093452,45.685654,36.093452,45.966843,36.006657C46.154327,35.91993,46.34182,35.74633,46.248116,35.572884C46.154327,35.399361,45.966843,35.225834,45.779358,35.312557C45.591873,35.399361,45.404388,35.399361,45.3106,35.399361C45.591873,34.531738,45.779358,33.57732,45.96685,32.622898C45.779358,32.449379,45.685577,32.362576,45.685654,32.275841ZM35.936157,31.755272C35.748665,31.842068,35.748665,32.102318,35.842369,32.36264C36.311127,32.96994,36.873589,33.577236,37.623535,34.097881L38.373489,34.705257C38.560974,34.87878,38.842247,34.791981,39.029739,34.618454C39.217224,34.444931,39.123444,34.184685,38.935944,34.011078C38.654678,33.837555,38.46727,33.664032,38.186005,33.403786C37.529839,32.883133,36.967377,32.362637,36.5924,31.755268C36.404915,31.668541,36.123642,31.668541,35.936157,31.755272ZM58.997498,22.384821C59.184982,22.471621,59.466171,22.471621,59.559952,22.211298Q60.497391,20.476059,61.05986,19.261389C61.153564,19.087864,61.153564,18.827539,60.87236,18.74074C60.77858,18.654016,60.684891,18.654016,60.497391,18.74074C60.40361,18.827539,60.309906,18.827539,60.309906,18.914339Q59.841141,20.129009,58.810005,21.864248C58.716217,22.037775,58.810005,22.298098,58.997498,22.384821ZM55.903915,27.590618C56.0914,27.590618,56.185181,27.503893,56.278885,27.417095C57.028839,26.375952,57.778786,25.248009,58.435028,24.20694C58.528732,24.12014,58.528732,24.033339,58.528732,23.859816C58.435028,23.773092,58.435028,23.686293,58.341248,23.599493C58.247543,23.51277,58.153763,23.51277,57.966278,23.51277C57.872482,23.599569,57.778786,23.599569,57.684998,23.686293C57.028839,24.814238,56.372673,25.855381,55.622635,26.896524C55.528938,26.983324,55.528938,27.156847,55.528938,27.243572C55.622635,27.590622,55.810211,27.590622,55.903915,27.590618ZM63.122208,19.434916L62.653534,24.380386L65.653336,20.736383L63.122208,19.434916ZM53.372879,14.142394L60.403687,17.092302L71.840576,8.6762733L63.122299,17.43935L71.840576,20.129011L76.715317,3.8175268L53.372879,14.142394ZM36.311203,45.116768C37.248642,44.509476,38.092377,43.988899,38.93602,43.381531C39.029808,43.294807,39.123505,43.208012,39.123505,43.034485C39.0298,42.860962,39.0298,42.774158,38.842239,42.687431C38.654831,42.600632,38.561043,42.600632,38.467346,42.774158C37.623611,43.381531,36.779953,43.988899,35.842438,44.509399C35.654953,44.596199,35.561172,44.856525,35.748734,45.116768C35.842438,45.116768,36.123711,45.203571,36.311203,45.116768ZM34.811302,45.810944L34.436325,45.116768Q32.655159,46.07119,31.342743,46.505043L31.624023,47.199135C31.811424,47.199135,33.030136,46.765285,34.811302,45.810944ZM2.625,21.864258Q1.78125,24.553953,0,24.901001Q2.1562347,25.681803,2.625,27.677368Q3.0001144,24.81414,5.34375,24.727417C5.4374466,24.81414,2.7186203,23.512774,2.625,21.864258Z"
        fill="#CECECE"
        fillOpacity="1"
      />
    </svg>
  );
}

/** 步骤条状态：已完成（勾）/ 当前 / 待办。 */
type StepStatus = "done" | "active" | "todo";

function stepStatusFor(index: number, current: number): StepStatus {
  if (index < current) return "done";
  if (index === current) return "active";
  return "todo";
}

function OnShelfStepper({
  current,
  onStepClick,
  canJumpToStep,
}: {
  current: number;
  onStepClick?: (step: number) => void;
  /** 目标步骤是否允许跳转；缺省仅允许点击已完成的步骤（向后跳转）。 */
  canJumpToStep?: (step: number) => boolean;
}) {
  return (
    <div className="flex items-center justify-center gap-4">
      {ON_SHELF_STEPS.map((label, index) => {
        const status = stepStatusFor(index, current);
        const active = status === "active";
        const isCompleted = status === "done";
        // 可点击 = 已完成步骤（向后跳转）或满足 canJumpToStep 的步骤（向前跳转）。
        const canJump = isCompleted || (canJumpToStep?.(index) ?? false);
        return (
          <div key={label} className="flex items-center gap-4">
            {index > 0 ? (
              <span
                className={cn(
                  "h-px w-[150px]",
                  status === "active" ? "bg-[var(--mw-brand)]" : "bg-[var(--mw-gray-7)]",
                )}
                aria-hidden
              />
            ) : null}
            <div
              className={cn(
                "flex items-center gap-2",
                canJump && "cursor-pointer transition-colors hover:text-[var(--mw-brand)]",
              )}
              onClick={canJump && onStepClick ? () => onStepClick(index) : undefined}
            >
              <span
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full border text-[13px] leading-none",
                  status === "done" && "border-[var(--mw-brand)] bg-[var(--mw-surface)] text-[var(--mw-brand)]",
                  active && "border-[var(--mw-brand)] bg-[var(--mw-brand)] text-white",
                  status === "todo" && "border-[var(--mw-gray-6)] bg-[var(--mw-surface)] text-[var(--mw-gray-3)]",
                )}
              >
                {status === "done" ? <CheckIcon className="size-3.5" /> : index + 1}
              </span>
              <span
                className={cn(
                  "text-[16px] leading-[24px]",
                  active ? "text-[var(--mw-brand)] font-medium" : "text-[var(--mw-gray-3)]",
                )}
              >
                {label}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** 必填标记 + 字段标题。 */
function RequiredLabel({ children }: { children: string }) {
  return (
    <span className="text-[14px] text-[#121314] dark:text-[#F9FAFC]">
      <span className="mr-0.5 text-[#E5616E]">*</span>
      {children}
    </span>
  );
}

/**
 * 统一样式的下拉框：浅色白底、灰边、占位灰字，高度对齐高保真 36px。
 * 用自定义 Popover 而非 base-ui Select——Select 的弹出面板被强制打上 dark class，
 * 其 dark: 变体会泄漏到浅色模式，无法做到「浅色不变、深色随主题」；Popover 无此问题，
 * 深色样式对齐同为 Popover 实现的「所属岗位」。
 */
function FieldSelect({
  value,
  placeholder,
  options,
  onChange,
}: {
  value: string;
  placeholder: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(
          "flex h-[34px] w-full items-center justify-between gap-2 rounded-[3px] border border-[#DCE1E6] bg-[#FFFFFF] px-3 text-[14px] shadow-none outline-none dark:border-[#4B4C50] dark:bg-[#3a3b3f]",
          !value && "text-[var(--mw-gray-3)]",
        )}
      >
        <span className={cn("truncate", value ? "text-[#383C40] dark:text-[var(--mw-gray-1)]" : "text-[var(--mw-gray-3)]")}>
          {value || placeholder}
        </span>
        <ChevronDown className="size-4 shrink-0 text-[var(--mw-gray-3)]" />
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        className="flex max-h-64 w-(--anchor-width) flex-col gap-0 overflow-y-auto rounded-[4px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-1 shadow-none"
      >
        {options.map((option) => {
          const isSelected = value === option;
          return (
            <button
              key={option}
              type="button"
              onClick={() => {
                onChange(option);
                setOpen(false);
              }}
              className={cn(
                "flex h-8 shrink-0 items-center rounded-[4px] px-3 text-start text-[14px] text-[#383C40] transition-colors dark:text-[var(--mw-gray-1)]",
                isSelected
                  ? "bg-[#E5F3FF] text-[#1890FF] dark:bg-[#2C4056]"
                  : "hover:bg-[#f5f7fa] dark:hover:bg-[#3a3b3f]",
              )}
            >
              <span className="flex-1 truncate">{option}</span>
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}

/** 左栏「使用人员」组织树：与「使用组织」一样用 useLazyOrgTree 懒加载取数（listSuperiorOrgs）。
 *  点击某个组织节点即聚焦它（focusedId 驱动该组织下人员的过滤加载）；箭头点击懒加载子级，
 *  懒加载后确无子级则视为叶子（无展开箭头）。 */
function OrgFocusTree({
  focusedId,
  onFocus,
  root,
  collapseNonce = 0,
}: {
  focusedId: string;
  onFocus: (orgId: string) => void;
  /** 外部（弹窗顶层）在进入上架设置时预载的一级组织状态。 */
  root: OrgTreeState;
  /** 每次值递增时收起全部已展开节点（如搜索清空后折叠左侧树）。 */
  collapseNonce?: number;
}) {
  const { root: managedRoot, expanded, childrenOf, toggleExpand, retryChildren, retryRoot, collapseAll } = useLazyOrgTree(root);

  // 外部折叠信号（清空搜索）变化时收起全部节点；初始 0 不触发。
  useEffect(() => {
    if (collapseNonce > 0) collapseAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在折叠信号变化时执行一次
  }, [collapseNonce]);

  const renderNode = (node: SuperiorOrg, depth: number) => {
    const orgId = String(node.id);
    const state = childrenOf(orgId);
    const isOpen = expanded.has(orgId);
    const isFocused = focusedId === orgId;
    // 已加载且确无子级 → 视为叶子：无展开箭头。
    const isLeaf = state !== undefined && !state.loading && !state.error && state.nodes.length === 0;
    const hasArrow = !isLeaf;
    return (
      <div key={orgId}>
        <div
          role="button"
          tabIndex={0}
          onClick={() => {
            onFocus(orgId);
            if (hasArrow) toggleExpand(orgId);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            onFocus(orgId);
            if (hasArrow) toggleExpand(orgId);
          }}
          className={cn(
            "flex h-8 cursor-pointer items-center gap-1 rounded-[4px] pr-2 text-[14px] leading-[22px] text-[var(--mw-gray-1)] outline-none",
            isFocused && "bg-[#e6f3ff] dark:bg-[#2C4056]",
          )}
          style={{ paddingLeft: 8 + depth * 16 }}
        >
          {hasArrow ? (
            <ChevronDown
              className={cn("size-3.5 shrink-0 text-[var(--mw-gray-3)] transition-transform", !isOpen && "-rotate-90")}
            />
          ) : (
            <span className="size-3.5 shrink-0" aria-hidden />
          )}
          <span className="truncate" title={orgNodeName(node)}>{orgNodeName(node)}</span>
        </div>
        {hasArrow && isOpen ? (
          state?.loading ? (
            <div className="flex h-8 items-center gap-1.5 pl-6 text-xs text-[var(--mw-gray-4)]">
              <Loader2 className="size-3.5 animate-spin" />
              加载中...
            </div>
          ) : state?.error ? (
            <button
              type="button"
              onClick={() => retryChildren(orgId)}
              className="h-8 pl-6 text-xs text-[var(--mw-brand)]"
            >
              加载失败，点击重试
            </button>
          ) : state && state.nodes.length > 0 ? (
            state.nodes.map((child) => renderNode(child, depth + 1))
          ) : null
        ) : null}
      </div>
    );
  };

  if (managedRoot.loading && managedRoot.nodes.length === 0) {
    return (
      <div className="flex h-12 items-center justify-center gap-1.5 text-[13px] text-[var(--mw-gray-3)]">
        <Loader2 className="size-3.5 animate-spin" />
        加载中...
      </div>
    );
  }
  if (managedRoot.error && managedRoot.nodes.length === 0) {
    return (
      <button
        type="button"
        onClick={retryRoot}
        className="flex h-12 w-full items-center justify-center text-[13px] text-[var(--mw-brand)]"
      >
        加载失败，点击重试
      </button>
    );
  }
  if (managedRoot.nodes.length === 0) {
    return <p className="px-3 py-4 text-[13px] leading-[20px] text-[var(--mw-gray-3)]">暂无组织</p>;
  }
  return <>{managedRoot.nodes.map((node) => renderNode(node, 0))}</>;
}

/**
 * 「上架资产中心」弹窗。
 *
 * 步骤一：上传安全扫描报告（拖拽 / 点击上传）。
 * 步骤二：上架设置（所属领域 / 岗位 / 建设主体 / 可推广范围 + 使用人员穿梭 + 使用组织）。
 * 提交（registerAsset + 发布记录回写）在本组件内完成，父级只需 onOpenChange。
 */
export function ExpertOnShelfDialog({
  open,
  entry,
  card,
  expertKind,
  expertSlug,
  assetType,
  extra,
  registeredRaw,
  onOpenChange,
}: ExpertOnShelfDialogProps) {
  /** 0 = 步骤一，1 = 步骤二。 */
  const [step, setStep] = useState(0);
  /** 发布记录回写（注册成功后落 experts/registry.json，卡片据此显示状态徽章）。 */
  const { updateKey: updatePublishRecord } = useExpertPublishRecord();

  // 步骤一
  const [report, setReport] = useState<File | null>(null);
  const [reportUploadStatus, setReportUploadStatus] = useState<ReportUploadStatus>("idle");
  const [reportResource, setReportResource] = useState<unknown>(null);
  const [dragActive, setDragActive] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  /** 上传请求序号：连选多个文件时只认最后一次的结果，避免旧响应覆盖新文件状态。 */
  const uploadSeqRef = useRef(0);

  // 步骤二
  const [domain, setDomain] = useState<string>("");
  /** 所属领域下拉选项：进入步骤二时由领域字典接口填充（仅取根节点 parentId===0）。保留了 id（businessTypeId 提交用）。 */
  const [domainOptions, setDomainOptions] = useState<DomainOption[]>([]);
  /** 所属岗位选中的路径（逐级 PostOption），提交时组 postIdPath / postNamePath。 */
  const [position, setPosition] = useState<PostOption[]>([]);
  /** 所属岗位级联选项：进入步骤二时由岗位接口填充（树形，逐级展开）。 */
  const [positionOptions, setPositionOptions] = useState<PostOption[]>([]);
  const [builder, setBuilder] = useState<string>("");
  /** 建设主体下拉选项：进入步骤二时由建设主体接口填充。保留了 key（constructionType 提交用）。 */
  const [builderOptions, setBuilderOptions] = useState<BuilderOption[]>([]);
  const [scope, setScope] = useState<"all" | "custom">("all");
  const [useOrg, setUseOrg] = useState<SelectedOrg[]>([]);
  /** 上架提交中（打包/上传/注册期间），禁用提交按钮防止重复点击。 */
  const [submitting, setSubmitting] = useState(false);
  /** 卡片是否含技能（来源见卡片计算，页面侧算好传入）：自建包走 source.skillCount，资产走 skillIds。 */
  const [hasSkill, setHasSkill] = useState(false);
  /** 人员姓名查询词（输入框防抖提交，可按姓名过滤当前组织下人员）。 */
  const [userSearch, setUserSearch] = useState("");
  /** 当前聚焦的组织 id：驱动该组织下人员的过滤加载；空串 = 组织树尚未加载（不加载人员）。 */
  const [focusedOrgId, setFocusedOrgId] = useState("");
  /** 进入上架设置时预载的一级组织列表（组织根）：使用组织/使用人员两棵树共享，避免切「指定范围」才请求。 */
  const [orgRoot, setOrgRoot] = useState<OrgTreeState>({ nodes: [], loading: false, error: false });
  /** 使用人员候选列表（queryNonsensitiveUsers 分页结果，已排除已选人员）。 */
  const [candidateUsers, setCandidateUsers] = useState<NonsensitiveUser[]>([]);
  const [candidateTotal, setCandidateTotal] = useState<number | null>(null);
  /** 当前已加载的最后一页；驱动「加载更多」下一页。 */
  const [personPage, setPersonPage] = useState(1);
  const [personLoading, setPersonLoading] = useState(false);
  const [personError, setPersonError] = useState(false);
  /** 最近一页是否已加载完（返回行数 < 每页条数即末页）：接口未返回 total 时据此判定是否还有下一页。 */
  const [personAllLoaded, setPersonAllLoaded] = useState(false);
  /** 已提交的搜索词（防抖后）；「重试/加载更多」沿用当前关键词。 */
  const [personKeyword, setPersonKeyword] = useState("");
  /** 姓名搜索提交触发号：每次回车 +1，确保相同关键词/清空搜索也触发人员重载（值 trigger 与值本身解耦）。 */
  const [personSearchTick, setPersonSearchTick] = useState(0);
  /** 左侧组织树折叠信号：每次清空搜索 +1，通知 OrgFocusTree 收起全部已展开节点。 */
  const [orgTreeCollapseNonce, setOrgTreeCollapseNonce] = useState(0);
  const [checkedUserIds, setCheckedUserIds] = useState<Set<string>>(new Set());
  const [grantedUserIds, setGrantedUserIds] = useState<Set<string>>(new Set());
  /** 已选人员明细（右栏扁平列表、按加入顺序展示，不做组织分组；独立于候选项，避免受当前查询影响消失）。 */
  const [grantedDetails, setGrantedDetails] = useState<Record<string, NonsensitiveUser>>({});
  const [checkedGrantedIds, setCheckedGrantedIds] = useState<Set<string>>(new Set());
  /** 人员查询序号：新搜索取代旧的进行中请求（连搜/翻页竞态保护）。 */
  const searchSeqRef = useRef(0);
  /** 关闭复位定时器句柄：打开时取消残留复位，避免 300ms 内重开被上次复位清空。 */
  const resetTimerRef = useRef<number | null>(null);
  /** 已按 registeredRaw 回显过表单的对象引用：同一对象不再重复回显，避免覆盖用户改动。 */
  const prefilledRawRef = useRef<unknown>(null);

  // 弹窗受控打开（父组件 open 置 true），不走 handleOpenChange(true)；由 open 驱动的 effect 同步 hasSkill。
  useEffect(() => {
    if (!open) return;
    setHasSkill(card?.hasSkill ?? false);
    // 每次打开重置回显守卫，使重开同一卡片也能重新按 registeredRaw 回显。
    prefilledRawRef.current = null;
  }, [open, card?.hasSkill]);

  /** 关闭并复位全部步骤状态，避免下次打开残留上一次的选择。 */
  const handleOpenChange = (next: boolean) => {
    // 提交进行中禁止关闭（含右上角 X / 取消 / ESC / 遮罩），防止打包/上传/注册被中途打断。
    if (!next && submitting) return;
    onOpenChange(next);
    // 打开时取消尚未执行的复位定时器，避免上次关闭后 300ms 的残留复位清掉新选择。
    if (next) {
      if (resetTimerRef.current != null) {
        window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
      return;
    }
    // 关闭后延迟复位全部状态（等待关闭动画结束），下次打开从干净状态开始。
    resetTimerRef.current = window.setTimeout(() => {
      resetTimerRef.current = null;
      setStep(0);
      setReport(null);
      setReportUploadStatus("idle");
      setReportResource(null);
      uploadSeqRef.current += 1;
      setDragActive(false);
      setDomain("");
      setPosition([]);
      setBuilder("");
      setScope("all");
      setUseOrg([]);
      setUserSearch("");
      setFocusedOrgId("");
      setOrgRoot({ nodes: [], loading: false, error: false });
      setCandidateUsers([]);
      setCandidateTotal(null);
      setPersonPage(1);
      setPersonLoading(false);
      setPersonError(false);
      setPersonAllLoaded(false);
      setPersonKeyword("");
      searchSeqRef.current += 1;
      setCheckedUserIds(new Set());
      setGrantedUserIds(new Set());
      setGrantedDetails({});
      setCheckedGrantedIds(new Set());
      setGrantedSearch("");
    }, 300);
  };

  /**
   * 选中/拖入文件后立即上传：上架申请需要先拿到扫描报告的资源标识。
   * 拖入多个文件时只取第一个，与点击上传的单选语义一致。
   */
  const takeFirstFile = (files: FileList | null) => {
    const file = files?.item(0);
    if (!file) return;
    // 前端限制安全扫描报告格式：仅 Word（.doc/.docx）。取扩展名小写匹配，不依赖 MIME（不同环境类型不一）。
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (ext !== "doc" && ext !== "docx") {
      toast.error("安全扫描报告仅支持 Word 文档（.doc/.docx）");
      return;
    }
    // 前端限制大小：单文件不超过 30M（与资产包上传一致），超限直接提示、不上传。
    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error("安全扫描报告不能超过 30M");
      return;
    }
    setReport(file);
    setReportResource(null);
    setReportUploadStatus("uploading");
    const seq = uploadSeqRef.current + 1;
    uploadSeqRef.current = seq;
    void (async () => {
      try {
        const resource = await uploadAssetResource(file);
        if (uploadSeqRef.current !== seq) return; // 已被更晚的选择取代，丢弃旧结果
        setReportResource(resource);
        setReportUploadStatus("done");
      } catch (error) {
        if (uploadSeqRef.current !== seq) return;
        setReportUploadStatus("error");
        toast.error(error instanceof Error ? error.message : "文件上传失败，请稍后重试");
      }
    })();
  };

  /** 左栏候选列表（含已移到右侧的人员——后者仍展示但置灰不可勾选）。 */
  const selectableCandidates = useMemo(
    () => candidateUsers.filter((user) => !grantedUserIds.has(user.userId)),
    [candidateUsers, grantedUserIds],
  );

  /** 是否已无更多可加载：有 total 时按「已加载 ≥ 总数」；total 缺失时看最近一页是否已拉满
   *  （返回行数 < 每页条数即末页），避免 total 缺失时「加载更多」无限空转。 */
  const peopleExhausted =
    (candidateTotal !== null && candidateUsers.length >= candidateTotal) || personAllLoaded;

  /** 已选人员姓名查询词（右栏输入框本地过滤已选列表）。 */
  const [grantedSearch, setGrantedSearch] = useState("");

  /** 已选人员（右栏）扁平列表：仅按加入顺序展示，不含所属组织分组。 */
  const grantedUsers = useMemo(() => Object.values(grantedDetails), [grantedDetails]);
  /** 已选人员按姓名过滤后的视图，驱动右栏计数与展示。 */
  const grantedViewUsers = useMemo(() => {
    const kw = grantedSearch.trim().toLowerCase();
    return !kw
      ? grantedUsers
      : grantedUsers.filter((u) => userDisplayName(u).toLowerCase().includes(kw));
  }, [grantedUsers, grantedSearch]);
  const grantedViewCount = grantedViewUsers.length;

  /** 步骤二必填项是否完整：所属领域/岗位/资产来源必填；选「指定范围」时使用人员与使用组织至少择其一数据。 */
  const canSubmit =
    Boolean(domain) && position.length > 0 && Boolean(builder) &&
    (scope === "all" || grantedUsers.length > 0 || useOrg.length > 0) &&
    !submitting;

  const toggleInSet = (set: Set<string>, id: string): Set<string> => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  const moveToGranted = () => {
    if (checkedUserIds.size === 0) return;
    const chosen = candidateUsers.filter((user) => checkedUserIds.has(user.userId));
    setGrantedUserIds((prev) => new Set([...prev, ...checkedUserIds]));
    if (chosen.length > 0) {
      setGrantedDetails((prev) => {
        const next = { ...prev };
        for (const user of chosen) next[user.userId] = user;
        return next;
      });
    }
    setCheckedUserIds(new Set());
  };

  const moveBackFromGranted = () => {
    if (checkedGrantedIds.size === 0) return;
    setGrantedUserIds((prev) => {
      const next = new Set(prev);
      for (const id of checkedGrantedIds) next.delete(id);
      return next;
    });
    setGrantedDetails((prev) => {
      const next = { ...prev };
      for (const id of checkedGrantedIds) delete next[id];
      return next;
    });
    setCheckedGrantedIds(new Set());
  };

  /** 拉取一页非敏感用户；pageNum=1 时替换候选，否则追加（「加载更多」）。
   *  传 queryOrgId 时按该组织过滤人员；空串 = 全局搜索/默认列表。 */
  const loadPeople = useCallback(
    (queryKeyword: string, queryOrgId: string, pageNum: number, append: boolean) => {
      if (pageNum === 1) {
        searchSeqRef.current += 1;
        setPersonLoading(true);
        setPersonError(false);
        // 整页重载（切组织/搜索）：先清空旧列表，让主区显示全幅「加载中」，
        // 避免上一组织的残留数据占满列表、底部仅有细条加载而无明显反馈。
        setCandidateUsers([]);
        // 候选列表重置后，上一组织/关键词残留的勾选（id 已不在当前列表）须一并清掉，
        // 否则「勾选数/可勾选数」计数与可见列表错位、全选态受残留 id 干扰。
        setCheckedUserIds(new Set());
        // 新查询开始前暂按「未到末页」处理，待响应回来据实更新，避免旧末页状态误藏「加载更多」。
        setPersonAllLoaded(false);
      }
      const seq = searchSeqRef.current;
      void queryNonsensitiveUsers({
        ...(queryKeyword ? { vagueCondition: queryKeyword } : {}),
        ...(queryOrgId ? { orgId: queryOrgId } : {}),
        pageNum,
        pageSize: PEOPLE_PAGE_SIZE,
      })
        .then((page) => {
          if (seq !== searchSeqRef.current) return; // 已被更新的搜索取代，丢弃旧响应
          setCandidateUsers((prev) => (append ? [...prev, ...page.users] : page.users));
          setCandidateTotal(page.total);
          // 返回不足一页即视为末页（total 缺失时的翻页边界），驱动「加载更多」显隐。
          setPersonAllLoaded(page.users.length < PEOPLE_PAGE_SIZE);
          setPersonPage(pageNum);
          setPersonKeyword(queryKeyword);
          setPersonLoading(false);
          setPersonError(false);
        })
        .catch(() => {
          if (seq !== searchSeqRef.current) return;
          setPersonLoading(false);
          setPersonError(true);
        });
    },
    [],
  );

  const loadMorePeople = () => {
    if (personLoading) return;
    loadPeople(personKeyword, focusedOrgId, personPage + 1, true);
  };

  // 聚焦组织、已提交关键词或搜索触发号变化时重载第 1 页。
  // 组织树默认不选中节点（focusedOrgId 为空串）：此时仍加载人员名单，只是不带 orgId 走全局查询；
  // 用户点击某组织后带该 orgId 按组织过滤。搜索/切组织/回车提交（含同名/清空）都走这里，单一路径不重复请求。
  useEffect(() => {
    if (step !== 1) return;
    loadPeople(personKeyword, focusedOrgId, 1, false);
  }, [focusedOrgId, step, personKeyword, personSearchTick, loadPeople]);

  // 进入上架设置（step 1）时预载一级组织列表，供使用人员/使用组织两棵树共享。
  // 不自动选中任何组织节点：使用人员组织树默认无选中，等待用户点击某组织后再按该组织加载人员。
  useEffect(() => {
    if (step !== 1) return;
    let cancelled = false;
    setOrgRoot((prev) => ({ ...prev, loading: true, error: false }));
    void listSuperiorOrgs()
      .then((response) => {
        if (cancelled) return;
        const nodes = orgChildrenOf(response.data);
        setOrgRoot({ nodes, loading: false, error: false });
      })
      .catch(() => {
        if (cancelled) return;
        setOrgRoot((prev) => ({ ...prev, loading: false, error: true }));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 进入上架设置时仅预拉一次一级组织，聚焦交由用户点击
  }, [step]);

  // 进入步骤二时拉取领域字典，仅取根节点（parentId===0）作为「所属领域」下拉选项。
  useEffect(() => {
    if (step !== 1) return;
    void listDomains()
      .then((response) => {
        const roots = (response.data ?? [])
          .filter((node) => String(node.parentId ?? "") === "0")
          .map((node) => ({
            id: String(node.id ?? ""),
            name: node.domainName?.trim() ?? "",
          }))
          .filter((option) => option.name && option.id);
        // 去重：同一名称可能出现多个根节点，避免下拉 key 冲突（保留首个的 id 供 businessTypeId 提交）。
        const seen = new Set<string>();
        const dedup = roots.filter((option) => {
          if (seen.has(option.name)) return false;
          seen.add(option.name);
          return true;
        });
        setDomainOptions(dedup);
      })
      // 领域列表加载失败暂不影响进入步骤二，仅静默吞掉。
      .catch(() => {});

    void listConstructionTypes()
      .then((response) => {
        const entries = (response.data ?? [])
          .map((item) => ({
            key: item.key?.trim() ?? "",
            label: item.label?.trim() ?? "",
          }))
          .filter((option) => option.label && option.key);
        // 去重：接口可能出现重复名称，避免下拉 key 冲突（保留首个的 key 供 constructionType 提交）。
        const seenLabels = new Set<string>();
        const dedupBuilders = entries.filter((option) => {
          if (seenLabels.has(option.label)) return false;
          seenLabels.add(option.label);
          return true;
        });
        setBuilderOptions(dedupBuilders);
      })
      // 建设主体加载失败暂不影响进入步骤二，仅静默吞掉。
      .catch(() => {});

    // 进入步骤二时拉取岗位树，映射为「所属岗位」级联选项。
    void queryPositions()
      .then((response) => {
        setPositionOptions(toPostOptions(response.data ?? []));
      })
      // 岗位列表加载失败暂不影响进入步骤二，仅静默吞掉。
      .catch(() => {});
  }, [step]);

  // 有过上架申请的卡片（rejected/off_shelf 等已注册）点击上架进入上架设置时，按 registeredRaw
  // （queryRegisteredAssets 原始命中对象）回显表单：领域/范围/使用组织/使用人员/所属岗位。
  // 建设主体单独由下方 effect 按 constructionType key→label 回显，避免 builderOptions 加载
  // 影响其余字段；仅对同一 raw 对象执行一次（prefilledRawRef 守卫），避免覆盖用户改动。
  useEffect(() => {
    if (step !== 1) return;
    const raw = registeredRaw;
    if (typeof raw !== "object" || raw === null) return;
    if (prefilledRawRef.current === raw) return;
    prefilledRawRef.current = raw;
    const rawDomain = Reflect.get(raw, "businessTypeName");
    if (typeof rawDomain === "string" && rawDomain.trim()) setDomain(rawDomain.trim());
    const rawScope = Reflect.get(raw, "pubScope");
    const isCustom = rawScope === 2 || rawScope === "2";
    setScope(isCustom ? "custom" : "all");
    if (isCustom) {
      const rawOrgs = Reflect.get(raw, "assignOrgParamList");
      if (Array.isArray(rawOrgs)) {
        const orgs: SelectedOrg[] = [];
        for (const org of rawOrgs) {
          if (typeof org !== "object" || org === null) continue;
          const orgPath = Reflect.get(org, "orgPath");
          const orgName = Reflect.get(org, "orgName");
          if (typeof orgPath === "string" && orgPath.trim() && typeof orgName === "string" && orgName.trim()) {
            orgs.push({ orgPath: orgPath.trim(), orgName: orgName.trim() });
          }
        }
        setUseOrg(orgs);
      }
      const rawUsers = Reflect.get(raw, "assignUserParamList");
      if (Array.isArray(rawUsers)) {
        // 先按卡片原始 userId/userName 收集已选；但提交右侧展示不走 userName——
        // 经 queryNonsensitiveUsers 按 userName 精准查询补齐 realName 后一次性落盘，
        // 避免 userName 短暂闪现再切 realName。（提交用 realName，缺省回退 userName。）
        const details: Record<string, NonsensitiveUser> = {};
        const ids = new Set<string>();
        for (const user of rawUsers) {
          if (typeof user !== "object" || user === null) continue;
          const rawId = Reflect.get(user, "userId");
          const rawName = Reflect.get(user, "userName");
          const userId = typeof rawId === "string" || typeof rawId === "number" ? String(rawId).trim() : "";
          const userName = typeof rawName === "string" ? rawName.trim() : "";
          if (!userId || !userName) continue;
          ids.add(userId);
          details[userId] = { userId, userName };
        }
        if (ids.size === 0) {
          setGrantedUserIds(ids);
          setGrantedDetails(details);
        } else {
          void Promise.all(
            Object.values(details).map((u) =>
              queryNonsensitiveUsers({ userName: u.userName, pageNum: 1, pageSize: 1 })
                .then((page) => {
                  // 精准查询应按姓名命中；仍按 userId 交叉核对，命中即取 realName。
                  const hit = page.users.find((cand) => cand.userId === u.userId) ?? page.users[0];
                  return hit?.realName?.trim() ? { userId: u.userId, realName: hit.realName.trim() } : null;
                })
                .catch(() => null),
            ),
          ).then((results) => {
            // 查询窗口期右侧保持空、不外显 false state：realName 就绪后一次性落盘，无 userName 闪现。
            const final: Record<string, NonsensitiveUser> = { ...details };
            for (const hit of results) {
              if (hit?.realName && final[hit.userId]) final[hit.userId] = { ...final[hit.userId], realName: hit.realName };
            }
            setGrantedUserIds(ids);
            setGrantedDetails(final);
          });
        }
      }
    }
    // 所属岗位回显单独由下方 effect 按 postIdPath 在岗位树中逐级反查 label，
    // 不在此拆分 postNamePath（label 可能含 "/"，如「产品/内容运营」）。
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅按 step/registeredRaw 触发一次回显
  }, [step, registeredRaw]);

  // 建设主体回显：按 constructionType key 反查 label（builder 状态存 label，提交按 label 还原 key）。
  // 依赖 builderOptions 异步加载；options 就绪且当前未选时填一次（prev || label 不覆盖用户改动）。
  useEffect(() => {
    if (step !== 1) return;
    const raw = registeredRaw;
    if (typeof raw !== "object" || raw === null) return;
    const constructionRaw = Reflect.get(raw, "constructionType");
    const constructionKey = typeof constructionRaw === "string" ? constructionRaw.trim() : "";
    if (!constructionKey || builderOptions.length === 0) return;
    const label = builderOptions.find((option) => option.key === constructionKey)?.label ?? "";
    if (!label) return;
    setBuilder((prev) => prev || label);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅按 step/registeredRaw/builderOptions 触发
  }, [step, registeredRaw, builderOptions]);

  // 所属岗位回显：按 postIdPath 逐级在岗位树中反查 label，组回 PostOption 路径。
  // 不回显时 position 为空，prev 守卫避免覆盖用户手动选择；岗位树异步加载后就绪再触发。
  useEffect(() => {
    if (step !== 1) return;
    const raw = registeredRaw;
    if (typeof raw !== "object" || raw === null || positionOptions.length === 0) return;
    const rawPosts = Reflect.get(raw, "postList");
    if (!Array.isArray(rawPosts) || !rawPosts[0] || typeof rawPosts[0] !== "object") return;
    const rawPostIdPath = Reflect.get(rawPosts[0], "postIdPath");
    if (typeof rawPostIdPath !== "string" || !rawPostIdPath.trim()) return;
    const idParts = rawPostIdPath.split("/").map((s) => s.trim()).filter(Boolean);
    if (idParts.length === 0) return;
    // 沿树逐级走，任一 id 找不到即放弃回显（避免错配）。
    let nodes = positionOptions;
    const path: PostOption[] = [];
    let matched = true;
    for (const id of idParts) {
      const node = nodes.find((n) => n.id === id);
      if (!node) {
        matched = false;
        break;
      }
      path.push(node);
      nodes = node.children ?? [];
    }
    if (matched) {
      setPosition((prev) => (prev.length > 0 ? prev : path));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅按 step/registeredRaw/positionOptions 触发
  }, [step, registeredRaw, positionOptions]);

  const submit = async () => {
    if (submitting) return; // 提交中，防止重复点击
    setSubmitting(true);
    try {
      await doSubmit();
    } finally {
      setSubmitting(false);
    }
  };

  const doSubmit = async () => {
    // 资产类型：随入口页传入（我的专家→expert，我的专家团→group）。
    const registerAssetType: "expert" | "group" = assetType;
    // 点击提交后：打包专家 zip 包并调用上传接口，拿到 filePath 供表单 filePath 字段。
    const packageKind = expertKind ?? (entry?.kind === "personal" ? "personal" : entry?.kind === "preset" ? "preset" : "installed");
    const slug = expertSlug ?? entry?.slug;
    let assetFilePath = "";
    if (slug) {
      try {
        const zip = await exportExpertPackageZip(packageKind, slug);
        assetFilePath = await uploadAssetPackageFile(zip.zipBytes as Uint8Array<ArrayBuffer>, registerAssetType, zip.filename);
      } catch (error) {
        console.warn("[onshelf] 打包或上传失败", error);
        toast.error(error instanceof Error ? error.message : "专家包打包或上传失败，请稍后重试");
        return;
      }
    }
    // 提交时才确定资产 ID：卡片有 assetId 直接沿用；无（自建包）→ createAssetId 生成。
    let resolvedAssetId = (card?.assetId ?? "").trim();
    if (!resolvedAssetId) {
      try {
        resolvedAssetId = (await createAssetId({ assetType: registerAssetType, sourceChannel: "client_publish" })) ?? "";
      } catch (error) {
        console.warn("[onshelf] 提交 assetId 生成失败", error);
        toast.error("资产 ID 生成失败，请稍后重试");
        return;
      }
    }
    // assetId 非空校验：生成失败（null）则拦截提交。
    if (!resolvedAssetId) {
      toast.error("资产 ID 尚未生成，请稍后重试");
      return;
    }
    // 资产图标：卡片头像若是 base64 data URI，转 File（SVG 栅格化为 PNG）走与安全报告同一资源
    // 上传接口拿 fileUrl；上传失败/非 data URI 不阻塞上架，iconPath 兜底为 null。
    let iconPath: string | null = null;
    const avatar = card?.avatarSrc?.trim();
    if (avatar && avatar.startsWith("data:")) {
      try {
        const iconFile = await avatarToUploadFile(avatar, `expert-icon-${slug || "asset"}`);
        if (iconFile) {
          const uploaded = await uploadAssetResource(iconFile);
          if (uploaded && typeof uploaded === "object" && "fileUrl" in uploaded) {
            iconPath = String((uploaded as { fileUrl?: unknown }).fileUrl ?? "");
          }
        }
      } catch (error) {
        console.warn("[onshelf] 图标上传失败，iconPath 置空", error);
      }
    }
    // 上架设置提交表单：字段值与接口契约对齐；未在此描述的字段一律为 null。
    const selectedDomain = domainOptions.find((option) => option.name === domain);
    const selectedBuilder = builderOptions.find((option) => option.label === builder);
    // 卡片标签：数组按 `,` 拼接为字符串（逐项去空白）；卡片无标签时为空串→不传该字段。
    const tagsString = (card?.tags ?? []).map((tag) => tag.trim()).filter(Boolean).join(",");
    const form: ExpertAssetRegisterParams = {
      assetId: resolvedAssetId,
      assetType: registerAssetType,
      assetName: card?.name || null,
      sourceChannel: "client_publish",
      summary: card?.description || null,
      supportTerminalTypes: "MobileCoder,MobileWork",
      pubScope: scope === "all" ? 1 : 2, // 全网发布=1，指定范围=2
      constructionType: selectedBuilder?.key ?? null,
      businessTypeId: selectedDomain ? Number(selectedDomain.id) : null,
      businessTypeName: domain,
      // 全网发布（pubScope=1）时按接口语义不附带任何范围授权，避免此前钉选范围残留的授权被误带。
      assignOrgParamList: scope === "all" ? [] : useOrg,
      assignUserParamList:
        scope === "all"
          ? []
          : Object.values(grantedDetails).map((u) => ({
              userId: u.userId,
              userName: u.realName?.trim() || u.userName,
            })),
      postList: position.length
        ? [
            {
              postIdPath: position.map((option) => option.id).join("/"),
              postNamePath: position.map((option) => option.label).join("/"),
            },
          ]
        : null,
      iconPath,
      filePath: assetFilePath.trim() || null,
      securityReportPath:
        reportResource && typeof reportResource === "object" && "fileUrl" in reportResource
          ? String((reportResource as { fileUrl?: unknown }).fileUrl ?? "")
          : null,
      versionNum: resolveVersionNum(card?.latestVersion),
      // 卡片无标签时省略 tags 字段（避免向接口传空串）。
      ...(tagsString ? { tags: tagsString } : {}),
      extra: typeof extra === "string" && extra.trim() ? extra : null,
    };
    // 真正调用上架接口提交表单（POST /asset/api/v1/out/manager/register）。
    try {
      // console.log('>>>>>>',form);
      const registerResult = await registerAsset(form);
      console.log("上架提交成功=========", registerResult);
      // 成功提示优先用接口返回的 msg；为空时回退固定文案。
      const successMsg =
        registerResult?.msg?.trim() ||
        (assetType === "group" ? "专家团上架申请提交成功" : "专家上架申请提交成功");
      toast.success(successMsg);
    } catch (error) {
      console.warn("[onshelf] 上架提交失败", error);
      toast.error(error instanceof Error ? error.message : "上架提交失败，请稍后重试");
      return;
    }
    // 提交成功后先复位提交中状态，再关窗（handleOpenChange 守卫依据 submitting 放行程序化关闭）。
    setSubmitting(false);
    // 注册成功：先关弹窗（注册已成功，后续查询/落库对用户是后台收尾，大目录指纹
    // 计算可达秒级，不该让弹窗吊着）；再落确定的发布记录（isRegister/registeredAssetId，
    // 与技能域 use-skill-publish 同构），并查注册资产列表补充
    // assetStatus/assetInfoId/workOrderId——状态查询失败/未命中只影响状态字段缺省
    // （isRegister 已落，进页批量刷新有候选可补状态），回写失败只 warn。
    handleOpenChange(false);
    if (!slug) {
      console.warn("[onshelf] missing expertSlug, skip publish record");
      return;
    }
    let matched: RegisteredAssetRow | undefined;
    let contentMd5: string | undefined;
    // 状态查询与目录指纹并行；各自失败互不影响落库（与技能域 use-skill-publish 同构）。
    await Promise.all([
      queryRegisteredAssets({
        pageNum: 1,
        pageSize: 200,
        assetIds: [resolvedAssetId],
        assetType: registerAssetType,
      })
        .then((rows) => {
          matched = rows.find((row) => row.assetId === resolvedAssetId);
        })
        .catch((queryError) => {
          console.warn("[onshelf] failed to query registered assets", queryError);
        }),
      getExpertContentMd5(packageKind, slug)
        .then((md5) => {
          contentMd5 = md5;
        })
        .catch((md5Error) => {
          console.warn("[onshelf] failed to compute expert contentMd5", md5Error);
        }),
    ]);
    try {
      await updatePublishRecord(slug, (current) => {
        const next = {
          ...current,
          custom: {
            ...current?.custom,
            isRegister: true,
            registeredAssetId: resolvedAssetId,
            registeredAssetType: registerAssetType,
            ...(domain.trim() ? { businessTypeName: domain.trim() } : {}),
            ...(matched?.assetStatus ? { assetStatus: matched.assetStatus } : {}),
            ...(matched?.assetInfoId ? { assetInfoId: matched.assetInfoId } : {}),
            ...(matched?.workOrderId ? { workOrderId: matched.workOrderId } : {}),
            ...(contentMd5 ? { contentMd5 } : {}),
          },
        };
        return next;
      });
    } catch (recordError) {
      console.warn("[onshelf] failed to record register info", recordError);
    }
    // 上架成功：把 assetId 绑到「我的专家」条目，市场召唤同一专家时按 assetId
    // 命中并复用本地源，不再下载安装成同 agentId 的第二条条目而冲突。失败不阻塞上架。
    if (packageKind === "personal" && slug) {
      await bindExpertAssetId(slug, resolvedAssetId).catch((error) => {
        console.warn("[onshelf] bind expert assetId failed", error);
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="w-[60.8%] max-w-[876px]! gap-0 overflow-hidden rounded-[8px] bg-[#FFFFFF] dark:bg-[#2F3034] p-0"
        showCloseButton={false}
      >
        {/* 标题栏：标题左对齐，关闭按钮贴右上角 */}
        <div className="flex items-center justify-between px-6 pb-4 pt-5">
          <DialogTitle className="text-[20px] font-semibold text-[#121314] dark:text-[#F9FAFC]">
            上架资产中心
          </DialogTitle>
          <button
            type="button"
            aria-label="关闭"
            onClick={() => handleOpenChange(false)}
            disabled={submitting}
            className="flex size-6 shrink-0 items-center justify-center rounded text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-gray-1)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* 步骤条点击仅允许「返回上一步」：step1 时点「上传安全扫描报告」回 step0；
            step0→step1 只能走「下一步」按钮，前向跳转一律禁止。 */}
        <OnShelfStepper
          current={step}
          onStepClick={setStep}
          canJumpToStep={(target) => target === 0 && step === 1}
        />

        {step === 0 ? (
          <>
            {/* 告警条：有技能需上传报告；无技能提示可直接进入下一步。 */}
            <div
              className={`mx-6 mt-6 flex items-center gap-2 rounded-[4px] px-4 py-2.5 ${hasSkill ? "bg-[#FEF9EC] dark:bg-[#3a3b3f]" : "bg-[#ECFCF4] dark:bg-[#3a3b3f]"}`}
            >
              {hasSkill ? (
                <WarningDotIcon className="size-4 shrink-0" />
              ) : (
                <SuccessDotIcon className="size-4 shrink-0" />
              )}
              <span className="text-[13px] leading-[20px] text-[var(--mw-gray-1)]">
                {hasSkill
                  ? "检测到该资产具有技能，需上传安全扫描报告后方可继续申请上架"
                  : "该资产暂无技能，无需上传安全扫描报告，可直接进入下一步"}
              </span>
            </div>

            {/* 上传区：点整块区域或「点击上传」都打开文件选择；同时接受拖拽。无技能资产无需上传报告，隐藏。 */}
            <div className="px-6 pt-4">
              {hasSkill ? (
                <>
              <input
                ref={inputRef}
                type="file"
                className="hidden"
                onChange={(event) => {
                  takeFirstFile(event.target.files);
                  // 复位 value：同一文件连续选择两次也要触发 change。
                  event.target.value = "";
                }}
              />
              <div
                role="button"
                tabIndex={0}
                onClick={() => inputRef.current?.click()}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    inputRef.current?.click();
                  }
                }}
                onDragEnter={(event) => {
                  event.preventDefault();
                  setDragActive(true);
                }}
                onDragOver={(event) => event.preventDefault()}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragActive(false);
                  takeFirstFile(event.dataTransfer.files);
                }}
                className={cn(
                  "flex min-h-[240px] cursor-pointer flex-col items-center justify-center gap-5 rounded-[8px] border border-dashed px-6 text-center transition-colors outline-none",
                  dragActive || report
                    ? "border-[var(--mw-brand)] bg-[var(--mw-row-active-bg)]"
                    : "border-[var(--mw-gray-6)] bg-[#F7F9FB] dark:bg-[#3a3b3f]",
                )}
              >
                {report ? (
                  <div className="flex flex-col items-center gap-3">
                    <SelectedFileIcon />
                    <span className="max-w-full truncate text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
                      {report.name}
                    </span>
                    {reportUploadStatus === "uploading" ? (
                      <span className="flex items-center gap-2 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
                        <Loader2 className="size-4 shrink-0 animate-spin text-[var(--mw-brand)]" />
                        正在上传文件，请等待...
                      </span>
                    ) : reportUploadStatus === "error" ? (
                      <span className="text-[14px] leading-[22px] text-[#E5616E]">
                        上传失败，请重新选择文件
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 text-[14px] leading-[22px] text-[#1890FF]">
                        <svg viewBox="0 0 16 16" className="size-4 shrink-0" aria-hidden>
                          <path
                            d="M7.9058 2.7936c2.944 0 5.3037 2.3467 5.3037 5.2084 0 2.8616-2.3596 5.2083-5.3037 5.2083-2.4616 0-4.5145-1.6405-5.1214-3.8509l-1.0334.1686c.6914 2.7142 3.1849 4.724 6.1548 4.724 3.5034 0 6.3453-2.7982 6.3453-6.25C13.9062 4.5502 11.0644 1.752 7.5609 1.752 5.4614 1.752 3.6 2.7564 2.445 4.304 2.445 4.304 2.445 1.752 2.445 1.752H1.406v3.146c0 .2761.2238.5.5.5l3.1268-.0001v-1.044H3.46c.9345-1.47 2.5955-2.4536 4.4458-2.4536Z"
                            fill="#1890FF"
                          />
                        </svg>
                        点击重新选择
                      </span>
                    )}
                  </div>
                ) : (
                  <>
                    <UploadFileIllustration className="size-[45px]" />
                    <span className="text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
                      将文件拖拽到此区域，或 <span className="text-[var(--mw-brand)]">点击上传</span>
                    </span>
                  </>
                )}
              </div>
                </>
              ) : (
                /* 无技能：上传区完全隐藏，仅以同高空占位撑住对话框原始高度，避免两种状态间跳动。 */
                <div className="min-h-[240px]" aria-hidden />
              )}
            </div>

            {/* 底部：取消 / 下一步（文件上传成功后才可继续） */}
            <div className="flex items-center justify-center gap-6 px-6 py-6">
              <button
                type="button"
                onClick={() => handleOpenChange(false)}
                disabled={submitting}
                className="h-10 w-[194px] rounded-[4px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] text-[14px] leading-[22px] text-[var(--mw-gray-1)] transition-colors hover:bg-[var(--mw-gray-9)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                // 无技能资产无需上传报告，可直接进入下一步；有技能则需等上传成功。
                disabled={hasSkill && reportUploadStatus !== "done"}
                onClick={() => setStep(1)}
                className="h-10 w-[194px] rounded-[4px] bg-[var(--mw-brand)] text-[14px] leading-[22px] text-white transition-colors hover:bg-[var(--mw-brand)]/85 disabled:cursor-not-allowed disabled:bg-[#A8CBF2] disabled:hover:bg-[#A8CBF2] dark:disabled:bg-[#3a3b3f] dark:disabled:hover:bg-[#3a3b3f]"
              >
                下一步
              </button>
            </div>
          </>
        ) : (
          <>
            {/* 上架设置表单 */}
            <div className="grid grid-cols-2 gap-x-5 gap-y-5 px-6 pt-6">
              <label className="flex flex-col gap-2">
                <RequiredLabel>所属领域</RequiredLabel>
                <FieldSelect
                  value={domain}
                  placeholder="请选择技能领域"
                  options={domainOptions.map((option) => option.name)}
                  onChange={setDomain}
                />
              </label>
              <label className="flex flex-col gap-2">
                <RequiredLabel>所属岗位</RequiredLabel>
                <PositionCascader
                  options={positionOptions}
                  value={position.map((option) => option.label).join(" / ")}
                  onChange={setPosition}
                />
              </label>
              <label className="flex flex-col gap-2">
                <RequiredLabel>资产来源</RequiredLabel>
                <FieldSelect
                  value={builder}
                  placeholder="请选择资产来源"
                  options={builderOptions.map((option) => option.label)}
                  onChange={setBuilder}
                />
              </label>
              <div className="flex flex-col gap-2">
                <RequiredLabel>可推广范围</RequiredLabel>
                <RadioGroup
                  value={scope}
                  onValueChange={(next: string | null) => setScope(next === "all" ? "all" : "custom")}
                  className="flex h-9 items-center gap-8"
                >
                  <label className="flex cursor-pointer items-center gap-2 text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
                    <RadioGroupItem
                      value="all"
                      className="border-[var(--mw-gray-6)] bg-[var(--mw-surface)] data-checked:border-[var(--mw-brand)] data-checked:bg-[var(--mw-brand)]"
                    />
                    全网发布
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
                    <RadioGroupItem
                      value="custom"
                      className="border-[var(--mw-gray-6)] bg-[var(--mw-surface)] data-checked:border-[var(--mw-brand)] data-checked:bg-[var(--mw-brand)]"
                    />
                    指定范围
                  </label>
                </RadioGroup>
              </div>
            </div>

            {/* 使用人员/使用组织：仅「指定范围」时展示，全网发布时隐藏 */}
            {scope === "custom" && (
            <div className="mx-6 mt-5 flex min-w-0 flex-col gap-4 rounded-[6px] bg-[#F5F7FA] px-4 py-4 dark:bg-[#3a3b3f]">
              <span className="shrink-0 whitespace-nowrap text-[14px] text-[#121314] dark:text-[#F9FAFC]">使用人员</span>

              <div className="flex w-full min-w-0 items-stretch gap-3">
                {/* 左栏：组织树 + 候选人员 */}
                <div className="flex min-w-0 flex-[1_1_60%] flex-col rounded-[4px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)]">
                  {/* 人员查询输入框：单独一行 */}
                  <div className="mx-3 mt-3 mb-1.5 flex h-8 shrink-0 items-center gap-2 rounded-[3px] border border-[#E7EBF0] bg-[#FFFFFF] px-3 dark:border-[#4B4C50] dark:bg-[#3a3b3f]">
                    <Search className="size-4 shrink-0 text-[var(--mw-gray-3)]" />
                    <input
                      value={userSearch}
                      onChange={(event) => setUserSearch(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter") return;
                        setPersonKeyword(userSearch.trim());
                        setPersonSearchTick((tick) => tick + 1);
                      }}
                      placeholder="请输入用户姓名"
                      className="min-w-0 flex-1 bg-transparent text-[14px] leading-[22px] text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-3)]"
                    />
                    {userSearch && (
                      <button
                        type="button"
                        aria-label="清空搜索"
                        onClick={() => {
                          // 清空输入并取消选中的组织节点，回到全局人员查询，并收起左侧组织树
                          setUserSearch("");
                          setPersonKeyword("");
                          setFocusedOrgId("");
                          setPersonSearchTick((tick) => tick + 1);
                          setOrgTreeCollapseNonce((nonce) => nonce + 1);
                        }}
                        className="flex size-4 shrink-0 items-center justify-center rounded-full text-[var(--mw-gray-4)] transition-colors hover:bg-[var(--mw-gray-7)] hover:text-[var(--mw-gray-2)]"
                      >
                        <X className="size-3" />
                      </button>
                    )}
                  </div>
                  <div className="flex h-10 shrink-0 items-center justify-end border-b border-[var(--mw-gray-8)] px-3">
                    <span className="flex items-center gap-2 text-[14px] font-normal text-[#AAAEB2] dark:text-[#7C8085]">
                      {checkedUserIds.size}/{selectableCandidates.length}
                      <Checkbox
                        checked={checkedUserIds.size > 0 && checkedUserIds.size === selectableCandidates.length}
                        onCheckedChange={(checked: boolean) => {
                          setCheckedUserIds(checked ? new Set(selectableCandidates.map((user) => user.userId)) : new Set());
                        }}
                        className="border-[var(--mw-gray-6)] bg-[var(--mw-surface)]"
                      />
                    </span>
                  </div>
                  <div className="flex min-h-[212px]">
                    <div className="max-h-[212px] w-1/2 shrink-0 overflow-y-auto border-r border-[var(--mw-gray-8)] p-2 [scrollbar-width:thin]">
                      <OrgFocusTree root={orgRoot} focusedId={focusedOrgId} onFocus={setFocusedOrgId} collapseNonce={orgTreeCollapseNonce} />
                    </div>
                    <div className="max-h-[212px] min-w-0 flex-1 overflow-y-auto py-1 [scrollbar-width:thin]">
                      {personLoading && candidateUsers.length === 0 ? (
                        <div className="flex h-12 items-center justify-center gap-1.5 text-[13px] text-[var(--mw-gray-3)]">
                          <Loader2 className="size-3.5 animate-spin" />
                          加载中...
                        </div>
                      ) : personError && candidateUsers.length === 0 ? (
                        <div className="flex h-12 flex-col items-center justify-center gap-1 text-[13px] text-[var(--mw-gray-3)]">
                          <span>人员加载失败</span>
                          <button
                            type="button"
                            className="text-[var(--mw-brand)]"
                            onClick={() => loadPeople(personKeyword, focusedOrgId, 1, false)}
                          >
                            点击重试
                          </button>
                        </div>
                      ) : candidateUsers.length === 0 ? (
                        <p className="px-3 py-4 text-[13px] leading-[20px] text-[var(--mw-gray-3)]">
                          暂无匹配人员
                        </p>
                      ) : (
                        <>
                          {candidateUsers.map((user) => {
                            // 已移到右侧的人员：仍在左侧展示，但置灰不可勾选（只显示选中态）。
                            if (grantedUserIds.has(user.userId)) {
                              return (
                                <div
                                  key={user.userId}
                                  aria-disabled
                                  className="flex h-8 select-none items-center justify-between gap-2 rounded-[4px] px-3 text-[14px] leading-[22px] text-[var(--mw-gray-3)]"
                                >
                                  <UserOrgTip user={user} />
                                  <span className="flex size-4 shrink-0 items-center justify-center rounded-[2px] bg-[var(--mw-gray-6)] text-[var(--mw-surface)]">
                                    <CheckIcon className="size-3" />
                                  </span>
                                </div>
                              );
                            }
                            return (
                              <label
                                key={user.userId}
                                className="flex h-8 cursor-pointer items-center justify-between gap-2 rounded-[4px] px-3 text-[14px] leading-[22px] text-[var(--mw-gray-1)] hover:bg-[var(--mw-row-active-bg)]"
                              >
                                <UserOrgTip user={user} />
                                <Checkbox
                                  checked={checkedUserIds.has(user.userId)}
                                  onCheckedChange={() =>
                                    setCheckedUserIds((prev) => toggleInSet(prev, user.userId))
                                  }
                                  className="border-[var(--mw-gray-6)] bg-[var(--mw-surface)]"
                                />
                              </label>
                            );
                          })}
                          {personLoading && candidateUsers.length > 0 ? (
                            <div className="flex h-8 items-center justify-center gap-1.5 text-[13px] text-[var(--mw-gray-3)]">
                              <Loader2 className="size-3.5 animate-spin" />
                              加载中...
                            </div>
                          ) : personError && candidateUsers.length > 0 ? (
                            <div className="flex h-8 items-center justify-center gap-1 text-[13px] text-[var(--mw-gray-3)]">
                              <span>加载失败</span>
                              <button type="button" className="text-[var(--mw-brand)]" onClick={loadMorePeople}>
                                重试
                              </button>
                            </div>
                          ) : !peopleExhausted ? (
                            <div className="flex justify-center">
                              <button
                                type="button"
                                onClick={loadMorePeople}
                                className="h-8 px-2 text-[13px] text-[var(--mw-brand)]"
                              >
                                加载更多
                              </button>
                            </div>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* 中间：穿梭按钮 */}
                <div className="flex shrink-0 flex-col items-center justify-center gap-2">
                  <button
                    type="button"
                    aria-label="移入已选人员"
                    onClick={moveToGranted}
                    disabled={checkedUserIds.size === 0}
                    className="flex size-7 items-center justify-center rounded-[4px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] text-[var(--mw-gray-2)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ChevronRight className="size-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="移出已选人员"
                    onClick={moveBackFromGranted}
                    disabled={checkedGrantedIds.size === 0}
                    className="flex size-7 items-center justify-center rounded-[4px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] text-[var(--mw-gray-2)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ChevronLeft className="size-4" />
                  </button>
                </div>

                {/* 右栏：已选人员（扁平列表） */}
                <div className="flex min-w-0 flex-[1_1_40%] flex-col rounded-[4px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)]">
                  <div className="mx-3 mt-3 mb-1.5 flex h-8 shrink-0 items-center gap-2 rounded-[3px] border border-[#E7EBF0] bg-[#FFFFFF] px-3 dark:border-[#4B4C50] dark:bg-[#3a3b3f]">
                    <Search className="size-4 shrink-0 text-[var(--mw-gray-3)]" />
                    <input
                      value={grantedSearch}
                      onChange={(event) => setGrantedSearch(event.target.value)}
                      placeholder="请输入用户姓名"
                      className="min-w-0 flex-1 bg-transparent text-[14px] leading-[22px] text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-3)]"
                    />
                  </div>
                  <div className="flex h-10 shrink-0 items-center justify-end border-b border-[var(--mw-gray-8)] px-3">
                    <span className="text-[14px] font-normal text-[#AAAEB2] dark:text-[#7C8085]">{grantedViewCount}</span>
                  </div>
                  <div className="max-h-[212px] min-h-[212px] overflow-y-auto [scrollbar-width:thin]">
                    {grantedUserIds.size === 0 ? (
                      <div className="flex h-full flex-col items-center justify-center gap-2">
                        <EmptySelectionIllustration className="size-16" />
                        <span className="text-[13px] leading-[20px] text-[var(--mw-gray-3)]">暂无人员</span>
                      </div>
                    ) : grantedViewUsers.length === 0 ? (
                      <div className="flex h-full items-center justify-center text-[13px] leading-[20px] text-[var(--mw-gray-3)]">
                        暂无匹配人员
                      </div>
                    ) : (
                      grantedViewUsers.map((user) => (
                        <label
                          key={user.userId}
                          className="flex h-8 cursor-pointer items-center justify-between gap-2 rounded-[4px] px-3 text-[14px] leading-[22px] text-[var(--mw-gray-1)] hover:bg-[var(--mw-row-active-bg)]"
                        >
                          <span className="truncate">{userDisplayName(user)}</span>
                          <Checkbox
                            checked={checkedGrantedIds.has(user.userId)}
                            onCheckedChange={() =>
                              setCheckedGrantedIds((prev) => toggleInSet(prev, user.userId))
                            }
                            className="border-[var(--mw-gray-6)] bg-[var(--mw-surface)]"
                          />
                        </label>
                      ))
                    )}
                  </div>
                </div>
              </div>

              <div className="flex w-full min-w-0 items-center gap-3">
                <span className="shrink-0 whitespace-nowrap text-[14px] text-[#121314] dark:text-[#F9FAFC]">
                  使用组织
                </span>
                <div className="min-w-0 flex-1">
                  <UseOrgTreeSelect root={orgRoot} value={useOrg} onChange={setUseOrg} />
                </div>
              </div>
            </div>
            )}

            {/* 底部：取消 / 提交 */}
            <div className="flex items-center justify-center gap-6 px-6 py-6">
              <button
                type="button"
                onClick={() => handleOpenChange(false)}
                disabled={submitting}
                className="h-10 w-[194px] rounded-[4px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] text-[14px] leading-[22px] text-[var(--mw-gray-1)] transition-colors hover:bg-[var(--mw-gray-9)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!canSubmit}
                onClick={submit}
                className="h-10 w-[194px] rounded-[4px] bg-[var(--mw-brand)] text-[14px] leading-[22px] text-white transition-colors hover:bg-[var(--mw-brand)]/85 disabled:cursor-not-allowed disabled:bg-[#A8CBF2] disabled:hover:bg-[#A8CBF2] dark:disabled:bg-[#3a3b3f] dark:disabled:hover:bg-[#3a3b3f]"
              >
                {submitting ? "提交中…" : "提交"}
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

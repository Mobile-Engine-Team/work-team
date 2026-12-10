/**
 * 指定范围选择（hi-fi 982:75458）：触发器 + 浮层（搜索框 + 组织/人员树 + 右侧「已选择」）。
 * 浮层不占用弹窗内容空间，触发器回显已选数量摘要。
 * 组织懒加载（/web/org/vo：parentId=0 一级组织，parentId={orgId} 子级；vagueCondition 搜索），
 * 组织下人员分页（/web/user/nonsensitive，pageSize=50，pageNum 递增「加载更多」）。
 * 搜索：先按关键字查组织（接口A vagueCondition，接口无分页），命中组织平铺展示但默认
 * 收起、本地截断分批渲染（SEARCH_MATCH_RENDER_LIMIT）；点开时经 toggleExpand 懒加载
 * 子组织并按 B(orgId, vagueCondition) 展示匹配人员；未命中则仅 B(vagueCondition) 翻页搜人。
 * 互斥：组织↔人员、组织↔组织均按同链（祖先-后代）口径——勾选组织取消其链上已勾组织、
 * 清掉其子树覆盖的已选人员；勾选人员取消其组织链（一级组织 → 直属组织）上已勾组织。
 * 兄弟组织与跨链可共存；人员组织链由宿主节点渲染上下文推导，纯人员搜索置空走 orgId
 * 精确兜底（见 scope-select-model 的 ancestorIds/orgChain）。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Building2, ChevronDown, ChevronRight, Loader2, Search, User, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  queryNonsensitiveUsers,
  queryPublishScopeOrgs,
  type PublishScopeOrgNode,
  type PublishScopeUser,
  type ScopeUserPage,
} from "../../shared/asset-publish-api";
import {
  hasMoreScopeUsers,
  removeScopeOrg,
  removeScopeUser,
  toggleScopeOrg,
  toggleScopeUser,
  type ScopeSelection,
} from "./scope-select-model";

const SCOPE_USER_PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 500;
/** 搜索命中组织单批渲染上限：接口A 无分页，命中过多时本地截断 + 「加载更多组织」分批渲染。 */
const SEARCH_MATCH_RENDER_LIMIT = 50;

/** 人员缓存 key：关键字参与 key，搜索态与默认态列表互不污染。 */
function usersKey(keyword: string, orgId: string): string {
  return `${keyword}\u0000${orgId}`;
}

type OrgChildrenState = { orgs: PublishScopeOrgNode[]; loading: boolean; error: boolean };

type OrgUsersState = {
  users: PublishScopeUser[];
  pageNum: number;
  total: number | null;
  loading: boolean;
  error: boolean;
  /** true=已到末页，「加载更多」不再展示。 */
  exhausted: boolean;
};

type RootOrgsState = { orgs: PublishScopeOrgNode[]; loading: boolean; error: boolean };

/** 指定范围选择器（受控）：value/onChange 由发布弹窗持有，选中值直接映射 register 载荷。 */
export function ScopeSelect({
  value,
  onChange,
  invalid,
}: {
  value: ScopeSelection;
  onChange: (next: ScopeSelection) => void;
  invalid?: boolean;
}) {
  const [root, setRoot] = useState<RootOrgsState>({ orgs: [], loading: true, error: false });
  const [childrenMap, setChildrenMap] = useState<Record<string, OrgChildrenState>>({});
  const [usersMap, setUsersMap] = useState<Record<string, OrgUsersState>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [inputValue, setInputValue] = useState("");
  const [open, setOpen] = useState(false);
  /** 已提交搜索关键字（防抖后）；空串=默认树视图。 */
  const [keyword, setKeyword] = useState("");
  /** null=默认树；非 null=搜索态（空数组=无组织命中，走纯人员搜索）。 */
  const [matched, setMatched] = useState<PublishScopeOrgNode[] | null>(null);
  /** 搜索命中组织当前渲染条数（本地截断，每次新搜索重置）。 */
  const [matchedLimit, setMatchedLimit] = useState(SEARCH_MATCH_RENDER_LIMIT);

  // 渲染期镜像：事件回调与防抖搜索读取最新缓存，避免闭包过期（与 staff org-tree 同模式）。
  const rootPromiseRef = useRef<Promise<void> | null>(null);
  const childrenMapRef = useRef(childrenMap);
  childrenMapRef.current = childrenMap;
  const usersMapRef = useRef(usersMap);
  usersMapRef.current = usersMap;
  const activeKeywordRef = useRef(keyword);
  activeKeywordRef.current = keyword;
  const childrenLoadedRef = useRef(new Set<string>());
  const usersLoadedRef = useRef(new Set<string>());
  const searchSeqRef = useRef(0);

  const loadRoot = useCallback(() => {
    setRoot((prev) => ({ ...prev, loading: true, error: false }));
    const promise = queryPublishScopeOrgs({ parentId: "0" })
      .then((orgs) => setRoot({ orgs, loading: false, error: false }))
      .catch((error: unknown) => {
        // TODO(2026-09-16): 联调期保留错误日志，定位 /web/org/vo 失败原因后移除。
        console.warn("[publish-scope] org/vo(parentId=0) failed:", error);
        setRoot((prev) => ({ ...prev, loading: false, error: true }));
      });
    rootPromiseRef.current = promise;
    return promise;
  }, []);

  useEffect(() => {
    loadRoot();
  }, [loadRoot]);

  const ensureChildren = useCallback((orgId: string) => {
    if (childrenLoadedRef.current.has(orgId)) return;
    childrenLoadedRef.current.add(orgId);
    setChildrenMap((prev) => ({ ...prev, [orgId]: { orgs: [], loading: true, error: false } }));
    void queryPublishScopeOrgs({ parentId: orgId })
      .then((orgs) => setChildrenMap((prev) => ({ ...prev, [orgId]: { orgs, loading: false, error: false } })))
      .catch((error: unknown) => {
        // TODO(2026-09-16): 联调期保留错误日志，定位 /web/org/vo 失败原因后移除。
        console.warn(`[publish-scope] org/vo(parentId=${orgId}) failed:`, error);
        setChildrenMap((prev) => ({ ...prev, [orgId]: { orgs: [], loading: false, error: true } }));
      });
  }, []);

  const retryChildren = useCallback((orgId: string) => {
    childrenLoadedRef.current.delete(orgId);
    ensureChildren(orgId);
  }, [ensureChildren]);

  const fetchUsersPage = useCallback(
    (queryKeyword: string, orgId: string, pageNum: number, append: boolean) => {
      const key = usersKey(queryKeyword, orgId);
      setUsersMap((prev) => {
        const base = prev[key];
        return {
          ...prev,
          [key]: append && base
            ? { ...base, loading: true, error: false }
            : { users: [], pageNum: 1, total: null, loading: true, error: false, exhausted: false },
        };
      });
      void queryNonsensitiveUsers({
        ...(orgId ? { orgId } : {}),
        ...(queryKeyword ? { vagueCondition: queryKeyword } : {}),
        pageNum,
        pageSize: SCOPE_USER_PAGE_SIZE,
      })
        .then((page: ScopeUserPage) => {
          setUsersMap((prev) => {
            const base = prev[key];
            const users = [...(append && base ? base.users : []), ...page.users];
            const effectivePage = append ? pageNum : 1;
            const exhausted = !hasMoreScopeUsers({
              pageNum: effectivePage,
              pageSize: SCOPE_USER_PAGE_SIZE,
              total: page.total,
              fetchedUsers: users,
            });
            return {
              ...prev,
              [key]: { users, pageNum: effectivePage, total: page.total, loading: false, error: false, exhausted },
            };
          });
        })
        .catch((error: unknown) => {
          // 失败保留已加载列表；重试语义见 retryUsers（首屏重拉 / 追加重发同页）。
          // TODO(2026-09-16): 联调期保留错误日志，定位 nonsensitive 失败原因后移除。
          console.warn(
            `[publish-scope] nonsensitive failed (keyword=${queryKeyword}, orgId=${orgId}, pageNum=${pageNum}):`,
            error,
          );
          setUsersMap((prev) => {
            const base = prev[key];
            if (!base) return prev;
            return { ...prev, [key]: { ...base, loading: false, error: true } };
          });
        });
    },
    [],
  );

  const ensureUsers = useCallback(
    (queryKeyword: string, orgId: string) => {
      const key = usersKey(queryKeyword, orgId);
      if (usersLoadedRef.current.has(key)) return;
      usersLoadedRef.current.add(key);
      fetchUsersPage(queryKeyword, orgId, 1, false);
    },
    [fetchUsersPage],
  );

  const retryUsers = useCallback(
    (queryKeyword: string, orgId: string) => {
      const key = usersKey(queryKeyword, orgId);
      const base = usersMapRef.current[key];
      usersLoadedRef.current.delete(key);
      if (base && base.users.length > 0) {
        // 追加页失败：重发下一页（pageNum 未推进，与失败前一致）。
        fetchUsersPage(queryKeyword, orgId, base.pageNum + 1, true);
      } else {
        // 首屏失败：重置重拉第一页。
        fetchUsersPage(queryKeyword, orgId, 1, false);
      }
    },
    [fetchUsersPage],
  );

  const loadMoreUsers = useCallback(
    (queryKeyword: string, orgId: string) => {
      const base = usersMapRef.current[usersKey(queryKeyword, orgId)];
      if (!base || base.loading || base.exhausted) return;
      fetchUsersPage(queryKeyword, orgId, base.pageNum + 1, true);
    },
    [fetchUsersPage],
  );

  const toggleExpand = useCallback(
    (orgId: string) => {
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(orgId)) next.delete(orgId);
        else next.add(orgId);
        return next;
      });
      ensureChildren(orgId);
      ensureUsers(activeKeywordRef.current, orgId);
    },
    [ensureChildren, ensureUsers],
  );

  const commitSearch = useCallback(
    async (raw: string) => {
      const nextKeyword = raw.trim();
      if (!nextKeyword) return;
      const seq = ++searchSeqRef.current;
      try {
        // 先确保组织根数据就绪（缓存命中不发请求），组织查询失败不阻断后续人员搜索。
        await (rootPromiseRef.current ?? loadRoot());
      } catch {
        // loadRoot 内部已吞错置 error 态。
      }
      if (seq !== searchSeqRef.current) return;
      try {
        const hits = await queryPublishScopeOrgs({ vagueCondition: nextKeyword });
        if (seq !== searchSeqRef.current) return;
        setKeyword(nextKeyword);
        setMatched(hits);
        setMatchedLimit(SEARCH_MATCH_RENDER_LIMIT);
        // 搜索态为新视图：清空默认树展开态；命中组织默认收起，点开时经
        // toggleExpand 懒加载子组织与 B(orgId, vagueCondition) 人员，
        // 避免对每个命中组织并发 2 个请求造成请求风暴。
        setExpanded(new Set());
        if (hits.length === 0) {
          // 无组织命中：仅按关键字搜人（不带 orgId），支持翻页。
          ensureUsers(nextKeyword, "");
        }
      } catch {
        // 组织搜索接口失败：降级为纯人员搜索，保证搜索入口始终可用。
        if (seq !== searchSeqRef.current) return;
        setKeyword(nextKeyword);
        setMatched([]);
        ensureUsers(nextKeyword, "");
      }
    },
    [ensureUsers, loadRoot],
  );

  // 输入清空立即恢复默认树（幂等，重复 set 同值 React 自动跳过）。
  useEffect(() => {
    if (!inputValue.trim()) {
      setKeyword("");
      setMatched(null);
    }
  }, [inputValue]);

  // 非空输入防抖提交搜索，减少请求频次。
  useEffect(() => {
    const trimmed = inputValue.trim();
    if (!trimmed) return;
    const timer = window.setTimeout(() => {
      void commitSearch(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [inputValue, commitSearch]);

  const isOrgSelected = (orgId: string) => value.orgs.some((item) => item.orgId === orgId);
  const isUserSelected = (userId: string) => value.users.some((item) => item.userId === userId);

  const handleToggleOrg = (node: PublishScopeOrgNode, ancestorIds: string[]) => {
    // orgPath 为接口A返回的组织路径，register 载荷 orgPath 取此值（缺失则不带）。
    // ancestorIds：祖先链（渲染上下文推导），组织同链互斥判定依据。
    onChange(toggleScopeOrg(value, {
      orgId: node.id,
      orgName: node.orgName,
      ...(node.orgPath ? { orgPath: node.orgPath } : {}),
      ancestorIds,
    }));
  };

  const handleToggleUser = (user: PublishScopeUser, ownerOrgId: string, orgChain: string[]) => {
    onChange(toggleScopeUser(value, {
      userId: user.userId,
      userName: user.userName,
      // realName 仅供 UI 展示（chip 回显），提交载荷只用 userId/userName。
      ...(user.realName ? { realName: user.realName } : {}),
      // 响应缺失 orgId 时按所属组织节点补齐；纯人员搜索无宿主则记空串。
      orgId: user.orgId?.trim() || ownerOrgId,
      // orgChain：一级组织 → 直属组织 id 链（宿主节点渲染上下文推导）；纯人员搜索置空，由 orgId 精确项兜底。
      orgChain,
    }));
  };

  const renderUserRows = (ownerOrgId: string, state: OrgUsersState | undefined, depth: number, orgChain: string[]) => {
    if (!state) return null;
    // 纯人员搜索列表（ownerOrgId 空串）不缩进；树内人员按层级缩进对齐复选框。
    const indent = { paddingLeft: ownerOrgId === "" ? 0 : depth * 14 + 24 };
    if (state.loading && state.users.length === 0) {
      return (
        <div className="flex h-7 items-center gap-1.5 text-xs text-[var(--mw-gray-4)]" style={indent}>
          <Loader2 className="size-3.5 animate-spin" />
          {t("skills.loading")}
        </div>
      );
    }
    if (state.error && state.users.length === 0) {
      return (
        <div className="flex h-7 items-center gap-2 text-xs text-[var(--mw-gray-4)]" style={indent}>
          {t("skills.publish_load_failed")}
          <button
            type="button"
            className="shrink-0 text-[var(--mw-brand)]"
            onClick={() => retryUsers(activeKeywordRef.current, ownerOrgId)}
          >
            {t("assets.retry_label")}
          </button>
        </div>
      );
    }
    // 空结果：仅纯人员搜索展示「暂无人员」；树内/命中组织下的空态由 renderOrgNode 的 showEmpty 统一处理。
    if (state.users.length === 0 && ownerOrgId === "") {
      return (
        <div className="flex h-7 items-center text-xs text-[var(--mw-gray-4)]" style={indent}>
          {t("skills.publish_scope_user_empty")}
        </div>
      );
    }
    return (
      <>
        {state.users.map((user) => (
          <div
            key={user.userId}
            className="flex h-7 items-center gap-1.5 rounded pr-1 hover:bg-[var(--mw-gray-9)] dark:hover:bg-dls-canvas"
            style={indent}
          >
            <Checkbox
              checked={isUserSelected(user.userId)}
              onClick={() => handleToggleUser(user, ownerOrgId, orgChain)}
              className="shrink-0 bg-transparent border border-[var(--mw-gray-7)]"
            />
            <button
              type="button"
              onClick={() => handleToggleUser(user, ownerOrgId, orgChain)}
              className="min-w-0 flex-1 truncate text-left text-sm text-[var(--mw-gray-1)]"
            >
              {user.realName ?? user.userName}
              {/* 纯人员搜索（ownerOrgId 空串）时姓名后附组织名，便于区分人员归属；气泡展示完整组织名称。 */}
              {ownerOrgId === "" && user.orgName ? (
                <Tooltip>
                  <TooltipTrigger render={<span className="ml-1.5 text-xs text-[var(--mw-gray-4)]" />}>
                    {user.orgName}
                  </TooltipTrigger>
                  <TooltipContent side="top">{user.orgName}</TooltipContent>
                </Tooltip>
              ) : null}
            </button>
          </div>
        ))}
        {state.error && state.users.length > 0 ? (
          <div className="flex h-7 items-center gap-2 text-xs text-[var(--mw-gray-4)]" style={indent}>
            {t("skills.publish_load_failed")}
            <button
              type="button"
              className="shrink-0 text-[var(--mw-brand)]"
              onClick={() => retryUsers(activeKeywordRef.current, ownerOrgId)}
            >
              {t("assets.retry_label")}
            </button>
          </div>
        ) : state.loading && state.users.length > 0 ? (
          <div className="flex h-7 items-center gap-1.5 text-xs text-[var(--mw-gray-4)]" style={indent}>
            <Loader2 className="size-3.5 animate-spin" />
            {t("skills.loading")}
          </div>
        ) : !state.exhausted && state.users.length > 0 ? (
          <div className="flex justify-center" style={indent}>
            <button
              type="button"
              className="h-7 px-2 text-xs text-[var(--mw-brand)]"
              onClick={() => loadMoreUsers(activeKeywordRef.current, ownerOrgId)}
            >
              {t("skills.publish_scope_load_more")}
            </button>
          </div>
        ) : null}
      </>
    );
  };

  const renderOrgNode = (node: PublishScopeOrgNode, depth: number, label?: string, ancestorIds: string[] = []) => {
    // ancestorIds：祖先链由递归逐层拼接（根为空数组），供组织同链互斥与人员组织链（orgChain）。
    const isExpanded = expanded.has(node.id);
    const childrenState = childrenMap[node.id];
    const usersState = usersMap[usersKey(keyword, node.id)];
    const childIndent = { paddingLeft: (depth + 1) * 14 + 2 };
    const showEmpty = isExpanded
      && childrenState !== undefined
      && !childrenState.loading
      && !childrenState.error
      && childrenState.orgs.length === 0
      && usersState !== undefined
      && !usersState.loading
      && !usersState.error
      && usersState.users.length === 0;
    return (
      <div key={node.id}>
        <div
          className="flex h-8 items-center gap-1.5 rounded pr-1 hover:bg-[var(--mw-gray-9)] dark:hover:bg-dls-canvas"
          style={{ paddingLeft: depth * 14 + 2 }}
        >
          <button
            type="button"
            onClick={() => toggleExpand(node.id)}
            className="flex size-5 shrink-0 items-center justify-center"
            aria-label={node.orgName}
          >
            <ChevronRight
              className={cn("size-3.5 text-[var(--mw-gray-4)] transition-transform", isExpanded && "rotate-90")}
            />
          </button>
          <Checkbox checked={isOrgSelected(node.id)} onClick={() => handleToggleOrg(node, ancestorIds)} className="shrink-0 bg-transparent border border-[var(--mw-gray-7)]" />
          <button
            type="button"
            onClick={() => toggleExpand(node.id)}
            className="min-w-0 flex-1 truncate text-left text-sm text-[var(--mw-gray-1)]"
          >
            {label ?? node.orgName}
          </button>
        </div>
        {isExpanded ? (
          <div>
            {childrenState?.loading ? (
              <div className="flex h-7 items-center gap-1.5 text-xs text-[var(--mw-gray-4)]" style={childIndent}>
                <Loader2 className="size-3.5 animate-spin" />
                {t("skills.loading")}
              </div>
            ) : childrenState?.error ? (
              <div className="flex h-7 items-center gap-2 text-xs text-[var(--mw-gray-4)]" style={childIndent}>
                {t("skills.publish_load_failed")}
                <button
                  type="button"
                  className="shrink-0 text-[var(--mw-brand)]"
                  onClick={() => retryChildren(node.id)}
                >
                  {t("assets.retry_label")}
                </button>
              </div>
            ) : (
              childrenState?.orgs.map((child) => renderOrgNode(child, depth + 1, undefined, [...ancestorIds, node.id]))
            )}
            {renderUserRows(node.id, usersState, depth + 1, [...ancestorIds, node.id])}
            {showEmpty ? (
              <div className="h-7 text-xs leading-7 text-[var(--mw-gray-4)]" style={childIndent}>
                {t("skills.publish_empty")}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const renderLeft = () => {
    if (matched === null) {
      if (root.loading && root.orgs.length === 0) {
        return (
          <div className="flex h-20 items-center justify-center gap-1.5 text-xs text-[var(--mw-gray-4)]">
            <Loader2 className="size-3.5 animate-spin" />
            {t("skills.loading")}
          </div>
        );
      }
      if (root.error && root.orgs.length === 0) {
        return (
          <div className="flex h-20 flex-col items-center justify-center gap-1 text-xs text-[var(--mw-gray-4)]">
            <span>{t("skills.publish_load_failed")}</span>
            <button type="button" className="text-[var(--mw-brand)]" onClick={() => void loadRoot()}>
              {t("assets.retry_label")}
            </button>
          </div>
        );
      }
      // 默认树：根节点无祖先（ancestorIds 空链），链路由递归逐层拼接。
      return root.orgs.map((org) => renderOrgNode(org, 0));
    }
    if (matched.length > 0) {
      return (
        <>
          {matched.length > SEARCH_MATCH_RENDER_LIMIT ? (
            <div className="h-7 px-2 text-xs leading-7 text-[var(--mw-gray-4)]">
              {t("skills.publish_scope_org_hits", { count: matched.length })}
            </div>
          ) : null}
          {matched.slice(0, matchedLimit).map((hit) => renderOrgNode(hit, 0))}
          {matchedLimit < matched.length ? (
            <div className="flex justify-center">
              <button
                type="button"
                className="h-7 px-2 text-xs text-[var(--mw-brand)]"
                onClick={() => setMatchedLimit((limit) => limit + SEARCH_MATCH_RENDER_LIMIT)}
              >
                {t("skills.publish_scope_load_more_orgs")}
              </button>
            </div>
          ) : null}
        </>
      );
    }
    // 无组织命中：纯人员搜索结果（orgId 空串 = 不限组织）；orgChain 置空，由 orgId 精确项兜底互斥。
    return renderUserRows("", usersMap[usersKey(keyword, "")], 0, []);
  };

  const renderChips = () => {
    if (value.orgs.length === 0 && value.users.length === 0) {
      return <span className="text-xs leading-5 text-[var(--mw-gray-4)]">{t("skills.publish_scope_selected_empty")}</span>;
    }
    const chipClass =
      "flex max-w-full items-center gap-1 rounded bg-[var(--mw-gray-9)] py-0.5 pl-1.5 pr-0.5 text-xs text-[var(--mw-gray-1)]";
    const chipRemoveClass = "shrink-0 text-[var(--mw-gray-3)] hover:text-[var(--mw-gray-1)]";
    return (
      <div className="flex max-h-[240px] flex-wrap content-start gap-1.5 overflow-y-auto">
        {value.orgs.map((org) => (
          <span key={`org-${org.orgId}`} className={chipClass}>
            <Building2 className="size-3 shrink-0 text-[var(--mw-gray-3)]" />
            <span className="min-w-0 truncate">{org.orgName}</span>
            <button type="button" aria-label={org.orgName} onClick={() => onChange(removeScopeOrg(value, org.orgId))}>
              <X className={cn("size-3", chipRemoveClass)} />
            </button>
          </span>
        ))}
        {value.users.map((user) => (
          <span key={`user-${user.userId}`} className={chipClass}>
            <User className="size-3 shrink-0 text-[var(--mw-gray-3)]" />
            <span className="min-w-0 truncate">{user.realName ?? user.userName}</span>
            <button type="button" aria-label={user.realName ?? user.userName} onClick={() => onChange(removeScopeUser(value, user.userId))}>
              <X className={cn("size-3", chipRemoveClass)} />
            </button>
          </span>
        ))}
      </div>
    );
  };

  const selectionEmpty = value.orgs.length === 0 && value.users.length === 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            className={cn(
              "h-[34px] w-full justify-between rounded-[3px] border-[var(--mw-gray-6)] bg-white px-2 text-sm font-normal hover:bg-white dark:border-dls-border dark:bg-dls-surface dark:hover:bg-dls-surface dark:text-dls-text",
              invalid && "border-[var(--mw-error)]",
            )}
          >
            <span className={cn("truncate", selectionEmpty && "text-[var(--mw-gray-4)]")}>
              {selectionEmpty
                ? t("skills.publish_scope_trigger_placeholder")
                : t("skills.publish_scope_trigger_summary", {
                  orgs: value.orgs.length,
                  users: value.users.length,
                })}
            </span>
            <ChevronDown className="size-4 shrink-0 text-[var(--mw-gray-4)]" />
          </Button>
        }
      />
      <PopoverContent side="top" align="start" className="w-[520px] gap-0 p-3">
        <div className="flex gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex h-[30px] shrink-0 items-center gap-2 rounded border border-[var(--mw-gray-7)] px-2">
              <Search className="size-4 shrink-0 text-[var(--mw-gray-4)]" />
              <input
                value={inputValue}
                onChange={(event) => setInputValue(event.target.value)}
                placeholder={t("skills.publish_scope_search_placeholder")}
                className="w-full bg-transparent text-xs text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-4)]"
              />
              {inputValue ? (
                <button
                  type="button"
                  aria-label={t("skills.publish_scope_search_clear")}
                  onClick={() => setInputValue("")}
                  className="shrink-0"
                >
                  <X className="size-3.5 text-[var(--mw-gray-4)] hover:text-[var(--mw-gray-1)]" />
                </button>
              ) : null}
            </div>
            <div className="max-h-[240px] min-h-[120px] overflow-y-auto pr-1">{renderLeft()}</div>
          </div>
          <div className="w-px shrink-0 bg-[var(--mw-gray-7)]" />
          <div className="flex w-[180px] shrink-0 flex-col gap-2">
            <span className="text-sm font-medium text-[var(--mw-gray-1)]">
              {t("skills.publish_scope_selected_title")}
            </span>
            {renderChips()}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

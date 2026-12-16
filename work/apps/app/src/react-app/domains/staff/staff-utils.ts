/**
* 数智员工数据接入层：支持分页 + 搜索。
 */
import { useState, useEffect, useCallback } from "react";
import { toast } from "@/components/ui/sonner";

// import { MOCK_STAFF } from "./staff-data";
import { robotApi, deleteRobotApi } from "./staff-api";
import type { StaffMember } from "./staff-types";
import { getAvatarUrlForAgent } from "./utils";

export interface UseStaffMembersResult {
  members: StaffMember[];
  loading: boolean;
  loadingMore: boolean;
  error: Error | null;
  hasMore: boolean;
  /** 是否曾加载到过数据（用于区分"初始无数据"和"删除后无数据"） */
  hasEverHadData: boolean;
  loadMore: () => void;
  search: (name: string) => void;
  remove: (id: number) => Promise<{ msg?: string; message?: string } | undefined>;
}

const PAGE_SIZE = 15;

export function useStaffMembers(): UseStaffMembersResult {
  const [members, setMembers] = useState<StaffMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [searchName, setSearchName] = useState("");
  const [hasMore, setHasMore] = useState(false); // 初始 false，第一页加载完再判断
  const [hasEverHadData, setHasEverHadData] = useState(false);

  // 加载数据
  const loadPage = useCallback(async (pageNum: number, name: string, append = false) => {
    const isFirstPage = pageNum === 1;

    try {
      if (isFirstPage) {
        setLoading(true);
      } else {
        setLoadingMore(true);
      }

      const res = await robotApi({ pageNum, pageSize: PAGE_SIZE, name, status: 2, excludeDomain: true });
      const records = res.data.map((item: any) => ({
        avatarIcon: getAvatarUrlForAgent(item.agentId as number | string),
        ...item
      }));

      if (!append) {
        setMembers(records);
      } else {
        setMembers((prev) => [...prev, ...records]);
      }
      setHasMore(records.length > 0);
      if (records.length > 0) setHasEverHadData(true);
      setError(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "加载失败";
      setError(error instanceof Error ? error : new Error(message));
      toast.error(message);
      if (isFirstPage) {
        setMembers([]);
        setHasMore(false);
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  // 首次加载（仅挂载时执行一次）
  useEffect(() => {
    loadPage(1, searchName);
  }, []);

  // 加载下一页
  const loadMore = useCallback(() => {
    if (loading || loadingMore || !hasMore) return;
    const nextPage = currentPage + 1;
    setCurrentPage(nextPage);
    loadPage(nextPage, searchName, true);
  }, [currentPage, searchName, loading, loadingMore, hasMore, loadPage]);

  // 搜索重置到第一页
  const search = useCallback((name: string) => {
    setCurrentPage(1);
    setSearchName(name);
    // 立即触发查询（即使 searchName 相同也强制刷新）
    loadPage(1, name);
  }, [loadPage]);

  // 移除数智员工
  const remove = useCallback(async (id: number): Promise<{ msg?: string; message?: string } | undefined> => {
    const res = (await deleteRobotApi(id)) as { msg?: string; message?: string } | undefined;
    // 移除成功后，重新加载第一页
    setCurrentPage(1);
    setMembers([]);
    setHasMore(false);
    await loadPage(1, searchName);
    return res;
  }, [searchName, loadPage]);

  return { members, loading, loadingMore, error, hasMore, hasEverHadData, loadMore, search, remove };
}

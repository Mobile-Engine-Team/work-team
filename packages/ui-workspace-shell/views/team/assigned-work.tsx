import { useState } from "react";
import { Check, Clock3, ChevronRight, Plus, Search } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { teamApi, useTeam, useTeamQuery } from "./client";
import { Action, Empty, Failure, Input, Modal, Status } from "./ui";

export function AssignedWork({ id, recent, showCurrent, onAssign }: { id: string; recent?: boolean; showCurrent?: boolean; onAssign?: () => void }) {
  const { workspace } = useTeam(), navigate = useNavigate(), location = useLocation();
  const [all, setAll] = useState(false);
  const [search, setSearch] = useState(""), [page, setPage] = useState(0);
  const limit = recent ? 5 : 25;
  const fetchWork = (q: string, size: number, offset: number) => teamApi.listIssues({
    workspace_id: workspace.id, assignee_id: id, q, limit: size, offset,
  });
  const activeSearch = recent ? "" : search, activePage = recent ? 0 : page;
  const tasks = useTeamQuery(["assigned-work", id, activeSearch, activePage, limit], () => fetchWork(activeSearch, limit, limit * activePage));
  const more = useTeamQuery(["assigned-work", id, "all", search, page], () => fetchWork(search, 25, page * 25), Boolean(recent && all));
  const current = useTeamQuery(["assigned-work", id, "current"], () => teamApi.listIssues({workspace_id:workspace.id, assignee_id:id, status:"in_progress", limit:100}), !!showCurrent);
  const openTask = (issueID: string) => {
    const origin = new URLSearchParams(location.search);
    const search = new URLSearchParams();
    if (recent && showCurrent) {
      search.set("fromAgent", id);
      const scope = origin.get("scope");
      if (scope) search.set("directoryScope", scope);
    } else if (recent && origin.get("squad")) {
      search.set("fromSquad", origin.get("squad")!);
    }
    navigate({pathname: `/team/${workspace.slug}/issue/${issueID}`, search: search.toString()});
  };
  if (recent) return <>
    {showCurrent && <section className="team-squad-section">
      <div className="team-squad-section-title"><h2>当前 <small>{current.data?.total ?? "—"}</small></h2></div>
      <Failure error={current.error} retry={() => void current.refetch()}/>
      {current.isPending && <p role="status" className="team-squad-help">加载中…</p>}
      {current.data?.total === 0 && <p className="team-squad-help">没有正在进行的工作</p>}
      {current.data?.issues.map(issue => <button type="button" className="team-squad-work-row" key={issue.id} onClick={() => openTask(issue.id)}>
        <span><Clock3 size={15}/>{issue.title}</span><small><Status value={issue.status}/><ChevronRight size={14}/></small>
      </button>)}
    </section>}
    <section className="team-squad-section">
    <div className="team-squad-section-title">
      <h2>最近工作 <small>{tasks.data?.total ?? "—"}</small></h2>
      <div className="team-actions">
        <Action size="sm" onClick={() => {setSearch("");setPage(0);setAll(true);}}>查看全部</Action>
        {onAssign && <Action size="sm" onClick={onAssign}><Plus size={15}/>分配任务</Action>}
      </div>
    </div>
    <Failure error={tasks.error} retry={() => void tasks.refetch()}/>
    {tasks.isPending && <p role="status" className="team-squad-help">加载中…</p>}
    {tasks.data?.total === 0 && <p className="team-squad-work-empty">暂无任务，分配一个目标，开始协作。</p>}
    {!!tasks.data?.issues.length && <div className="team-squad-member-list">{tasks.data.issues.map((issue) =>
      <button type="button" className="team-squad-work-row" key={issue.id} onClick={() => openTask(issue.id)}>
        <span><Check size={15}/>{issue.title}</span><small><Status value={issue.status}/><ChevronRight size={14}/></small>
      </button>)}</div>}
    {all && <Modal title="全部工作" className="directory-all-work" onClose={() => setAll(false)}>
      <div className="directory-all-work-body">
        <label className="directory-search"><Search size={15}/><input aria-label="搜索工作" placeholder="搜索任务名称或编号" value={search} autoFocus onChange={e => {setSearch(e.target.value);setPage(0);}}/></label>
        <Failure error={more.error} retry={() => void more.refetch()}/>
        {more.isPending && <p role="status" className="team-squad-help">加载中…</p>}
        {more.data?.total === 0 && <p className="team-squad-help">暂无工作</p>}
        {more.data?.issues.map(issue => <button type="button" className="team-squad-work-row" key={issue.id} onClick={() => openTask(issue.id)}>
          <span><small>{issue.identifier}</small>{issue.title}</span><small><Status value={issue.status}/></small>
        </button>)}
        {!!more.data && more.data.total > 25 && <div className="team-actions">
          <Action disabled={!page} onClick={() => setPage(page - 1)}>上一页</Action>
          <span>{page + 1} / {Math.ceil(more.data.total / 25)}</span>
          <Action disabled={(page + 1) * 25 >= more.data.total} onClick={() => setPage(page + 1)}>下一页</Action>
        </div>}
      </div>
      <div className="directory-all-work-footer"><Action onClick={() => setAll(false)}>关闭</Action></div>
    </Modal>}
  </section></>;
  return (
    <section>
      <h2>全部工作</h2>
      <Input
        aria-label="搜索工作"
        placeholder="搜索任务名称"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setPage(0);
        }}
      />
      <Failure error={tasks.error} retry={() => void tasks.refetch()} />
      {tasks.isPending && <p role="status">加载中…</p>}
      {tasks.data?.issues.map((issue) => (
        <button
          className="directory-issue"
          key={issue.id}
          onClick={() =>
            navigate("/team/" + workspace.slug + "/issue/" + issue.id)
          }
        >
          {issue.title}
          <Status value={issue.status} />
        </button>
      ))}
      {tasks.data?.total === 0 && (
        <Empty>{search ? "没有匹配的工作" : "暂无任务"}</Empty>
      )}
      {!!tasks.data && tasks.data.total > 25 && (
        <div className="team-actions">
          <Action disabled={!page} onClick={() => setPage(page - 1)}>
            上一页
          </Action>
          <span>
            {page + 1} / {Math.ceil(tasks.data.total / 25)}
          </span>
          <Action
            disabled={(page + 1) * 25 >= tasks.data.total}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </Action>
        </div>
      )}
    </section>
  );
}

export function ObjectLinks({ id }: { id: string }) {
  const [message, setMessage] = useState("");
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("已复制");
    } catch {
      setMessage("复制失败");
    }
  }
  return (
    <span className="team-actions">
      <Action onClick={() => void copy(location.href)}>复制链接</Action>
      <Action onClick={() => void copy(id)}>复制 ID</Action>
      <small role="status">{message}</small>
    </span>
  );
}

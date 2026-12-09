import { useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { LIBRARY_TOOLS } from "../data/tools";

/** 工具 — 静态工具市场（对齐 MobileWork connectors 目录，不嵌原版页）。 */
export function LibraryToolsPage() {
  const [tab, setTab] = useState<"market" | "mine">("market");
  const [group, setGroup] = useState<"全部" | "internal" | "external">("全部");
  const [query, setQuery] = useState("");
  const [connected, setConnected] = useState<Set<string>>(() => new Set());

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return LIBRARY_TOOLS.filter((item) => {
      if (tab === "mine" && !connected.has(item.id)) return false;
      if (group !== "全部" && item.group !== group) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      );
    });
  }, [connected, group, query, tab]);

  return (
    <div className="lib-page">
      <header className="lib-page-header">
        <div className="lib-page-tabs">
          <button type="button" aria-current="page">
            工具
          </button>
        </div>
        <div className="lib-page-actions">
          <label className="lib-search">
            <Search size={14} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="请输入关键词查询"
            />
          </label>
          <button type="button" className="lib-primary">
            <Plus size={14} />
            添加工具
          </button>
        </div>
      </header>

      <div className="lib-page-body">
        <div className="lib-subtabs">
          <button
            type="button"
            aria-current={tab === "market" ? "page" : undefined}
            onClick={() => setTab("market")}
          >
            工具市场
          </button>
          <button
            type="button"
            aria-current={tab === "mine" ? "page" : undefined}
            onClick={() => setTab("mine")}
          >
            我的工具（{connected.size}）
          </button>
        </div>

        <div className="lib-filters">
          {(
            [
              ["全部", "全部"],
              ["internal", "内部工具"],
              ["external", "外部工具"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={group === key}
              onClick={() => setGroup(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {list.length === 0 ? (
          <div className="lib-empty">
            <strong>{tab === "mine" ? "暂无已连接工具" : "没有匹配的工具"}</strong>
            <span>{tab === "mine" ? "可在工具市场中连接。" : "试试其他关键词。"}</span>
          </div>
        ) : (
          <div className="lib-card-grid">
            {list.map((item) => {
              const on = connected.has(item.id);
              return (
                <article key={item.id} className="lib-card">
                  <div className="lib-card-top">
                    <div className="lib-card-icon" style={{ background: item.color }}>
                      {item.mark}
                    </div>
                    <div className="lib-card-copy">
                      <strong>{item.name}</strong>
                      <p>{item.description}</p>
                    </div>
                    <button
                      type="button"
                      className="lib-card-add"
                      aria-label={on ? "断开" : "连接"}
                      onClick={() => {
                        setConnected((prev) => {
                          const next = new Set(prev);
                          if (next.has(item.id)) next.delete(item.id);
                          else next.add(item.id);
                          return next;
                        });
                      }}
                    >
                      {on ? "✓" : <Plus size={14} />}
                    </button>
                  </div>
                  <div className="lib-card-meta">
                    <em>{item.group === "internal" ? "内部" : "外部"}</em>
                    <span>{on ? "已连接" : "未连接"}</span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

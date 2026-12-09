import { useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { LIBRARY_SKILLS, SKILL_CATEGORIES, type SkillCategory } from "../data/skills";

/** 技能 — 静态技能市场（对齐 MobileWork 技能市场布局，不嵌原版页）。 */
export function LibrarySkillsPage() {
  const [tab, setTab] = useState<"market" | "installed">("market");
  const [category, setCategory] = useState<SkillCategory>("全部");
  const [sort, setSort] = useState<"综合" | "最热">("综合");
  const [query, setQuery] = useState("");
  const [installed, setInstalled] = useState<Set<string>>(() => new Set());

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    let rows = LIBRARY_SKILLS.filter((item) => {
      if (category !== "全部" && item.category !== category) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.category.includes(q)
      );
    });
    if (tab === "installed") rows = rows.filter((item) => installed.has(item.id));
    rows = [...rows].sort((a, b) => {
      if (sort === "最热") return b.installs - a.installs;
      return (b.featured ? 1 : 0) - (a.featured ? 1 : 0) || b.installs - a.installs;
    });
    return rows;
  }, [category, installed, query, sort, tab]);

  return (
    <div className="lib-page">
      <header className="lib-page-header">
        <div className="lib-page-tabs">
          <button type="button" aria-current="page">
            技能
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
            添加技能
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
            技能市场
          </button>
          <button
            type="button"
            aria-current={tab === "installed" ? "page" : undefined}
            onClick={() => setTab("installed")}
          >
            已安装技能（{installed.size}）
          </button>
          <div className="lib-sort">
            <button
              type="button"
              aria-pressed={sort === "综合"}
              onClick={() => setSort("综合")}
            >
              综合
            </button>
            <button
              type="button"
              aria-pressed={sort === "最热"}
              onClick={() => setSort("最热")}
            >
              最热
            </button>
          </div>
        </div>

        <div className="lib-filters">
          {SKILL_CATEGORIES.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={category === item}
              onClick={() => setCategory(item)}
            >
              {item}
            </button>
          ))}
        </div>

        {list.length === 0 ? (
          <div className="lib-empty">
            <strong>{tab === "installed" ? "暂无已安装技能" : "没有匹配的技能"}</strong>
            <span>{tab === "installed" ? "可在技能市场中添加。" : "试试其他关键词或分类。"}</span>
          </div>
        ) : (
          <div className="lib-card-grid">
            {list.map((item) => {
              const on = installed.has(item.id);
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
                      aria-label={on ? "已安装" : "添加技能"}
                      onClick={() => {
                        setInstalled((prev) => {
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
                    <span>
                      {item.featured ? <em>精选</em> : null} {item.category}
                    </span>
                    <span>{item.installs}</span>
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

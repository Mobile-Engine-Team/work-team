import { useMemo, useState } from "react";
import { BookMarked, Plus, Search } from "lucide-react";
import { LIBRARY_KNOWLEDGE, type LibraryKnowledge } from "../data/knowledge";

const STATUS_LABEL: Record<LibraryKnowledge["status"], string> = {
  ready: "可用",
  update: "更新中",
  create: "创建中",
};

/** 知识库 — 静态列表（不嵌已下线的 MobileWork 知识中心）。 */
export function LibraryKnowledgePage() {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(LIBRARY_KNOWLEDGE[0]?.id || "");

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return LIBRARY_KNOWLEDGE;
    return LIBRARY_KNOWLEDGE.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.desc.toLowerCase().includes(q),
    );
  }, [query]);

  const selected = items.find((item) => item.id === selectedId) || items[0] || null;

  return (
    <div className="lib-page lib-knowledge">
      <header className="lib-page-header">
        <div className="lib-page-tabs">
          <button type="button" aria-current="page">
            知识库
          </button>
        </div>
        <div className="lib-page-actions">
          <label className="lib-search">
            <Search size={14} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索知识库"
            />
          </label>
          <button type="button" className="lib-primary">
            <Plus size={14} />
            新建知识库
          </button>
        </div>
      </header>

      <div className="lib-knowledge-body">
        <aside className="lib-knowledge-aside">
          {items.length === 0 ? (
            <div className="lib-knowledge-aside-empty">没有匹配的知识库</div>
          ) : (
            <ul className="lib-knowledge-list">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="lib-knowledge-row"
                    aria-current={item.id === selected?.id ? "true" : undefined}
                    onClick={() => setSelectedId(item.id)}
                  >
                    <strong>{item.name}</strong>
                    <span>
                      {STATUS_LABEL[item.status]} · {item.updatedAt}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
        <main className="lib-knowledge-main">
          {!selected ? (
            <section className="lib-knowledge-welcome">
              <div className="lib-knowledge-welcome-title">
                <BookMarked size={22} />
                <h2>欢迎来到知识中心</h2>
              </div>
              <div className="lib-knowledge-entries">
                <div className="lib-knowledge-entry">
                  <div>
                    <h3>新建知识库</h3>
                    <p>在指定文件夹内创建一个知识库</p>
                  </div>
                  <button type="button" className="lib-primary">
                    创建
                  </button>
                </div>
                <div className="lib-knowledge-entry">
                  <div>
                    <h3>基于本地文件夹创建</h3>
                    <p>将一个本地文件夹作为源数据打开</p>
                  </div>
                  <button type="button" className="lib-primary">
                    打开
                  </button>
                </div>
              </div>
            </section>
          ) : (
            <div className="lib-panel lib-knowledge-detail">
              <section>
                <header>
                  <h3>
                    {selected.name}
                    <small>{STATUS_LABEL[selected.status]}</small>
                  </h3>
                </header>
                <p style={{ margin: "0 0 16px", fontSize: 13, color: "var(--mw-gray-3)" }}>
                  {selected.desc}
                </p>
                <dl className="lib-knowledge-meta">
                  <div>
                    <dt>更新时间</dt>
                    <dd>{selected.updatedAt}</dd>
                  </div>
                  <div>
                    <dt>创建时间</dt>
                    <dd>{selected.createdAt}</dd>
                  </div>
                  <div>
                    <dt>存储位置</dt>
                    <dd title={selected.storageDir}>{selected.storageDir}</dd>
                  </div>
                </dl>
              </section>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

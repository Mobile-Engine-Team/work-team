import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BookOpen, FileText, Plus, Search, Upload, Pencil, Trash2, Download, FolderOpen } from "lucide-react";
import { useTeam, useTeamAction, useTeamQuery } from "../../team/client";
import { Action, Failure, Field, Input, Modal, Textarea } from "../../team/ui";
import {KnowledgeDocument,KnowledgeCollection,readKnowledge,saveKnowledge} from "../knowledge-api";
import type {z} from "zod";

type Collection = z.infer<typeof KnowledgeCollection>;
type Document = z.infer<typeof KnowledgeDocument>;
const date = (value: string) => new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });

export function LibraryKnowledgePage() {
  const { workspace, user } = useTeam();
  const cache = useQueryClient();
  const key = ["team", workspace.id, "resource-knowledge", user.id];
  const state = useTeamQuery(["resource-knowledge", user.id], () => readKnowledge(workspace.id));
  const [selectedId, setSelectedId] = useState("");
  const [query, setQuery] = useState("");
  const [docId, setDocId] = useState("");
  const [layer, setLayer] = useState<"create" | "edit" | "document" | "delete-collection" | "delete-document" | "">("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [content, setContent] = useState("");
  const [editingDoc, setEditingDoc] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const upload = useRef<HTMLInputElement>(null);
  const collections = state.data?.collections || [];
  const q = query.trim().toLowerCase();
  const matches = (d: Document) => !q || `${d.name}\n${d.content}`.toLowerCase().includes(q);
  const filtered = collections.filter(c => !q || `${c.name} ${c.description}`.toLowerCase().includes(q) || c.documents.some(matches));
  const selected = filtered.find(c => c.id === selectedId) || filtered[0];
  const collectionMatches = selected && q && `${selected.name} ${selected.description}`.toLowerCase().includes(q);
  const documents = selected?.documents.filter(d => collectionMatches || matches(d)) || [];
  const doc = documents.find(d => d.id === docId);
  const save = useTeamAction(async (next: Collection[]) => {
    if (!state.data) throw new Error("知识库尚未读取");
    const result = await saveKnowledge(workspace.id, { collections: next, version: state.data.version, storage: state.data.storage });
    cache.setQueryData(key, result);
    return result;
  });
  const busy = save.isPending || state.isPending;
  const close = () => { if (!save.isPending) { setLayer(""); setError(""); } };
  const openCollection = (edit = false) => {
    setName(edit ? selected?.name || "" : ""); setDescription(edit ? selected?.description || "" : "");
    setError(""); setLayer(edit ? "edit" : "create");
  };
  const openDocument = (d?: Document) => {
    setName(d?.name || ""); setContent(d?.content || ""); setEditingDoc(d?.id || ""); setError(""); setLayer("document");
  };
  const change = async (next: Collection[], message: string) => {
    await save.mutateAsync(next);
    setNotice(message); setLayer(""); setError("");
  };
  const updateDocuments = (docs: Document[]) => collections.map(c => c.id === selected?.id ? { ...c, documents: docs, updatedAt: new Date().toISOString() } : c);
  const submit = async () => {
    setError("");
    if ((layer === "create" || layer === "edit" || layer === "document") && !name.trim()) { setError("请输入名称"); return; }
    try {
      const now = new Date().toISOString();
      if (layer === "create") {
        const id = crypto.randomUUID();
        await change([...collections, { id, name: name.trim(), description: description.trim(), updatedAt: now, documents: [] }], "知识库已创建");
        setSelectedId(id); setQuery("");
      } else if (layer === "edit") {
        await change(collections.map(c => c.id === selected?.id ? { ...c, name: name.trim(), description: description.trim(), updatedAt: now } : c), "知识库已更新");
      } else if (layer === "document" && selected) {
        if (!content.trim()) { setError("请输入文档内容"); return; }
        if (new Blob([content]).size > 1024 * 1024) { setError("单篇文档不能超过 1 MB"); return; }
        const entry = { id: editingDoc || crypto.randomUUID(), name: name.trim(), content, updatedAt: now };
        await change(updateDocuments(editingDoc ? selected.documents.map(d => d.id === editingDoc ? entry : d) : [...selected.documents, entry]), "文档已保存");
        setDocId(entry.id);
      } else if (layer === "delete-collection") {
        await change(collections.filter(c => c.id !== selected?.id), "知识库已删除"); setSelectedId(""); setDocId("");
      } else if (layer === "delete-document" && selected) {
        await change(updateDocuments(selected.documents.filter(d => d.id !== doc?.id)), "文档已删除"); setDocId("");
      }
    } catch (err) { setError(err instanceof Error ? err.message : "保存失败，请重试"); }
  };
  const importFiles = async (files: FileList | null) => {
    if (!files || !selected) return;
    setNotice(""); setError("");
    try {
      const entries: Document[] = [];
      for (const file of Array.from(files)) {
        if (!/\.(txt|md|markdown|csv|json|log)$/i.test(file.name)) throw new Error("支持 TXT、Markdown、CSV、JSON 和 LOG 文本文件");
        if (file.size > 1024 * 1024) throw new Error(`${file.name} 超过 1 MB`);
        const text = await file.text();
        if (text.includes("\u0000") || text.includes("\uFFFD")) throw new Error(`${file.name} 不是有效的 UTF-8 文本`);
        entries.push({ id: crypto.randomUUID(), name: file.name, content: text, updatedAt: new Date().toISOString() });
      }
      await change(updateDocuments([...selected.documents, ...entries]), `已导入 ${entries.length} 篇文档`);
    } catch (err) { setError(err instanceof Error ? err.message : "导入失败"); }
    if (upload.current) upload.current.value = "";
  };
  const exportDocument = (d: Document) => {
    const url = URL.createObjectURL(new Blob([d.content], { type: "text/plain;charset=utf-8" }));
    const link = window.document.createElement("a"); link.href = url; link.download = d.name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <div className="lib-page lib-knowledge">
    <header className="lib-page-header">
      <div className="lib-page-tabs"><button type="button" aria-current="page">知识库</button></div>
      <div className="lib-page-actions">
        <label className="lib-search"><Search size={15}/><input aria-label="搜索知识库与文档" placeholder="搜索知识库与文档内容" value={query} onChange={e => setQuery(e.target.value)}/></label>
        <button className="lib-primary" disabled={busy || !state.data} onClick={() => openCollection()}><Plus size={15}/>新建知识库</button>
      </div>
    </header>
    <div className="res-feedback"><Failure error={state.error} retry={() => void state.refetch()}/>{error && !layer && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}</div>
    <div className="lib-knowledge-body">
      <aside className="lib-knowledge-aside">
        <div className="res-aside-title">我的知识库 <span>{collections.length}</span></div>
        <ul className="lib-knowledge-list" hidden={!filtered.length}>{filtered.map(c => <li key={c.id}><button className="lib-knowledge-row" aria-current={c.id === selected?.id ? "true" : undefined} onClick={() => { setSelectedId(c.id); setDocId(""); }}><strong><BookOpen size={16}/>{c.name}</strong><span>{c.documents.length} 篇文档 · {date(c.updatedAt).split(" ")[0]}</span></button></li>)}</ul>
        {!filtered.length && <p className="lib-knowledge-aside-empty">{state.isPending ? "正在读取…" : q ? "没有匹配的知识库" : "创建你的第一个知识库"}</p>}
        <p className="res-private-note">仅自己可见 · {state.data?.storage === "local" ? "本机保存" : "当前工作区"}<br/>支持文档全文检索</p>
      </aside>
      <main className="lib-knowledge-main">
        {!selected ? <div className="res-welcome"><div className="res-welcome-icon"><BookOpen size={32}/></div><h2>{q ? "没有匹配的知识库" : "让知识成为工作的积累"}</h2><p>{q ? "试试其他关键词，可以搜索知识库名称和文档内容。" : <>整理资料、记录经验，将分散的信息汇集到一处。<br/>创建知识库后，即可编写、导入和检索文档。</>}</p><button className="lib-primary" disabled={busy || !state.data} onClick={() => openCollection()}><Plus size={16}/>创建知识库</button><small>支持 TXT、Markdown、CSV、JSON、LOG</small></div>
        : <>
          <div className="res-detail-heading"><div><div className="res-eyebrow"><FolderOpen size={14}/>个人知识空间</div><h2>{selected.name}</h2><p>{selected.description || "为这个知识库添加描述，让资料更容易找到。"}</p></div><div className="res-icon-actions"><button aria-label="编辑知识库" disabled={busy} onClick={() => openCollection(true)}><Pencil size={16}/></button><button aria-label="删除知识库" disabled={busy} onClick={() => setLayer("delete-collection")}><Trash2 size={16}/></button></div></div>
          <div className="res-doc-toolbar"><span>{q ? `找到 ${documents.length} 篇文档` : `${documents.length} 篇文档`}<small>更新于 {date(selected.updatedAt)}</small></span><div><Action disabled={busy} onClick={() => upload.current?.click()}><Upload size={14}/>导入文档</Action><Action primary disabled={busy} onClick={() => openDocument()}><Plus size={14}/>新建文档</Action></div></div>
          <input hidden ref={upload} type="file" aria-label="导入知识文档" accept=".txt,.md,.markdown,.csv,.json,.log" multiple onChange={e => void importFiles(e.target.files)}/>
          {doc ? <article className="res-document"><header><Action onClick={() => setDocId("")}>返回文档列表</Action><div><Action onClick={() => exportDocument(doc)}><Download size={14}/>导出</Action><Action disabled={busy} onClick={() => openDocument(doc)}><Pencil size={14}/>编辑</Action><Action disabled={busy} onClick={() => setLayer("delete-document")}><Trash2 size={14}/>删除</Action></div></header><h2>{doc.name}</h2><small>更新于 {date(doc.updatedAt)}</small><pre>{doc.content}</pre></article>
            : documents.length ? <div className="res-doc-list">{documents.map(d => <button key={d.id} className="res-doc-row" onClick={() => setDocId(d.id)}><span className="res-doc-icon"><FileText size={22}/></span><span><strong>{d.name}</strong><p>{d.content.slice(0, 160) || "空文档"}</p><small>{date(d.updatedAt)} · {d.content.length.toLocaleString()} 字符</small></span><span className="res-doc-open">查看 →</span></button>)}</div>
            : <div className="res-doc-empty"><FileText size={32}/><h3>{q ? "没有匹配的文档" : "从第一篇文档开始"}</h3><p>{q ? "试试其他关键词，支持检索文档的完整内容。" : "新建一篇笔记，或导入已有的文本资料。"}</p></div>}
        </>}
      </main>
    </div>
    {layer && <Modal title={{ create: "新建知识库", edit: "编辑知识库", document: editingDoc ? "编辑文档" : "新建文档", "delete-collection": "删除知识库", "delete-document": "删除文档" }[layer]} onClose={close}>
      {layer.startsWith("delete") ? <p>确定删除「{layer === "delete-collection" ? selected?.name : doc?.name}」？{layer === "delete-collection" ? "其中的全部文档也会删除。" : ""}此操作无法撤销。</p>
        : <><Field label="名称"><Input aria-label="名称" autoFocus maxLength={layer === "document" ? 255 : 64} value={name} onChange={e => setName(e.target.value)}/></Field>{layer === "document" ? <Field label="文档内容"><Textarea aria-label="文档内容" rows={14} value={content} onChange={e => setContent(e.target.value)} placeholder="在这里整理资料与经验…"/></Field> : <Field label="描述（可选）"><Textarea aria-label="描述" maxLength={500} rows={3} value={description} onChange={e => setDescription(e.target.value)} placeholder="这个知识库用来积累什么？"/></Field>}</>}
      {error && <p role="alert">{error}</p>}
      <div className="team-actions"><Action disabled={busy} onClick={close}>取消</Action><Action primary disabled={busy} onClick={() => void submit()}>{save.isPending ? "保存中…" : layer.startsWith("delete") ? "确认删除" : "保存"}</Action></div>
    </Modal>}
  </div>;
}

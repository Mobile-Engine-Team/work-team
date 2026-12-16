/** @jsxImportSource react */
import { useEffect, useRef } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";

import { cn } from "@/lib/utils";

type JsonEditorProps = {
  className?: string;
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
};

/**
 * 轻量 JSON 代码编辑器（受控 value/onChange + 行号），基于既有 CodeMirror 栈，
 * 复用 artifact-text-editor 的骨架并换成 @codemirror/lang-json。供自定义工具的
 * mcpServers 配置编辑用。readOnly 时禁用编辑（多 server / 展示态）。
 */
export function JsonEditor({ className, value, onChange, readOnly = false }: JsonEditorProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const view = new EditorView({
      parent: root,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          json(),
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
          EditorView.theme({
            "&": { height: "100%", background: "transparent" },
            ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" },
            ".cm-content": { minHeight: "100%", padding: "8px 0", fontSize: "13px", lineHeight: "20px" },
            ".cm-gutters": { background: "transparent", borderRight: "1px solid var(--mw-gray-6)" },
            ".cm-lineNumbers .cm-gutterElement": { padding: "0 10px", color: "var(--mw-gray-4)" },
            ".cm-activeLine": { backgroundColor: "var(--mw-hover)" },
            ".cm-activeLineGutter": { backgroundColor: "var(--mw-hover)" },
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // readOnly 变化需重建 state（readOnly/editable 是启动期 facet）。
  }, [readOnly]);

  // 外部 value 变化时同步进编辑器（避免光标下的自身回环：仅当内容不同才 dispatch）。
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
  }, [value]);

  return <div ref={rootRef} className={cn("h-full min-h-0 overflow-auto", className)} />;
}

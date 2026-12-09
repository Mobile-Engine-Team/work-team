import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { LibraryKnowledgePage } from "./pages/knowledge";
import { LibraryMemoryPage } from "./pages/memory";
import { LibraryModelsPage } from "./pages/models";
import { LibrarySkillsPage } from "./pages/skills";
import { LibraryToolsPage } from "./pages/tools";
import { resolveLibrarySection } from "./sections";
import "./library.css";

async function hidePersonalBrowserView() {
  try {
    await fetch("/api/workbench/desktop", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "team:personalHide", payload: {} }),
    });
  } catch {
    /* Host 未就绪时忽略；能力库本身不依赖 BrowserView */
  }
}

/**
 * 能力库右侧内容：全部本地静态/团队页，不再嵌入 MobileWork BrowserView，
 * 避免污染个人办公会话页。
 */
export function LibraryPage() {
  const [params] = useSearchParams();
  const section = resolveLibrarySection(params.get("section"));

  // 个人办公共用同一 BrowserView：进能力库必须拆掉，否则会盖住中间导航和本地页。
  useEffect(() => {
    void hidePersonalBrowserView();
    const t1 = window.setTimeout(() => void hidePersonalBrowserView(), 80);
    const t2 = window.setTimeout(() => void hidePersonalBrowserView(), 320);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, []);

  if (section === "skills") return <LibrarySkillsPage />;
  if (section === "tools") return <LibraryToolsPage />;
  if (section === "knowledge") return <LibraryKnowledgePage />;
  if (section === "models") return <LibraryModelsPage />;
  if (section === "memory") return <LibraryMemoryPage />;
  return <LibrarySkillsPage />;
}

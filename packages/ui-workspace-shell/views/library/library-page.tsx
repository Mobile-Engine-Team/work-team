import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { LibraryKnowledgePage } from "./pages/knowledge";
import { LibraryMemoryPage } from "./pages/memory";
import { LibraryModelsPage } from "./pages/models";
import { LibrarySkillsPage } from "./pages/skills";
import { LibraryToolsPage } from "./pages/tools";
import { resolveLibrarySection } from "./sections";
import "./library.css";

export function LibraryPage() {
  const [params] = useSearchParams();
  const section = resolveLibrarySection(params.get("section"));

  useEffect(() => {
    void fetch("/api/workbench/desktop", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "team:personalHide", payload: {} }),
    }).catch(() => undefined);
  }, [section]);

  if (section === "skills") return <LibrarySkillsPage />;
  if (section === "tools") return <LibraryToolsPage />;
  if (section === "knowledge") return <LibraryKnowledgePage />;
  if (section === "models") return <LibraryModelsPage />;
  if (section === "memory") return <LibraryMemoryPage />;
  return <LibrarySkillsPage />;
}

import {
  BookOpen,
  Brain,
  Boxes,
  Sparkles,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTeam } from "../team/client";
import { rememberTeamRoute } from "../workbench/team-route";
import {
  LIBRARY_SECTIONS,
  resolveLibrarySection,
  type LibrarySectionId,
} from "./sections";

const ICONS: Record<LibrarySectionId, LucideIcon> = {
  skills: Sparkles,
  models: Boxes,
  memory: Brain,
  knowledge: BookOpen,
  tools: Wrench,
};

export function LibraryNav() {
  const { workspace } = useTeam();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const active = resolveLibrarySection(params.get("section"));

  const open = (section: LibrarySectionId) => {
    const path = `/team/${workspace.slug}?view=library&section=${section}`;
    rememberTeamRoute(path);
    navigate(path);
  };

  return (
    <nav className="lib-nav" aria-label="能力库导航">
      <div className="lib-nav-list" data-home-guide="capability">
        {LIBRARY_SECTIONS.map((entry) => {
          const Icon = ICONS[entry.id];
          const selected = entry.id === active;
          return (
            <button
              key={entry.id}
              type="button"
              className="lib-nav-item"
              data-library-section={entry.id}
              aria-current={selected ? "page" : undefined}
              aria-label={`${entry.label}：${entry.hint}`}
              title={`${entry.label} - ${entry.hint}`}
              onClick={() => open(entry.id)}
            >
              <span className="lib-nav-item-main">
                <Icon size={16} strokeWidth={1.75} />
                <span>{entry.label}</span>
              </span>
              <span className="lib-nav-item-hint">{entry.hint}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

import { useNavigate as useHostNavigate, type NavigateOptions, type To } from "@workbench/router";
export * from "@workbench/router";

export function useNavigate() {
  const navigate = useHostNavigate();
  return (to: To | number, options?: NavigateOptions) => {
    if (typeof to === "number") return navigate(to);
    if (typeof to === "string" && (to.startsWith("/session") || to.startsWith("/w/"))) {
      const keys = ["mobilework.pendingSkillTryoutDraft", "mobilework.pendingManagerComposerHandoff"];
      const drafts = Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)]).filter(([,value]) => value !== null));
      void window.__WORK_RESOURCES__?.handoff(drafts).then(() => navigate("/personal"));
      return;
    }
    return navigate(to, options);
  };
}

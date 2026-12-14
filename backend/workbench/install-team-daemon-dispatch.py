from pathlib import Path
import sys


handlers = Path(sys.argv[1]) / "internal/handler"


def replace_once(source, old, new):
    assert source.count(old) == 1, old
    return source.replace(old, new)


daemon = handlers / "daemon.go"
source = daemon.read_text()
source = replace_once(
    source,
    "authorized := make([]pgtype.UUID, 0, len(foundByID))",
    """authorized := make([]pgtype.UUID, 0, len(foundByID))
	dispatchByWorkspace := make(map[pgtype.UUID]bool)""",
)
source = replace_once(
    source,
    "		runtimeByID[uuidToString(rt.ID)] = rt",
    """		allowed, checked := dispatchByWorkspace[rt.WorkspaceID]
		if !checked {
			allowed = h.daemonDispatchAllowed(r.Context(), rt.WorkspaceID)
			dispatchByWorkspace[rt.WorkspaceID] = allowed
		}
		if !allowed {
			continue
		}
		runtimeByID[uuidToString(rt.ID)] = rt""",
)
source = replace_once(
    source,
    "	task, err := h.TaskService.ClaimTaskForRuntime(r.Context(), parseUUID(runtimeID))",
    """	if !h.daemonDispatchAllowed(r.Context(), runtime.WorkspaceID) {
		outcome = "team_sandbox_unavailable"
		writeError(w, http.StatusLocked, teamDaemonDispatchUnavailable)
		return
	}
	task, err := h.TaskService.ClaimTaskForRuntime(r.Context(), parseUUID(runtimeID))""",
)
start = source.index("func (h *Handler) ListPendingTasksByRuntime(")
marker = "\tworkspaceID := uuidToString(runtime.WorkspaceID)"
index = source.index(marker, start)
source = source[:index] + """	if !h.daemonDispatchAllowed(r.Context(), runtime.WorkspaceID) {
		writeJSON(w, http.StatusOK, []AgentTaskResponse{})
		return
	}
""" + source[index:]
daemon.write_text(source)

planning = handlers / "project_planning.go"
source = planning.read_text()
marker = '	if (rt.Provider != "mc"'
start = source.index("func (h *Handler) ClaimProjectPlanning(")
index = source.index(marker, start)
source = source[:index] + """	if !h.daemonDispatchAllowed(r.Context(), rt.WorkspaceID) {
		writeError(w, http.StatusLocked, teamDaemonDispatchUnavailable)
		return
	}
""" + source[index:]
planning.write_text(source)

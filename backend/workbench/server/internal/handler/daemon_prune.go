package handler

import (
	"log/slog"
	"net/http"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
)

var machineParen = regexp.MustCompile(`\(([^)]+)\)$`)

func runtimeMachineLabel(customName, deviceInfo, name string) string {
	if label := strings.TrimSpace(customName); label != "" {
		return label
	}
	if match := machineParen.FindStringSubmatch(strings.TrimSpace(name)); len(match) == 2 {
		if label := strings.TrimSpace(match[1]); label != "" {
			return label
		}
	}
	if label := strings.TrimSpace(deviceInfo); label != "" {
		return label
	}
	return strings.TrimSpace(name)
}

// pruneStaleMachineDuplicates folds offline same-machine runtimes into the
// freshly registered online row after DaemonRegister commits. This covers the
// case where a new UUID was minted (pull/checkout/reinstall) without legacy_daemon_ids.
func (h *Handler) pruneStaleMachineDuplicates(r *http.Request, registeredID, workspaceID, ownerID pgtype.UUID, provider, customName, deviceInfo, name string) {
	if !ownerID.Valid || !registeredID.Valid || !workspaceID.Valid {
		return
	}
	label := runtimeMachineLabel(customName, deviceInfo, name)
	if label == "" {
		return
	}
	rows, err := h.DB.Query(r.Context(), `
		SELECT id
		FROM agent_runtime
		WHERE workspace_id=$1
		  AND owner_id=$2
		  AND provider=$3
		  AND status='offline'
		  AND id<>$4
		  AND profile_id IS NULL
		  AND COALESCE(
		        NULLIF(BTRIM(custom_name), ''),
		        NULLIF(substring(name from '\(([^)]+)\)$'), ''),
		        NULLIF(BTRIM(device_info), ''),
		        BTRIM(name)
		      ) = $5`,
		workspaceID, ownerID, provider, registeredID, label)
	if err != nil {
		slog.Warn("stale machine prune: lookup failed", "error", err, "provider", provider)
		return
	}
	defer rows.Close()
	var stale []pgtype.UUID
	for rows.Next() {
		var id pgtype.UUID
		if err := rows.Scan(&id); err != nil {
			slog.Warn("stale machine prune: scan failed", "error", err)
			return
		}
		stale = append(stale, id)
	}
	if err := rows.Err(); err != nil {
		slog.Warn("stale machine prune: rows failed", "error", err)
		return
	}
	for _, oldID := range stale {
		if err := h.mergeLegacyRuntime(r.Context(), registeredID, oldID, uuidToString(oldID), provider, ownerID); err != nil {
			slog.Warn("stale machine prune failed",
				"old_runtime_id", uuidToString(oldID),
				"new_runtime_id", uuidToString(registeredID),
				"provider", provider,
				"error", err)
			continue
		}
		slog.Info("stale machine runtime pruned",
			"old_runtime_id", uuidToString(oldID),
			"new_runtime_id", uuidToString(registeredID),
			"provider", provider,
			"machine", label)
	}
}

// PruneStaleRuntimes deletes offline duplicate machine registrations for the
// current member by merging them into an online sibling of the same provider.
func (h *Handler) PruneStaleRuntimes(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	rows, err := h.DB.Query(r.Context(), `
		WITH labeled AS (
		  SELECT id, daemon_id, provider, status, owner_id,
		    COALESCE(
		      NULLIF(BTRIM(custom_name), ''),
		      NULLIF(substring(name from '\(([^)]+)\)$'), ''),
		      NULLIF(BTRIM(device_info), ''),
		      BTRIM(name)
		    ) AS machine_label
		  FROM agent_runtime
		  WHERE workspace_id=$1
		    AND owner_id=$2
		    AND provider <> 'qoder_cloud'
		    AND profile_id IS NULL
		),
		dupes AS (
		  SELECT machine_label, provider
		  FROM labeled
		  GROUP BY machine_label, provider
		  HAVING bool_or(status='online') AND bool_or(status='offline')
		)
		SELECT o.id, n.id, o.provider, o.daemon_id
		FROM labeled o
		JOIN dupes d ON d.machine_label=o.machine_label AND d.provider=o.provider
		JOIN labeled n ON n.machine_label=o.machine_label AND n.provider=o.provider AND n.status='online'
		WHERE o.status='offline'`, m.WorkspaceID, m.UserID)
	if err != nil {
		roomError(w, err)
		return
	}
	defer rows.Close()
	type pair struct {
		oldID, newID pgtype.UUID
		provider     string
		daemonID     string
	}
	var pairs []pair
	for rows.Next() {
		var item pair
		if err := rows.Scan(&item.oldID, &item.newID, &item.provider, &item.daemonID); err != nil {
			roomError(w, err)
			return
		}
		pairs = append(pairs, item)
	}
	if err := rows.Err(); err != nil {
		roomError(w, err)
		return
	}
	deleted := 0
	seen := map[string]struct{}{}
	for _, item := range pairs {
		key := uuidToString(item.oldID)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		legacy := strings.TrimSpace(item.daemonID)
		if legacy == "" {
			legacy = key
		}
		if err := h.mergeLegacyRuntime(r.Context(), item.newID, item.oldID, legacy, item.provider, m.UserID); err != nil {
			slog.Warn("manual stale prune failed", "old_runtime_id", key, "error", err)
			continue
		}
		deleted++
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
}

package handler

import (
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

type modelProviderView struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Kind       string `json:"kind"`
	BaseURL    string `json:"base_url"`
	APIKeyHint string `json:"api_key_hint"`
	HasAPIKey  bool   `json:"has_api_key"`
}

type modelView struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	ProviderID string `json:"provider_id"`
	ModelID    string `json:"model_id"`
	Enabled    bool   `json:"enabled"`
}

type modelCatalogView struct {
	Providers []modelProviderView `json:"providers"`
	Models    []modelView         `json:"models"`
}

func modelAPIKeyHint(key string) string {
	value := strings.TrimSpace(key)
	if value == "" {
		return ""
	}
	runes := []rune(value)
	if len(runes) <= 8 {
		return "••••••••"
	}
	return string(runes[:3]) + "······" + string(runes[len(runes)-4:])
}

func (h *Handler) sealModelAPIKey(key string) (encrypted, hint string, err error) {
	key = strings.TrimSpace(key)
	if key == "" {
		return "", "", nil
	}
	hint = modelAPIKeyHint(key)
	if h.VCSSecretBox == nil {
		// Local/dev deployments may omit MULTICA_VCS_SECRET_KEY; keep the key
		// readable only to the API process and never return it from list APIs.
		return "plain:" + key, hint, nil
	}
	encrypted, err = h.sealVCSSecret(key)
	if err != nil {
		return "", "", err
	}
	return encrypted, hint, nil
}

func validModelKind(kind string) bool {
	switch kind {
	case "openai", "anthropic", "dashscope", "custom":
		return true
	default:
		return false
	}
}

func (h *Handler) ModelCatalog(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	providers := []modelProviderView{}
	rows, err := h.DB.Query(r.Context(), `
		SELECT id::text, name, kind, base_url, api_key_hint, api_key_encrypted <> ''
		FROM workspace_model_provider
		WHERE workspace_id=$1
		ORDER BY lower(name), created_at`, m.WorkspaceID)
	if err != nil {
		roomError(w, err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var row modelProviderView
		if err := rows.Scan(&row.ID, &row.Name, &row.Kind, &row.BaseURL, &row.APIKeyHint, &row.HasAPIKey); err != nil {
			roomError(w, err)
			return
		}
		providers = append(providers, row)
	}
	if err := rows.Err(); err != nil {
		roomError(w, err)
		return
	}
	models := []modelView{}
	mrows, err := h.DB.Query(r.Context(), `
		SELECT id::text, name, provider_id::text, model_id, enabled
		FROM workspace_model
		WHERE workspace_id=$1
		ORDER BY lower(name), created_at`, m.WorkspaceID)
	if err != nil {
		roomError(w, err)
		return
	}
	defer mrows.Close()
	for mrows.Next() {
		var row modelView
		if err := mrows.Scan(&row.ID, &row.Name, &row.ProviderID, &row.ModelID, &row.Enabled); err != nil {
			roomError(w, err)
			return
		}
		models = append(models, row)
	}
	if err := mrows.Err(); err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, modelCatalogView{Providers: providers, Models: models})
}

func (h *Handler) ModelProviders(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	switch r.Method {
	case http.MethodPost:
		var body struct {
			Name    string `json:"name"`
			Kind    string `json:"kind"`
			BaseURL string `json:"base_url"`
			APIKey  string `json:"api_key"`
		}
		if !decodePlan(w, r, &body) {
			return
		}
		name := strings.TrimSpace(body.Name)
		kind := strings.TrimSpace(body.Kind)
		baseURL := strings.TrimSpace(body.BaseURL)
		if name == "" || utf8.RuneCountInString(name) > 64 || !validModelKind(kind) ||
			baseURL == "" || utf8.RuneCountInString(baseURL) > 300 {
			writeError(w, 422, "供应商字段无效")
			return
		}
		encrypted, hint, err := h.sealModelAPIKey(body.APIKey)
		if err != nil {
			writeError(w, 503, err.Error())
			return
		}
		var row modelProviderView
		err = h.DB.QueryRow(r.Context(), `
			INSERT INTO workspace_model_provider(workspace_id, owner_id, name, kind, base_url, api_key_encrypted, api_key_hint)
			VALUES($1,$2,$3,$4,$5,$6,$7)
			RETURNING id::text, name, kind, base_url, api_key_hint, api_key_encrypted <> ''`,
			m.WorkspaceID, m.UserID, name, kind, baseURL, encrypted, hint,
		).Scan(&row.ID, &row.Name, &row.Kind, &row.BaseURL, &row.APIKeyHint, &row.HasAPIKey)
		if err != nil {
			if isUniqueViolation(err) {
				writeError(w, 422, "供应商名称重复")
				return
			}
			roomError(w, err)
			return
		}
		writeJSON(w, http.StatusCreated, row)
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (h *Handler) ModelProviderItem(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "provider")
	if !ok {
		return
	}
	switch r.Method {
	case http.MethodPut:
		var body struct {
			Name        string `json:"name"`
			Kind        string `json:"kind"`
			BaseURL     string `json:"base_url"`
			APIKey      string `json:"api_key"`
			ClearAPIKey bool   `json:"clear_api_key"`
		}
		if !decodePlan(w, r, &body) {
			return
		}
		name := strings.TrimSpace(body.Name)
		kind := strings.TrimSpace(body.Kind)
		baseURL := strings.TrimSpace(body.BaseURL)
		if name == "" || utf8.RuneCountInString(name) > 64 || !validModelKind(kind) ||
			baseURL == "" || utf8.RuneCountInString(baseURL) > 300 {
			writeError(w, 422, "供应商字段无效")
			return
		}
		var encrypted, hint *string
		if body.ClearAPIKey {
			empty := ""
			encrypted, hint = &empty, &empty
		} else if strings.TrimSpace(body.APIKey) != "" {
			sealed, nextHint, err := h.sealModelAPIKey(body.APIKey)
			if err != nil {
				writeError(w, 503, err.Error())
				return
			}
			encrypted, hint = &sealed, &nextHint
		}
		var row modelProviderView
		err := h.DB.QueryRow(r.Context(), `
			UPDATE workspace_model_provider
			SET name=$3, kind=$4, base_url=$5,
			    api_key_encrypted=COALESCE($6, api_key_encrypted),
			    api_key_hint=COALESCE($7, api_key_hint),
			    updated_at=now()
			WHERE id=$1 AND workspace_id=$2
			RETURNING id::text, name, kind, base_url, api_key_hint, api_key_encrypted <> ''`,
			id, m.WorkspaceID, name, kind, baseURL, encrypted, hint,
		).Scan(&row.ID, &row.Name, &row.Kind, &row.BaseURL, &row.APIKeyHint, &row.HasAPIKey)
		if err != nil {
			if err == pgx.ErrNoRows {
				writeError(w, 404, "供应商不存在")
				return
			}
			if isUniqueViolation(err) {
				writeError(w, 422, "供应商名称重复")
				return
			}
			roomError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, row)
	case http.MethodDelete:
		tag, err := h.DB.Exec(r.Context(), `
			DELETE FROM workspace_model_provider WHERE id=$1 AND workspace_id=$2`, id, m.WorkspaceID)
		if err != nil {
			roomError(w, err)
			return
		}
		if tag.RowsAffected() == 0 {
			writeError(w, 404, "供应商不存在")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (h *Handler) ModelEntries(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	switch r.Method {
	case http.MethodPost:
		var body struct {
			Name       string `json:"name"`
			ProviderID string `json:"provider_id"`
			ModelID    string `json:"model_id"`
			Enabled    *bool  `json:"enabled"`
		}
		if !decodePlan(w, r, &body) {
			return
		}
		name := strings.TrimSpace(body.Name)
		modelID := strings.TrimSpace(body.ModelID)
		providerID, ok := parseUUIDOrBadRequest(w, body.ProviderID, "provider")
		if !ok {
			return
		}
		if name == "" || utf8.RuneCountInString(name) > 64 || modelID == "" || utf8.RuneCountInString(modelID) > 120 {
			writeError(w, 422, "模型字段无效")
			return
		}
		enabled := true
		if body.Enabled != nil {
			enabled = *body.Enabled
		}
		var owned bool
		if err := h.DB.QueryRow(r.Context(), `
			SELECT EXISTS(SELECT 1 FROM workspace_model_provider WHERE id=$1 AND workspace_id=$2)`,
			providerID, m.WorkspaceID).Scan(&owned); err != nil {
			roomError(w, err)
			return
		}
		if !owned {
			writeError(w, 422, "模型引用了不存在的供应商")
			return
		}
		var row modelView
		err := h.DB.QueryRow(r.Context(), `
			INSERT INTO workspace_model(workspace_id, provider_id, name, model_id, enabled)
			VALUES($1,$2,$3,$4,$5)
			RETURNING id::text, name, provider_id::text, model_id, enabled`,
			m.WorkspaceID, providerID, name, modelID, enabled,
		).Scan(&row.ID, &row.Name, &row.ProviderID, &row.ModelID, &row.Enabled)
		if err != nil {
			if isUniqueViolation(err) {
				writeError(w, 422, "同一供应商下模型 ID 重复")
				return
			}
			roomError(w, err)
			return
		}
		writeJSON(w, http.StatusCreated, row)
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (h *Handler) ModelEntryItem(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "model")
	if !ok {
		return
	}
	switch r.Method {
	case http.MethodPatch:
		var body struct {
			Name    string `json:"name"`
			ModelID string `json:"model_id"`
			Enabled *bool  `json:"enabled"`
		}
		if !decodePlan(w, r, &body) {
			return
		}
		name := strings.TrimSpace(body.Name)
		modelID := strings.TrimSpace(body.ModelID)
		if name != "" && utf8.RuneCountInString(name) > 64 {
			writeError(w, 422, "模型字段无效")
			return
		}
		if modelID != "" && utf8.RuneCountInString(modelID) > 120 {
			writeError(w, 422, "模型字段无效")
			return
		}
		var row modelView
		err := h.DB.QueryRow(r.Context(), `
			UPDATE workspace_model
			SET name=CASE WHEN $3='' THEN name ELSE $3 END,
			    model_id=CASE WHEN $4='' THEN model_id ELSE $4 END,
			    enabled=COALESCE($5, enabled),
			    updated_at=now()
			WHERE id=$1 AND workspace_id=$2
			RETURNING id::text, name, provider_id::text, model_id, enabled`,
			id, m.WorkspaceID, name, modelID, body.Enabled,
		).Scan(&row.ID, &row.Name, &row.ProviderID, &row.ModelID, &row.Enabled)
		if err != nil {
			if err == pgx.ErrNoRows {
				writeError(w, 404, "模型不存在")
				return
			}
			if isUniqueViolation(err) {
				writeError(w, 422, "同一供应商下模型 ID 重复")
				return
			}
			roomError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, row)
	case http.MethodDelete:
		tag, err := h.DB.Exec(r.Context(), `
			DELETE FROM workspace_model WHERE id=$1 AND workspace_id=$2`, id, m.WorkspaceID)
		if err != nil {
			roomError(w, err)
			return
		}
		if tag.RowsAffected() == 0 {
			writeError(w, 404, "模型不存在")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

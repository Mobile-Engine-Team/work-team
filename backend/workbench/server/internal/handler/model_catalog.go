package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/pkg/remotemcp"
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
	Bound      int    `json:"bound,omitempty"`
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
		return "", "", errors.New("请先启用服务端密钥托管")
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
	w.Header().Set("Cache-Control", "private, no-store")
	providers := []modelProviderView{}
	rows, err := h.DB.Query(r.Context(), `
		SELECT id::text, name, kind, base_url, api_key_hint, api_key_encrypted <> '' AND api_key_encrypted NOT LIKE 'plain:%' AND base_url LIKE 'https://%'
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
		row.HasAPIKey = row.HasAPIKey && h.VCSSecretBox != nil
		if !roleAllowed(m.Role, "owner", "admin") {
			row.APIKeyHint = ""
			row.BaseURL = ""
		}
		if !row.HasAPIKey {
			row.APIKeyHint = ""
		}
		providers = append(providers, row)
	}
	if err := rows.Err(); err != nil {
		roomError(w, err)
		return
	}
	models := []modelView{}
	mrows, err := h.DB.Query(r.Context(), `
		SELECT id::text, name, provider_id::text, model_id, enabled,
                CASE WHEN $2 THEN (SELECT count(*) FROM agent a WHERE a.workspace_id=$1 AND a.archived_at IS NULL AND a.model='team-model:'||m.id::text) ELSE 0 END
        FROM workspace_model m
        WHERE workspace_id=$1
        ORDER BY lower(name), created_at`, m.WorkspaceID, roleAllowed(m.Role, "owner", "admin"))
	if err != nil {
		roomError(w, err)
		return
	}
	defer mrows.Close()
	for mrows.Next() {
		var row modelView
		if err := mrows.Scan(&row.ID, &row.Name, &row.ProviderID, &row.ModelID, &row.Enabled, &row.Bound); err != nil {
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
	if ok && m.Role != "owner" && m.Role != "admin" {
		writeError(w, 403, "仅所有者或管理员可维护模型目录")
		return
	}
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
		endpoint, endpointErr := remotemcp.ValidatePublicHTTPSEndpoint(r.Context(), baseURL, nil, nil)
		if endpointErr != nil || endpoint.Scheme != "https" || endpoint.User != nil || endpoint.RawQuery != "" || endpoint.Fragment != "" {
			writeError(w, 422, "请填写可访问的公网 HTTPS 兼容接口地址")
			return
		}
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
	if ok && m.Role != "owner" && m.Role != "admin" {
		writeError(w, 403, "仅所有者或管理员可维护模型目录")
		return
	}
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
		endpoint, endpointErr := remotemcp.ValidatePublicHTTPSEndpoint(r.Context(), baseURL, nil, nil)
		if endpointErr != nil || endpoint.Scheme != "https" || endpoint.User != nil || endpoint.RawQuery != "" || endpoint.Fragment != "" {
			writeError(w, 422, "请填写可访问的公网 HTTPS 兼容接口地址")
			return
		}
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
			WHERE id=$1 AND workspace_id=$2 AND (base_url=$5 OR api_key_encrypted='' OR $6::text IS NOT NULL)
			RETURNING id::text, name, kind, base_url, api_key_hint, api_key_encrypted <> ''`,
			id, m.WorkspaceID, name, kind, baseURL, encrypted, hint,
		).Scan(&row.ID, &row.Name, &row.Kind, &row.BaseURL, &row.APIKeyHint, &row.HasAPIKey)
		if err != nil {
			if err == pgx.ErrNoRows {
				writeError(w, 422, "供应商不存在或更换地址时未重新填写密钥")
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
			DELETE FROM workspace_model_provider WHERE id=$1 AND workspace_id=$2 AND NOT EXISTS (SELECT 1 FROM workspace_model m JOIN agent a ON a.workspace_id=m.workspace_id AND a.model='team-model:'||m.id::text WHERE m.provider_id=$1 AND a.archived_at IS NULL)`, id, m.WorkspaceID)
		if err != nil {
			roomError(w, err)
			return
		}
		if tag.RowsAffected() == 0 {
			writeError(w, 409, "供应商不存在或仍有智能体使用，请先解除绑定")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

type modelImportEntry struct {
	Name    string `json:"name"`
	ModelID string `json:"model_id"`
}

func normalizeImportedModels(entries []modelImportEntry) (ids, names []string, err error) {
	if len(entries) == 0 || len(entries) > 500 {
		return nil, nil, errors.New("每次请导入 1–500 个模型")
	}
	for i, row := range entries {
		id := strings.TrimSpace(row.ModelID)
		name := strings.TrimSpace(row.Name)
		if id == "" || utf8.RuneCountInString(id) > 120 || utf8.RuneCountInString(name) > 64 ||
			strings.ContainsAny(id, "\x00\r\n\t") || strings.ContainsAny(name, "\x00\r\n\t") {
			return nil, nil, fmt.Errorf("第 %d 个模型的名称或 ID 无效", i+1)
		}
		if name == "" {
			runes := []rune(id)
			name = string(runes[:min(64, len(runes))])
		}
		ids = append(ids, id)
		names = append(names, name)
	}
	return ids, names, nil
}

func (h *Handler) ModelEntries(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if ok && m.Role != "owner" && m.Role != "admin" {
		writeError(w, 403, "仅所有者或管理员可维护模型目录")
		return
	}
	if !ok {
		return
	}
	switch r.Method {
	case http.MethodPost:
		var body struct {
			Name       string              `json:"name"`
			ProviderID string              `json:"provider_id"`
			ModelID    string              `json:"model_id"`
			Enabled    *bool               `json:"enabled"`
			Models     *[]modelImportEntry `json:"models"`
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
		if body.Models != nil {
			ids, names, err := normalizeImportedModels(*body.Models)
			if err != nil {
				writeError(w, 422, err.Error())
				return
			}
			// The scoped provider row supplies both foreign keys, and the unique
			// index makes re-imports idempotent, including concurrent imports.
			var owned bool
			var added int
			err = h.DB.QueryRow(r.Context(), `
				WITH provider AS (
					SELECT id, workspace_id FROM workspace_model_provider WHERE id=$1 AND workspace_id=$2
				), inserted AS (
					INSERT INTO workspace_model(workspace_id, provider_id, name, model_id, enabled)
					SELECT p.workspace_id, p.id, e.name, e.model_id, COALESCE($5::boolean, true)
					FROM provider p CROSS JOIN unnest($3::text[], $4::text[]) WITH ORDINALITY e(model_id, name, ordinal)
					ORDER BY e.ordinal
					ON CONFLICT (provider_id, lower(model_id)) DO NOTHING RETURNING id
				)
				SELECT EXISTS(SELECT 1 FROM provider), (SELECT count(*) FROM inserted)`,
				providerID, m.WorkspaceID, ids, names, body.Enabled).Scan(&owned, &added)
			if err != nil {
				roomError(w, err)
				return
			}
			if !owned {
				writeError(w, 404, "供应商不存在")
				return
			}
			writeJSON(w, http.StatusCreated, map[string]int{"added": added, "skipped": len(ids) - added})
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
	if ok && m.Role != "owner" && m.Role != "admin" {
		writeError(w, 403, "仅所有者或管理员可维护模型目录")
		return
	}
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
              AND ((COALESCE($5,true) AND ($4='' OR $4=model_id)) OR NOT EXISTS (
                  SELECT 1 FROM agent a WHERE a.workspace_id=$2 AND a.model='team-model:'||$1::uuid::text AND a.archived_at IS NULL))
            RETURNING id::text, name, provider_id::text, model_id, enabled`,
			id, m.WorkspaceID, name, modelID, body.Enabled,
		).Scan(&row.ID, &row.Name, &row.ProviderID, &row.ModelID, &row.Enabled)
		if err != nil {
			if err == pgx.ErrNoRows {
				writeError(w, 409, "模型不存在或仍有智能体使用，请先解除绑定")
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
			DELETE FROM workspace_model WHERE id=$1 AND workspace_id=$2 AND NOT EXISTS (SELECT 1 FROM agent a WHERE a.workspace_id=$2 AND a.model='team-model:'||$1::uuid::text AND a.archived_at IS NULL)`, id, m.WorkspaceID)
		if err != nil {
			roomError(w, err)
			return
		}
		if tag.RowsAffected() == 0 {
			writeError(w, 409, "模型不存在或仍有智能体使用，请先解除绑定")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

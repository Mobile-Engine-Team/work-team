package workbench

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
)

const standardCatalog = "https://copilotkit.ai/a2ui/catalogs/playground/v1"

// Standard A2UI 1.0 ops the board composer may stream. Matches CopilotKit Gen UI 2.0 wire shape.
type a2uiOp struct {
	Version       string `json:"version"`
	CreateSurface *struct {
		SurfaceID  string           `json:"surfaceId"`
		CatalogID  string           `json:"catalogId"`
		Components []map[string]any `json:"components"`
		DataModel  any              `json:"dataModel"`
	} `json:"createSurface"`
	UpdateComponents *struct {
		SurfaceID  string           `json:"surfaceId"`
		Components []map[string]any `json:"components"`
	} `json:"updateComponents"`
	UpdateDataModel *struct {
		SurfaceID string `json:"surfaceId"`
		Path      string `json:"path"`
		Value     any    `json:"value"`
	} `json:"updateDataModel"`
	DeleteSurface *struct {
		SurfaceID string `json:"surfaceId"`
	} `json:"deleteSurface"`
}

func isStandardA2UIOp(line string) bool {
	line = strings.TrimSpace(line)
	if !strings.HasPrefix(line, "{") {
		return false
	}
	var probe struct {
		Version          string          `json:"version"`
		CreateSurface    json.RawMessage `json:"createSurface"`
		UpdateComponents json.RawMessage `json:"updateComponents"`
		UpdateDataModel  json.RawMessage `json:"updateDataModel"`
		DeleteSurface    json.RawMessage `json:"deleteSurface"`
		Type             string          `json:"type"`
	}
	if json.Unmarshal([]byte(line), &probe) != nil {
		return false
	}
	if probe.Type == "plan" || probe.Type == "section" || probe.Type == "final" {
		return false
	}
	if probe.Version != "" && probe.Version != "1.0" {
		return false
	}
	return len(probe.CreateSurface) > 0 || len(probe.UpdateComponents) > 0 || len(probe.UpdateDataModel) > 0 || len(probe.DeleteSurface) > 0
}

func (d *Dynamic) applyStandardA2UIOp(line string, read map[string]Evidence) error {
	var op a2uiOp
	if err := json.Unmarshal([]byte(line), &op); err != nil {
		return fmt.Errorf("invalid_a2ui_op: %w", err)
	}
	if op.Version != "" && op.Version != "1.0" {
		return fmt.Errorf("a2ui_version_required: 1.0")
	}
	switch {
	case op.CreateSurface != nil:
		return d.standardCreateSurface(op.CreateSurface.SurfaceID, op.CreateSurface.CatalogID, op.CreateSurface.Components, op.CreateSurface.DataModel, read)
	case op.UpdateComponents != nil:
		return d.standardUpdateComponents(op.UpdateComponents.SurfaceID, op.UpdateComponents.Components)
	case op.UpdateDataModel != nil:
		return d.standardUpdateDataModel(op.UpdateDataModel.SurfaceID, op.UpdateDataModel.Path, op.UpdateDataModel.Value, read)
	case op.DeleteSurface != nil:
		id := op.DeleteSurface.SurfaceID
		delete(d.Sections, id)
		delete(d.Contents, id)
		if d.Plan != nil {
			next := d.Plan.Sections[:0]
			for _, region := range d.Plan.Sections {
				if region.ID != id {
					next = append(next, region)
				}
			}
			d.Plan.Sections = next
		}
		return nil
	default:
		return fmt.Errorf("a2ui_op_required")
	}
}

func (d *Dynamic) standardCreateSurface(surfaceID, catalogID string, components []map[string]any, dataModel any, read map[string]Evidence) error {
	if !idPattern.MatchString(surfaceID) {
		return fmt.Errorf("invalid_surface_id")
	}
	if catalogID == "" {
		catalogID = standardCatalog
	}
	if catalogID != standardCatalog {
		return fmt.Errorf("unsupported_catalog: %s", catalogID)
	}
	if _, exists := d.Sections[surfaceID]; exists {
		return fmt.Errorf("surface_already_exists: %s", surfaceID)
	}
	if d.Plan == nil {
		d.Plan = &Plan{
			Title:         "看板",
			Intent:        "A2UI surface",
			Layout:        "stack",
			TimeSensitive: false,
			Sections:      []Region{{ID: surfaceID, Title: "", Role: "primary", Surface: "plain"}},
		}
	} else {
		found := false
		for _, region := range d.Plan.Sections {
			if region.ID == surfaceID {
				found = true
				break
			}
		}
		if !found {
			d.Plan.Sections = append(d.Plan.Sections, Region{ID: surfaceID, Title: "", Role: "primary", Surface: "plain"})
		}
	}
	if err := d.publishStandardSurface(surfaceID, catalogID, components); err != nil {
		return err
	}
	if dataModel != nil {
		if err := d.standardUpdateDataModel(surfaceID, "/", dataModel, read); err != nil {
			return err
		}
	}
	return nil
}

func (d *Dynamic) standardUpdateComponents(surfaceID string, components []map[string]any) error {
	sec, ok := d.Sections[surfaceID]
	if !ok {
		return fmt.Errorf("unknown_surface: %s", surfaceID)
	}
	var def a2uiDefinition
	if len(sec.Surface) > 0 {
		if err := json.Unmarshal(sec.Surface, &def); err != nil {
			return fmt.Errorf("corrupt_surface: %w", err)
		}
	}
	if def.CatalogID == "" {
		def.CatalogID = standardCatalog
	}
	byID := map[string]map[string]any{}
	order := make([]string, 0, len(def.Components)+len(components))
	for _, node := range def.Components {
		id, _ := node["id"].(string)
		if id == "" {
			continue
		}
		byID[id] = node
		order = append(order, id)
	}
	for _, node := range components {
		id, _ := node["id"].(string)
		name, _ := node["component"].(string)
		if !idPattern.MatchString(id) || name == "" {
			return fmt.Errorf("invalid_component_node")
		}
		if _, ok := standardSchemas[name]; !ok {
			if _, legacy := a2uiSchemas[name]; !legacy {
				return fmt.Errorf("unknown_component: %s", name)
			}
		}
		if _, exists := byID[id]; !exists {
			order = append(order, id)
		}
		byID[id] = node
	}
	merged := make([]map[string]any, 0, len(order))
	for _, id := range order {
		merged = append(merged, byID[id])
	}
	return d.publishStandardSurface(surfaceID, def.CatalogID, merged)
}

func (d *Dynamic) standardUpdateDataModel(surfaceID, path string, value any, read map[string]Evidence) error {
	if _, ok := d.Sections[surfaceID]; !ok {
		return fmt.Errorf("unknown_surface: %s", surfaceID)
	}
	if path == "" {
		path = "/"
	}
	if path == "/" {
		root, ok := value.(map[string]any)
		if !ok {
			return fmt.Errorf("data_model_root_must_be_object")
		}
		if collections, ok := root["collections"].(map[string]any); ok {
			if err := d.putCollectionTree("", collections, read); err != nil {
				return err
			}
		}
		d.bindSurfaceDatasets(surfaceID)
		return nil
	}
	// Agents often patch a single collection: path=/collections/<id>, value=[rows].
	// Nested paths (/collections/demo/tasks) are flattened to demo_tasks so flat
	// datasets match bindings rewritten in normalizeA2UIBindings.
	if id, ok := strings.CutPrefix(path, "/collections/"); ok {
		id = flattenCollectionID(strings.Trim(id, "/"))
		if id == "" || !idPattern.MatchString(id) {
			return fmt.Errorf("invalid_collection_path: %s", path)
		}
		if err := d.putCollection(id, value, read); err != nil {
			// Scalar KPI patch: /collections/demo/stats/total → one-row collection.
			if _, isArr := value.([]any); !isArr {
				if err2 := d.putCollection(id, []any{map[string]any{"id": "v", "value": value}}, read); err2 == nil {
					d.bindSurfaceDatasets(surfaceID)
					return nil
				}
			}
			return fmt.Errorf("collections/%s: %w", id, err)
		}
		d.bindSurfaceDatasets(surfaceID)
		return nil
	}
	return fmt.Errorf("unsupported_data_model_path: %s (use / or /collections/<id>)", path)
}

// flattenCollectionID turns demo/tasks into demo_tasks (UAX-safe dataset id).
func flattenCollectionID(id string) string {
	id = strings.Trim(id, "/")
	if id == "" {
		return ""
	}
	parts := strings.Split(id, "/")
	for i, p := range parts {
		parts[i] = strings.ReplaceAll(p, "-", "_")
	}
	return strings.Join(parts, "_")
}

// putCollectionTree walks a possibly nested collections object. Leaf arrays
// become datasets; nested maps continue; scalars become a one-field row.
func (d *Dynamic) putCollectionTree(prefix string, node map[string]any, read map[string]Evidence) error {
	for key, child := range node {
		id := key
		if prefix != "" {
			id = prefix + "_" + key
		}
		id = flattenCollectionID(id)
		switch v := child.(type) {
		case map[string]any:
			// Nested group (demo: { tasks: [...], stats: {...} }).
			if err := d.putCollectionTree(id, v, read); err != nil {
				return err
			}
		default:
			if err := d.putCollection(id, child, read); err != nil {
				// Scalar KPI bindings: store as a single-row collection.
				if _, isArr := child.([]any); !isArr {
					if err2 := d.putCollection(id, []any{map[string]any{"id": "v", "value": child}}, read); err2 != nil {
						return fmt.Errorf("collections/%s: %w", id, err)
					}
					continue
				}
				return fmt.Errorf("collections/%s: %w", id, err)
			}
		}
	}
	return nil
}

func (d *Dynamic) putCollection(id string, rowsAny any, read map[string]Evidence) error {
	if !idPattern.MatchString(id) {
		return fmt.Errorf("invalid_dataset_id")
	}
	rows, err := asRowMaps(rowsAny)
	if err != nil {
		return err
	}
	ds := d.Datasets[id]
	ds.ID = id
	ds.Rows = rows
	ds.Total = len(rows)
	ds.Complete = true
	d.Datasets[id] = ds
	for _, row := range rows {
		if rid, _ := row["id"].(string); rid != "" {
			_ = read[rid]
		}
	}
	return nil
}

func (d *Dynamic) bindSurfaceDatasets(surfaceID string) {
	content := d.Contents[surfaceID]
	content.SectionID = surfaceID
	if content.DataRefs == nil {
		content.DataRefs = []string{}
	}
	seen := map[string]bool{}
	for _, id := range content.DataRefs {
		seen[id] = true
	}
	for id := range d.Datasets {
		if !seen[id] {
			content.DataRefs = append(content.DataRefs, id)
			seen[id] = true
		}
	}
	d.Contents[surfaceID] = content
	sec := d.Sections[surfaceID]
	sec.DataRefs = content.DataRefs
	d.Sections[surfaceID] = sec
}

func normalizeA2UIBindings(v any) any {
	switch node := v.(type) {
	case map[string]any:
		if path, ok := node["path"].(string); ok {
			if _, hasAt := node["@path"]; !hasAt {
				if _, template := node["componentId"]; !template {
					node["@path"] = path
					delete(node, "path")
				}
			}
		}
		if path, ok := node["@path"].(string); ok {
			node["@path"] = normalizeCollectionPath(path)
		}
		for key, child := range node {
			node[key] = normalizeA2UIBindings(child)
		}
		return node
	case []any:
		for i, child := range node {
			node[i] = normalizeA2UIBindings(child)
		}
		return node
	default:
		return v
	}
}

// /collections/demo/tasks → /collections/demo_tasks; /collections/demo/stats/total
// → /collections/demo_stats_total/value (scalar leaves are stored as {id,value} rows).
func normalizeCollectionPath(path string) string {
	rest, ok := strings.CutPrefix(path, "/collections/")
	if !ok || rest == "" {
		return path
	}
	rest = strings.Trim(rest, "/")
	if !strings.Contains(rest, "/") {
		return "/collections/" + strings.ReplaceAll(rest, "-", "_")
	}
	parts := strings.Split(rest, "/")
	for i, p := range parts {
		parts[i] = strings.ReplaceAll(p, "-", "_")
	}
	// Heuristic: last segment looks like a scalar KPI field → records/<id>/v/value.
	last := parts[len(parts)-1]
	if last == "total" || last == "open" || last == "done" || last == "count" || last == "value" {
		id := strings.Join(parts, "_")
		return "/records/" + id + "/v/value"
	}
	return "/collections/" + strings.Join(parts, "_")
}

func (d *Dynamic) publishStandardSurface(surfaceID, catalogID string, components []map[string]any) error {
	if len(components) > 120 {
		return fmt.Errorf("too_many_components")
	}
	for i, node := range components {
		name, _ := node["component"].(string)
		if _, ok := standardSchemas[name]; !ok {
			if _, legacy := a2uiSchemas[name]; !legacy {
				return fmt.Errorf("unknown_component: %s", name)
			}
		}
		if normalized, ok := normalizeA2UIBindings(node).(map[string]any); ok {
			components[i] = normalized
		}
	}
	raw, err := json.Marshal(a2uiDefinition{CatalogID: catalogID, Components: components})
	if err != nil {
		return err
	}
	if len(raw) > 64000 {
		return fmt.Errorf("surface_too_large")
	}
	sum := sha256.Sum256(raw)
	content := d.Contents[surfaceID]
	content.SectionID = surfaceID
	d.Contents[surfaceID] = content
	d.Sections[surfaceID] = Section{
		ID:       surfaceID,
		Revision: d.Sections[surfaceID].Revision + 1,
		Surface:  raw,
		Hash:     hex.EncodeToString(sum[:12]),
		SDK:      A2UISDK,
		Runtime:  "a2ui@1.0/standard",
		State:    map[string]StateSpec{},
		DataRefs: content.DataRefs,
	}
	return nil
}

func asRowMaps(v any) ([]map[string]any, error) {
	switch rows := v.(type) {
	case []any:
		out := make([]map[string]any, 0, len(rows))
		for _, row := range rows {
			m, ok := row.(map[string]any)
			if !ok {
				return nil, fmt.Errorf("row_must_be_object")
			}
			out = append(out, m)
		}
		return out, nil
	case []map[string]any:
		return rows, nil
	case nil:
		return nil, nil
	default:
		return nil, fmt.Errorf("rows_must_be_array")
	}
}

func (d *Dynamic) hasStandardBoard() bool {
	for _, sec := range d.Sections {
		var def a2uiDefinition
		if json.Unmarshal(sec.Surface, &def) != nil || def.CatalogID != standardCatalog {
			continue
		}
		for _, node := range def.Components {
			switch node["component"] {
			case "Text", "Title", "Heading", "Caption", "Markdown", "Column", "Row", "Box", "Grid", "Card", "Section", "Divider", "Spacer":
			default:
				return true
			}
		}
	}
	return false
}

func (d *Dynamic) markStandardCompleteIfReady() {
	if d.hasStandardBoard() || len(d.Sections) > 0 {
		for _, sec := range d.Sections {
			var def a2uiDefinition
			if json.Unmarshal(sec.Surface, &def) == nil && def.CatalogID == standardCatalog && len(def.Components) > 0 {
				d.Complete = true
				return
			}
		}
	}
}

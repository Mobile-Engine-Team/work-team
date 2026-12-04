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
	if path == "/" || path == "" {
		root, ok := value.(map[string]any)
		if !ok {
			return fmt.Errorf("data_model_root_must_be_object")
		}
		if collections, ok := root["collections"].(map[string]any); ok {
			for id, rowsAny := range collections {
				rows, err := asRowMaps(rowsAny)
				if err != nil {
					return fmt.Errorf("collections/%s: %w", id, err)
				}
				ds := d.Datasets[id]
				ds.ID = id
				ds.Rows = rows
				ds.Total = len(rows)
				ds.Complete = true
				d.Datasets[id] = ds
				for _, row := range rows {
					if rid, _ := row["id"].(string); rid != "" {
						if ev, ok := read[rid]; ok {
							_ = ev
						}
					}
				}
			}
		}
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
		return nil
	}
	// Path patches beyond root are accepted as opaque for now; full JSON Pointer
	// patching lands with the FE MessageProcessor path.
	return nil
}

func (d *Dynamic) publishStandardSurface(surfaceID, catalogID string, components []map[string]any) error {
	if len(components) > 120 {
		return fmt.Errorf("too_many_components")
	}
	for _, node := range components {
		name, _ := node["component"].(string)
		if _, ok := standardSchemas[name]; !ok {
			if _, legacy := a2uiSchemas[name]; !legacy {
				return fmt.Errorf("unknown_component: %s", name)
			}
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

package workbench

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

const A2UISDK = "workbench-a2ui@1"

//go:embed catalog/answer-v1.json
var answerCatalogJSON []byte

//go:embed catalog/standard-v1.json
var standardCatalogJSON []byte

func loadCatalogSchemas(raw []byte, baseURL string) map[string]*jsonschema.Schema {
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		panic(err)
	}
	out := map[string]*jsonschema.Schema{}
	defs, _ := doc["$defs"].(map[string]any)
	for name, definition := range doc["components"].(map[string]any) {
		root := map[string]any{"$defs": defs, "allOf": []any{definition}}
		compiler := jsonschema.NewCompiler()
		url := baseURL + name
		if err := compiler.AddResource(url, root); err != nil {
			panic(err)
		}
		schema, err := compiler.Compile(url)
		if err != nil {
			// Standard catalog refs external common_types; presence check is enough for ops ingest.
			out[name] = nil
			continue
		}
		out[name] = schema
	}
	return out
}

var a2uiSchemas = loadCatalogSchemas(answerCatalogJSON, "https://mobilework.local/schema/")

// standardSchemas keys are the allowed Gen UI / playground component names.
// Values may be nil when the exported JSON Schema cannot compile offline.
var standardSchemas = loadCatalogSchemas(standardCatalogJSON, "https://copilotkit.ai/a2ui/schema/")

type a2uiDefinition struct {
	CatalogID  string           `json:"catalogId"`
	Components []map[string]any `json:"components"`
}

func internalID(kind, section, node string) string {
	h := sha256.Sum256([]byte(section + "/" + node))
	return kind + hex.EncodeToString(h[:12])
}
func cloneMap[T any](m map[string]T) map[string]T {
	out := map[string]T{}
	for k, v := range m {
		out[k] = v
	}
	return out
}
func pointerPart(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "~", "~0"), "/", "~1")
}
func unpointerPart(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "~1", "/"), "~0", "~")
}

// applyA2UI publishes a section only after its content and entire graph validate.
func (d *Dynamic) applyA2UI(id string, raw json.RawMessage, refs []string, bindings []Binding, read map[string]Evidence) error {
	if _, ok := d.Contents[id]; ok {
		return fmt.Errorf("section %s: content already published", id)
	}
	if _, ok := d.Sections[id]; ok {
		return fmt.Errorf("section %s: duplicate section", id)
	}
	var definition a2uiDefinition
	if len(raw) > 32000 || strict(raw, &definition) != nil || definition.CatalogID != answerCatalog || len(definition.Components) < 1 || len(definition.Components) > 120 || len(refs) > 16 || len(bindings) > 24 {
		return fmt.Errorf("invalid_a2ui_surface: %s", id)
	}
	scope := map[string]bool{}
	for _, ref := range refs {
		if _, ok := d.Datasets[ref]; !ok || scope[ref] {
			return fmt.Errorf("unknown_or_duplicate_dataset: %s", ref)
		}
		scope[ref] = true
	}
	localFacts := map[string]string{}
	computedFacts := map[string]Fact{}
	c := Content{SectionID: id, Claims: []Claim{}, Facts: []Binding{}, DataRefs: refs}
	for _, b := range bindings {
		if !idPattern.MatchString(b.ID) || localFacts[b.ID] != "" || !scope[b.DatasetID] || (b.LabelDatasetID != "" && !scope[b.LabelDatasetID]) {
			return fmt.Errorf("invalid_section_fact: %s", b.ID)
		}
		local := b.ID
		b.ID = internalID("f", id, local)
		localFacts[local] = b.ID
		c.Facts = append(c.Facts, b)
		fact, err := bind(b, d.Datasets)
		if err != nil {
			return err
		}
		computedFacts[local] = fact
	}
	nodes := map[string]map[string]any{}
	allowedRead := map[string]Evidence{}
	for ds := range scope {
		for _, row := range d.Datasets[ds].Rows {
			rid, _ := row["id"].(string)
			if e, ok := read[rid]; ok {
				allowedRead[rid] = e
			}
		}
	}
	resolve := func(value any, property string) (any, error) {
		pathObject, ok := value.(map[string]any)
		if !ok || len(pathObject) != 1 {
			return nil, fmt.Errorf("business_value_requires_binding: %s", property)
		}
		path, ok := pathObject["@path"].(string)
		if !ok {
			return nil, fmt.Errorf("invalid_binding: %s", property)
		}
		parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
		if !strings.HasPrefix(path, "/") {
			return nil, fmt.Errorf("absolute_binding_required: %s", property)
		}
		if len(parts) == 2 && parts[0] == "collections" && scope[parts[1]] && property == "rows" {
			return value, nil
		}
		if len(parts) == 3 && parts[0] == "facts" && parts[2] == "value" && localFacts[parts[1]] != "" && (property == "value" || property == "data") {
			if property == "data" && computedFacts[parts[1]].Binding.Op != "distribution" {
				return nil, fmt.Errorf("distribution_fact_required")
			}
			if property == "value" && computedFacts[parts[1]].Binding.Op == "distribution" {
				return nil, fmt.Errorf("distribution_requires_data")
			}
			return map[string]any{"@path": "/facts/" + localFacts[parts[1]] + "/value"}, nil
		}
		if len(parts) == 4 && parts[0] == "records" && scope[parts[1]] && rowFields[parts[3]] && property == "value" {
			for _, row := range d.Datasets[parts[1]].Rows {
				if row["id"] == unpointerPart(parts[2]) {
					if _, ok := row[parts[3]]; ok {
						return value, nil
					}
				}
			}
		}
		return nil, fmt.Errorf("unknown_or_out_of_scope_binding: %s %s", property, path)
	}
	splitCount := 0
	for _, node := range definition.Components {
		nid, _ := node["id"].(string)
		name, _ := node["component"].(string)
		schema := a2uiSchemas[name]
		if !idPattern.MatchString(nid) || nodes[nid] != nil || schema == nil {
			return fmt.Errorf("invalid_component: %s %s", nid, name)
		}
		props := cloneMap(node)
		delete(props, "id")
		delete(props, "component")
		if err := schema.Validate(props); err != nil {
			return fmt.Errorf("invalid_properties: %s: %w", nid, err)
		}
		if name == "Split" {
			splitCount++
			if splitCount > 1 || d.Plan.Layout == "main-sidebar" {
				return fmt.Errorf("duplicate_page_layout: %s", nid)
			}
		}
		if kind, ok := node["kind"].(string); ok {
			text, ok := node["text"].(string)
			if !ok {
				return fmt.Errorf("analysis_literal_required: %s.text", nid)
			}
			resolvedText, interpolationIDs, err := interpolateAnalysis(text, computedFacts)
			if err != nil {
				return fmt.Errorf("%s.text: %w", nid, err)
			}
			text = resolvedText
			ids, err := stringArray(node["evidenceIds"])
			if err != nil {
				return fmt.Errorf("invalid_evidence: %s", nid)
			}
			fids := interpolationIDs
			if v, ok := node["factIds"]; ok {
				localIDs, e := stringArray(v)
				if e != nil {
					return fmt.Errorf("invalid_fact_refs: %s", nid)
				}
				for _, f := range localIDs {
					if localFacts[f] == "" {
						return fmt.Errorf("unknown_section_fact: %s.factIds %s", nid, f)
					}
					if !contains(fids, localFacts[f]) {
						fids = append(fids, localFacts[f])
					}
				}
			}
			gap, _ := node["gapType"].(string)
			cl := Claim{ID: internalID("c", id, nid), Kind: kind, Text: text, EvidenceIDs: ids, FactIDs: fids, GapType: gap}
			title, _ := node["title"].(string)
			if name == "Questions" && !strings.ContainsAny(text+title, "?？") {
				return fmt.Errorf("question_required: %s.text", nid)
			}
			if (name == "Coverage" || name == "Contrast") && len(ids) == 0 {
				return fmt.Errorf("relation_needs_source: %s.evidenceIds", nid)
			}
			for _, eid := range ids {
				if _, ok := read[eid]; !ok {
					return fmt.Errorf("unread_evidence: %s.evidenceIds %s; use exact page.records[].id", nid, eid)
				}
				if _, ok := allowedRead[eid]; !ok {
					owners := []string{}
					for dsID, ds := range d.Datasets {
						for _, row := range ds.Rows {
							if row["id"] == eid {
								owners = append(owners, dsID)
							}
						}
					}
					return fmt.Errorf("evidence_outside_section: %s.evidenceIds %s; include its dataset in section.dataRefs: %v", nid, eid, owners)
				}
			}
			c.Claims = append(c.Claims, cl)
			for _, key := range []string{"text", "evidenceIds", "factIds"} {
				node[key] = map[string]any{"@path": "/claims/" + cl.ID + "/" + key}
			}
		}
		if v, ok := node["rows"]; ok {
			normalized, err := resolve(v, "rows")
			if err != nil {
				return fmt.Errorf("%s.rows: %w", nid, err)
			}
			node["rows"] = normalized
			p := v.(map[string]any)["@path"].(string)
			ds := d.Datasets[strings.TrimPrefix(p, "/collections/")]
			selected := map[string]bool{}
			if v, ok := node["rowIds"]; ok {
				ids, err := stringArray(v)
				if err != nil {
					return err
				}
				for _, rid := range ids {
					if selected[rid] {
						return fmt.Errorf("duplicate_row: %s", nid)
					}
					selected[rid] = true
				}
			}
			found := map[string]bool{}
			for _, row := range ds.Rows {
				rid := row["id"].(string)
				if len(selected) > 0 && !selected[rid] {
					continue
				}
				found[rid] = true
				if name == "ActivityList" && row["kind"] != "comment" && row["kind"] != "topic" && row["kind"] != "conclusion" {
					return fmt.Errorf("activity_needs_dated_source: %s", nid)
				}
				if fields, ok := node["fields"]; ok {
					list, _ := stringArray(fields)
					for _, field := range list {
						if _, exists := row[field]; !exists {
							return fmt.Errorf("field_not_supplied: %s %s", nid, field)
						}
					}
				}
			}
			for rid := range selected {
				if !found[rid] {
					owners := []string{}
					for dsID, candidate := range d.Datasets {
						for _, row := range candidate.Rows {
							if row["id"] == rid {
								owners = append(owners, dsID)
							}
						}
					}
					return fmt.Errorf("unknown_row: %s %s is not in %s; known datasets for this row: %v; each rows binding uses exactly one dataset, use separate components or the correct dataset", nid, rid, ds.ID, owners)
				}
			}
		}
		if items, ok := node["items"].([]any); ok {
			for i, item := range items {
				m := item.(map[string]any)
				v, err := resolve(m["value"], "value")
				if err != nil {
					return fmt.Errorf("%s.items[%d]: %w", nid, i, err)
				}
				m["value"] = v
			}
		}
		for _, property := range []string{"value", "data"} {
			if v, ok := node[property]; ok {
				normalized, err := resolve(v, property)
				if err != nil {
					return fmt.Errorf("%s.%s: %w", nid, property, err)
				}
				if name == "Stat" && property == "value" {
					path := v.(map[string]any)["@path"].(string)
					parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
					var number any
					if parts[0] == "facts" {
						number = computedFacts[parts[1]].Value
					} else {
						for _, row := range d.Datasets[parts[1]].Rows {
							if row["id"] == unpointerPart(parts[2]) {
								number = row[parts[3]]
								break
							}
						}
					}
					switch number.(type) {
					case int, float64:
					default:
						return fmt.Errorf("numeric_stat_required: %s.value", nid)
					}
				}
				node[property] = normalized
			}
		}
		nodes[nid] = node
	}
	seen := map[string]bool{}
	var visit func(string, int) error
	visit = func(nid string, depth int) error {
		n := nodes[nid]
		if n == nil || seen[nid] || depth > 12 {
			return fmt.Errorf("invalid_graph: %s", nid)
		}
		seen[nid] = true
		if v, ok := n["children"]; ok {
			children, err := stringArray(v)
			if err != nil {
				return err
			}
			if n["component"] == "Split" && len(children) != 2 {
				return fmt.Errorf("split_needs_two_children: %s", nid)
			}
			for _, child := range children {
				if err := visit(child, depth+1); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := visit("root", 0); err != nil {
		return err
	}
	if len(seen) != len(nodes) {
		missing := []string{}
		for nid := range nodes {
			if !seen[nid] {
				missing = append(missing, nid)
			}
		}
		return fmt.Errorf("unreachable_components: %v; connect these ids through children or omit unused nodes", missing)
	}
	trial := *d
	trial.Claims = cloneMap(d.Claims)
	trial.Facts = cloneMap(d.Facts)
	trial.Contents = cloneMap(d.Contents)
	trial.reuse = nil
	event, _ := json.Marshal(map[string]any{"type": "content", "content": c})
	if err := trial.Apply(string(event), allowedRead); err != nil {
		message := err.Error()
		for _, node := range definition.Components {
			nid := node["id"].(string)
			message = strings.ReplaceAll(message, internalID("c", id, nid), nid+".text")
		}
		return fmt.Errorf("analysis_validation section=%s: %s", id, message)
	}
	for i, cl := range c.Claims {
		for _, fid := range cl.FactIDs {
			for _, eid := range trial.Facts[fid].EvidenceIDs {
				if !contains(cl.EvidenceIDs, eid) {
					cl.EvidenceIDs = append(cl.EvidenceIDs, eid)
				}
			}
		}
		trial.Claims[cl.ID] = cl
		c.Claims[i] = cl
	}
	trial.Contents[id] = c
	normalized, _ := json.Marshal(definition)
	sum := sha256.Sum256(normalized)
	ids := []string{}
	for _, claim := range c.Claims {
		ids = append(ids, claim.ID)
	}
	d.Claims = trial.Claims
	d.Facts = trial.Facts
	d.Contents = trial.Contents
	d.Sections[id] = Section{ID: id, Revision: d.Seq + 1, Surface: normalized, SDK: A2UISDK, Runtime: "a2ui@1.0/react@0.15.0", Hash: hex.EncodeToString(sum[:]), State: map[string]StateSpec{}, ContentRefs: ids, DataRefs: refs}
	return nil
}
func stringArray(v any) ([]string, error) {
	a, ok := v.([]any)
	if !ok {
		return nil, fmt.Errorf("string_array_required")
	}
	out := []string{}
	for _, v := range a {
		s, ok := v.(string)
		if !ok {
			return nil, fmt.Errorf("string_array_required")
		}
		out = append(out, s)
	}
	return out, nil
}

// applyGeneratedA2UI accepts standard A2UI 1.0 ops (preferred) and the legacy
// plan/section/final MobileWork events for persisted answers / older runners.
func (d *Dynamic) applyGeneratedA2UI(line string, read map[string]Evidence) error {
	line = strings.TrimSpace(line)
	if strings.HasPrefix(line, "<a2ui-json>") {
		line = strings.TrimSpace(strings.TrimPrefix(line, "<a2ui-json>"))
		line = strings.TrimSpace(strings.TrimSuffix(line, "</a2ui-json>"))
	}
	if isStandardA2UIOp(line) {
		return d.applyStandardA2UIOp(line, read)
	}
	// Legacy: a JSON array of A2UI ops inside one line.
	if strings.HasPrefix(line, "[") {
		var ops []json.RawMessage
		if err := json.Unmarshal([]byte(line), &ops); err != nil {
			return fmt.Errorf("invalid_a2ui_op_array: %w", err)
		}
		for _, raw := range ops {
			if err := d.applyGeneratedA2UI(string(raw), read); err != nil {
				return err
			}
		}
		return nil
	}
	var e struct {
		Type    string `json:"type"`
		Section *struct {
			DataRefs *[]string       `json:"dataRefs"`
			Surface  json.RawMessage `json:"surface"`
		} `json:"section"`
	}
	if !strings.HasPrefix(line, "{") {
		return fmt.Errorf("json_event_required: output A2UI 1.0 ops (createSurface/updateComponents/updateDataModel) or legacy plan/section/final JSON, no narration or markdown fences")
	}
	if err := json.Unmarshal([]byte(line), &e); err != nil {
		return fmt.Errorf("invalid_event_json: %w", err)
	}
	if e.Type != "plan" && e.Type != "section" && e.Type != "final" {
		return fmt.Errorf("a2ui_op_or_plan_section_final_required")
	}
	if e.Type != "plan" && d.Plan == nil {
		return fmt.Errorf("plan_required_before_%s: first emit the complete plan including every section id", e.Type)
	}
	if e.Type == "section" && (e.Section == nil || e.Section.DataRefs == nil || len(e.Section.Surface) == 0) {
		return fmt.Errorf("section_requires_dataRefs_and_surface")
	}
	if e.Type == "final" {
		var final struct {
			Limitations []string `json:"limitations"`
			FollowUps   []string `json:"followUps"`
		}
		if err := json.Unmarshal([]byte(line), &final); err != nil {
			return err
		}
		for _, value := range append(final.Limitations, final.FollowUps...) {
			if _, _, err := interpolateAnalysis(value, nil); err != nil {
				return fmt.Errorf("final: omit repeated statistics; %w", err)
			}
		}
	}
	return d.Apply(line, read)
}

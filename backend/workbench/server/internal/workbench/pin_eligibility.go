package workbench

// CanPinBoard keeps saved views tied to completed A2UI boards. A2UI is also
// the transport for ordinary prose, so the SDK and completion flag alone do
// not make an answer pinnable.
func (r *Result) CanPinBoard() bool {
	if r == nil || r.Action != "" || r.Dynamic == nil || !r.Dynamic.Complete || r.Dynamic.Plan == nil {
		return false
	}
	for _, region := range r.Dynamic.Plan.Sections {
		section := r.Dynamic.Sections[region.ID]
		if !isBoardSurface(section) {
			continue
		}
		// Data-bound boards (DataTable/List/…) must carry dataset bindings.
		// A surface with only headers and no datasets pins as an empty shell
		// users cannot click into.
		if boardNeedsData(section) && !boardHasBoundData(r.Dynamic, section) {
			continue
		}
		return true
	}
	return false
}

func boardNeedsData(section Section) bool {
	for _, node := range a2uiSurfaceNodes(section) {
		switch node["component"] {
		case "DataTable", "List", "RecordList", "ComparisonTable":
			return true
		}
	}
	return false
}

func boardHasBoundData(d *Dynamic, section Section) bool {
	if d == nil {
		return false
	}
	if len(section.DataRefs) > 0 {
		for _, id := range section.DataRefs {
			if _, ok := d.Datasets[id]; !ok {
				return false
			}
		}
		return true
	}
	return len(d.Datasets) > 0
}

func isBoardSurface(section Section) bool {
	for _, node := range a2uiSurfaceNodes(section) {
		switch node["component"] {
		case "Prose", "Stack", "Section", "Split", "Grid", "Disclosure",
			"Text", "Title", "Heading", "Caption", "Markdown", "Column", "Row", "Box", "Card", "Divider", "Spacer":
		default:
			return true
		}
	}
	return false
}

func knownA2UIComponent(name string) bool {
	if _, ok := a2uiSchemas[name]; ok {
		return true
	}
	_, ok := standardSchemas[name]
	return ok
}

// a2uiSurfaceNodes reads canonical sections in renderer order. Invalid or
// disconnected graphs do not contribute to pin eligibility or exports.
func a2uiSurfaceNodes(section Section) []map[string]any {
	var surface a2uiDefinition
	if section.SDK != A2UISDK || len(section.Surface) > 64000 || strict(section.Surface, &surface) != nil || len(surface.Components) == 0 || len(surface.Components) > 120 {
		return nil
	}
	if surface.CatalogID != answerCatalog && surface.CatalogID != standardCatalog {
		return nil
	}
	nodes := make(map[string]map[string]any, len(surface.Components))
	for _, node := range surface.Components {
		id, _ := node["id"].(string)
		name, _ := node["component"].(string)
		if !idPattern.MatchString(id) || nodes[id] != nil || !knownA2UIComponent(name) {
			return nil
		}
		nodes[id] = node
	}
	seen := map[string]bool{}
	ordered := make([]map[string]any, 0, len(nodes))
	var visit func(string, int) bool
	visit = func(id string, depth int) bool {
		node := nodes[id]
		if node == nil || seen[id] || depth > 12 {
			return false
		}
		seen[id] = true
		ordered = append(ordered, node)
		if children, ok := node["children"]; ok {
			ids, err := stringArray(children)
			if err != nil || len(ids) > 80 {
				return false
			}
			for _, child := range ids {
				if !visit(child, depth+1) {
					return false
				}
			}
		}
		return true
	}
	if !visit("root", 0) || len(seen) != len(nodes) {
		return nil
	}
	return ordered
}

package workbench

import (
	"fmt"
	"strings"
)

var markdownRecordText = strings.NewReplacer(
	`\`, `\\`, "`", "\\`", "*", `\*`, "_", `\_`, "[", `\[`, "]", `\]`,
	"<", "&lt;", ">", "&gt;", "&", "&amp;", "|", `\|`, "~", `\~`,
)

func exportRecordText(value any) string {
	s, _ := value.(string)
	return markdownRecordText.Replace(strings.Join(strings.Fields(s), " "))
}

// WriteA2UIRecords exports a compact index of records actually bound to
// rendered lists and tables, not the full query corpus or hidden row fields.
func (d *Dynamic) WriteA2UIRecords(doc *strings.Builder) {
	if d.Plan == nil {
		return
	}
	seen := map[string]bool{}
	for _, region := range d.Plan.Sections {
		section := d.Sections[region.ID]
		for _, node := range a2uiSurfaceNodes(section) {
			switch node["component"] {
			case "RecordList", "ComparisonTable", "ActivityList", "DataTable":
			default:
				continue
			}
			binding, _ := node["rows"].(map[string]any)
			path, _ := binding["@path"].(string)
			if path == "" {
				path, _ = binding["path"].(string)
			}
			datasetID, ok := strings.CutPrefix(path, "/collections/")
			if !ok || !contains(section.DataRefs, datasetID) {
				continue
			}
			selected, _ := stringArray(node["rowIds"])
			fields := []string{"title", "status"}
			if chosen, err := stringArray(node["fields"]); err == nil {
				fields = chosen
			}
			if node["component"] == "DataTable" {
				if columns, ok := node["columns"].([]any); ok {
					fields = nil
					for _, column := range columns {
						switch value := column.(type) {
						case string:
							fields = append(fields, value)
						case map[string]any:
							if key, ok := value["key"].(string); ok {
								fields = append(fields, key)
							}
						}
					}
				}
			}
			var lines []string
			for _, row := range d.Datasets[datasetID].Rows {
				id, _ := row["id"].(string)
				if id == "" || seen[id] || (len(selected) > 0 && !contains(selected, id)) {
					continue
				}
				var cells []string
				for _, field := range fields {
					if field == "title" || field == "status" {
						if text := exportRecordText(row[field]); text != "" {
							cells = append(cells, text)
						}
					}
				}
				if len(cells) > 0 {
					lines = append(lines, "- "+strings.Join(cells, " · "))
					seen[id] = true
				}
			}
			if len(lines) == 0 {
				continue
			}
			title := exportRecordText(node["title"])
			if title == "" {
				title = exportRecordText(region.Title)
			}
			if title != "" {
				fmt.Fprintf(doc, "\n## %s\n\n", title)
			} else {
				doc.WriteByte('\n')
			}
			fmt.Fprintln(doc, strings.Join(lines, "\n"))
		}
	}
}

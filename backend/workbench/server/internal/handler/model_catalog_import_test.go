package handler

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestModelImportNormalize(t *testing.T) {
	ids, names, err := normalizeImportedModels([]modelImportEntry{
		{ModelID: "  model-1 ", Name: "  模型一 "},
		{ModelID: strings.Repeat("中", 120)},
		{ModelID: "MODEL-1"},
	})
	if err != nil || len(ids) != 3 || ids[0] != "model-1" || names[0] != "模型一" ||
		utf8.RuneCountInString(names[1]) != 64 || ids[2] != "MODEL-1" || names[2] != "MODEL-1" {
		t.Fatalf("unexpected normalization: %v / %v / %v", ids, names, err)
	}
	for _, entries := range [][]modelImportEntry{
		nil, make([]modelImportEntry, 501), {{ModelID: " "}}, {{ModelID: "a\tb"}},
		{{ModelID: strings.Repeat("a", 121)}}, {{ModelID: "a", Name: strings.Repeat("中", 65)}},
	} {
		if _, _, err := normalizeImportedModels(entries); err == nil {
			t.Fatalf("accepted invalid input, %d rows", len(entries))
		}
	}
}

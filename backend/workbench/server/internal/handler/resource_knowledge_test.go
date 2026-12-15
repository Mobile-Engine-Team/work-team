package handler

import (
	"strings"
	"testing"
)

func TestValidKnowledge(t *testing.T) {
	doc := knowledgeDocument{ID: "doc", Name: "说明.md", Content: "知识资料"}
	collection := knowledgeCollection{ID: "collection", Name: "产品资料", Documents: []knowledgeDocument{doc}}
	valid := func() knowledgeState {
		return knowledgeState{Collections: []knowledgeCollection{collection}, Version: 1}
	}
	if !validKnowledge(valid()) || !validKnowledge(knowledgeState{Collections: []knowledgeCollection{}}) {
		t.Fatal("valid state rejected")
	}
	cases := map[string]knowledgeState{}
	s := valid()
	s.Version = -1
	cases["negative version"] = s
	s = valid()
	s.Collections = nil
	cases["null collection"] = s
	s = valid()
	s.Collections = append(s.Collections, s.Collections[0])
	cases["duplicate collection"] = s
	s = valid()
	s.Collections[0].Name = "   "
	cases["empty name"] = s
	s = valid()
	s.Collections[0].Documents = append([]knowledgeDocument{doc}, doc)
	cases["duplicate document"] = s
	s = valid()
	large := doc
	large.Content = strings.Repeat("x", (1<<20)+1)
	s.Collections[0].Documents = []knowledgeDocument{large}
	cases["oversize document"] = s
	s = valid()
	s.Collections = make([]knowledgeCollection, 51)
	cases["too many collections"] = s
	for name, state := range cases {
		t.Run(name, func(t *testing.T) {
			if validKnowledge(state) {
				t.Fatal("invalid state accepted")
			}
		})
	}
}

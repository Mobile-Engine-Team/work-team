package workbench

import (
	"encoding/json"
	"regexp"
	"strings"
	"time"
)

var a2uiJSONBlock = regexp.MustCompile(`(?s)<a2ui-json>\s*(.*?)\s*</a2ui-json>`)

// ResultFromAgentOutput turns a single agent-loop reply into a workbench Result.
// A2UI ops (tagged blocks or bare JSON lines) become Dynamic; leftover prose is Markdown.
func ResultFromAgentOutput(answer, prompt string, corpus Corpus, model string) Result {
	answer = strings.TrimSpace(answer)
	dynamic := NewDynamic()
	read := map[string]Evidence{}
	for _, e := range corpus.Records {
		read[e.ID] = e
	}
	var ops []string
	rest := answer
	for _, m := range a2uiJSONBlock.FindAllStringSubmatchIndex(answer, -1) {
		body := strings.TrimSpace(answer[m[2]:m[3]])
		ops = append(ops, extractA2UIOps(body)...)
		rest = strings.Replace(rest, answer[m[0]:m[1]], "", 1)
	}
	var kept []string
	for _, line := range strings.Split(rest, "\n") {
		trim := strings.TrimSpace(line)
		if trim == "" {
			kept = append(kept, line)
			continue
		}
		if isStandardA2UIOp(trim) || looksLikeLegacyA2UIEvent(trim) {
			ops = append(ops, trim)
			continue
		}
		kept = append(kept, line)
	}
	var protocolErrors []string
	for _, op := range ops {
		if err := dynamic.applyGeneratedA2UI(op, read); err != nil {
			if len(protocolErrors) < 8 {
				protocolErrors = append(protocolErrors, err.Error())
			}
		}
	}
	dynamic.markStandardCompleteIfReady()
	markdown := strings.TrimSpace(strings.Join(kept, "\n"))
	title := "Work"
	if dynamic.Plan != nil && strings.TrimSpace(dynamic.Plan.Title) != "" {
		title = dynamic.Plan.Title
	}
	view := View{
		SchemaVersion: 2,
		Title:         title,
		Intent:        prompt,
		Queries:       []Query{},
		Blocks:        []Block{},
		Limitations:   append([]string{}, dynamic.Limitations...),
	}
	result := Result{
		Markdown:         markdown,
		Dynamic:          nil,
		ValidationErrors: protocolErrors,
		Model:            model,
		RequestedModel:   model,
		Provider:         "workbench",
		Runtime:          "mc-loop",
		View:             view,
		Evidence:         []Evidence{},
		Fingerprint:      corpus.ViewFingerprint(view),
		GeneratedAt:      corpus.At,
	}
	if corpus.At == "" {
		result.GeneratedAt = time.Now().UTC().Format(time.RFC3339)
	}
	if len(dynamic.Sections) > 0 || dynamic.Plan != nil {
		if dynamic.Plan != nil {
			dynamic.Plan.Intent = prompt
		}
		result.Dynamic = dynamic
		if markdown == "" && dynamic.Plan != nil {
			result.View.Title = dynamic.Plan.Title
		}
	}
	return result
}

func extractA2UIOps(body string) []string {
	body = strings.TrimSpace(body)
	if body == "" {
		return nil
	}
	if strings.HasPrefix(body, "[") {
		var raws []json.RawMessage
		if json.Unmarshal([]byte(body), &raws) == nil {
			out := make([]string, 0, len(raws))
			for _, raw := range raws {
				out = append(out, string(raw))
			}
			return out
		}
	}
	if isStandardA2UIOp(body) || looksLikeLegacyA2UIEvent(body) {
		return []string{body}
	}
	var out []string
	for _, line := range strings.Split(body, "\n") {
		trim := strings.TrimSpace(line)
		if trim == "" {
			continue
		}
		if isStandardA2UIOp(trim) || looksLikeLegacyA2UIEvent(trim) {
			out = append(out, trim)
		}
	}
	return out
}

func looksLikeLegacyA2UIEvent(line string) bool {
	if !strings.HasPrefix(strings.TrimSpace(line), "{") {
		return false
	}
	var probe struct {
		Type string `json:"type"`
	}
	if json.Unmarshal([]byte(line), &probe) != nil {
		return false
	}
	return probe.Type == "plan" || probe.Type == "section" || probe.Type == "final"
}

package orchestrator

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// RoomMessage represents a structured message for topic-aware context assembly.
type RoomMessage struct {
	ID          string
	Sender      string
	ReplyToID   string
	Content     string
	Attachments []string
	CreatedAt   time.Time
}

// TopicWindowOptions controls dynamic topic clustering and budget guardrails.
type TopicWindowOptions struct {
	MaxGap      time.Duration
	MaxRunes    int
	MinMessages int
}

// AssembleTopicWindow dynamically selects the coherent topic thread leading up
// to targetID instead of blindly truncating to a fixed N messages.
// It always preserves the full reply chain and stops at natural topic time gaps
// while respecting the rune budget guardrail.
func AssembleTopicWindow(messages []RoomMessage, targetID string, opts TopicWindowOptions) []RoomMessage {
	if len(messages) == 0 {
		return nil
	}
	if opts.MaxGap <= 0 {
		opts.MaxGap = 45 * time.Minute
	}
	if opts.MaxRunes <= 0 {
		opts.MaxRunes = 12000
	}
	if opts.MinMessages <= 0 {
		opts.MinMessages = 4
	}

	byID := make(map[string]int, len(messages))
	targetIdx := len(messages) - 1
	for i, m := range messages {
		byID[m.ID] = i
		if m.ID == targetID {
			targetIdx = i
		}
	}

	selected := make(map[int]bool)
	usedRunes := 0
	addIdx := func(idx int) bool {
		if idx < 0 || idx > targetIdx || selected[idx] {
			return true
		}
		cost := utf8.RuneCountInString(messages[idx].Content) + 64
		if usedRunes+cost > opts.MaxRunes && len(selected) > 0 {
			return false
		}
		selected[idx] = true
		usedRunes += cost
		return true
	}

	// 1. Always include the target message and trace its reply ancestry.
	cur := targetIdx
	for cur >= 0 {
		if !addIdx(cur) {
			break
		}
		replyID := messages[cur].ReplyToID
		if replyID == "" {
			break
		}
		parentIdx, ok := byID[replyID]
		if !ok || parentIdx >= cur {
			break
		}
		cur = parentIdx
	}

	// 2. Walk backward across contiguous discussion until a topic time gap or budget cap.
	lastTime := messages[targetIdx].CreatedAt
	for i := targetIdx - 1; i >= 0; i-- {
		gap := lastTime.Sub(messages[i].CreatedAt)
		if gap > opts.MaxGap && len(selected) >= opts.MinMessages && !selected[i] {
			break
		}
		if !addIdx(i) {
			break
		}
		lastTime = messages[i].CreatedAt
	}

	indices := make([]int, 0, len(selected))
	for idx := range selected {
		indices = append(indices, idx)
	}
	sort.Ints(indices)

	out := make([]RoomMessage, 0, len(indices))
	for _, idx := range indices {
		out = append(out, messages[idx])
	}
	return out
}

// FormatTopicContext renders a structured discussion transcript for LLM summarization.
func FormatTopicContext(roomTitle, projectTitle string, messages []RoomMessage, targetID string) string {
	var b strings.Builder
	if roomTitle != "" {
		fmt.Fprintf(&b, "来源会话：%s\n", roomTitle)
	}
	if projectTitle != "" {
		fmt.Fprintf(&b, "所属项目：%s\n", projectTitle)
	}
	b.WriteString("讨论上下文（按时间顺序）：\n")
	for _, m := range messages {
		tag := ""
		if m.ID == targetID {
			tag = " [★ 立项触发消息]"
		}
		sender := m.Sender
		if sender == "" {
			sender = "成员"
		}
		ts := ""
		if !m.CreatedAt.IsZero() {
			ts = m.CreatedAt.Format("01-02 15:04")
		}
		fmt.Fprintf(&b, "- [%s] %s%s: %s", ts, sender, tag, strings.TrimSpace(m.Content))
		if len(m.Attachments) > 0 {
			fmt.Fprintf(&b, "（附件：%s）", strings.Join(m.Attachments, ", "))
		}
		b.WriteByte('\n')
	}
	return b.String()
}

// ExtractQueryTerms builds multi-granularity query terms (2-4 char Han n-grams,
// Latin identifiers, issue numbers) so retrieval doesn't miss short Chinese concepts.
func ExtractQueryTerms(prompt string) []string {
	var terms []string
	seen := make(map[string]bool)
	add := func(term string) {
		term = strings.TrimSpace(strings.ToLower(term))
		if term == "" || seen[term] || len(terms) >= 64 {
			return
		}
		seen[term] = true
		terms = append(terms, term)
	}
	for _, word := range strings.FieldsFunc(strings.ToLower(prompt), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '_' && r != '-' && r != '#'
	}) {
		for len(word) > 0 {
			first, _ := utf8.DecodeRuneInString(word)
			han := unicode.Is(unicode.Han, first)
			end := strings.IndexFunc(word, func(r rune) bool { return unicode.Is(unicode.Han, r) != han })
			if end < 0 {
				end = len(word)
			}
			chunk := []rune(word[:end])
			if han {
				if len(chunk) == 2 {
					add(string(chunk))
				}
				for _, n := range []int{2, 3, 4} {
					for i := 0; i+n <= len(chunk) && len(terms) < 64; i++ {
						add(string(chunk[i : i+n]))
					}
				}
			} else if len(chunk) >= 2 && len(chunk) <= 80 {
				add(string(chunk))
			}
			word = word[end:]
		}
	}
	return terms
}

// ContextCandidate represents a retrievable item from rooms, issues, or projects.
type ContextCandidate struct {
	ID        string
	SourceKey string
	Scope     string
	Title     string
	Content   string
	UpdatedAt time.Time
	BaseScore float64
}

// RankContextCandidates applies recency decay and source-diversity balancing
// over raw retrieval candidates so one noisy room cannot drown out key tasks.
func RankContextCandidates(candidates []ContextCandidate, now time.Time, maxTotal, maxPerSource int) []ContextCandidate {
	if len(candidates) == 0 {
		return nil
	}
	if maxTotal <= 0 {
		maxTotal = 9
	}
	if maxPerSource <= 0 {
		maxPerSource = 3
	}
	type scored struct {
		item  ContextCandidate
		score float64
	}
	list := make([]scored, 0, len(candidates))
	for _, c := range candidates {
		ageDays := math.Max(0, now.Sub(c.UpdatedAt).Hours()/24.0)
		recencyBoost := 1.0 / (1.0 + ageDays/14.0)
		finalScore := c.BaseScore * (0.65 + 0.35*recencyBoost)
		list = append(list, scored{item: c, score: finalScore})
	}
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].score != list[j].score {
			return list[i].score > list[j].score
		}
		return list[i].item.UpdatedAt.After(list[j].item.UpdatedAt)
	})

	perSource := make(map[string]int)
	out := make([]ContextCandidate, 0, maxTotal)
	for _, entry := range list {
		key := entry.item.SourceKey
		if key != "" && perSource[key] >= maxPerSource {
			continue
		}
		if key != "" {
			perSource[key]++
		}
		out = append(out, entry.item)
		if len(out) >= maxTotal {
			break
		}
	}
	return out
}

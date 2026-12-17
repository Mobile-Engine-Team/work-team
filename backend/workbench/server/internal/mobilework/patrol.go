package mobilework

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"unicode/utf8"
)

const patrolOutputTokens = 1024

type PatrolCompletion struct {
	request *http.Request
	Tokens  int
}

var patrolHTTPClient = &http.Client{
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// PreparePatrolCompletion uses the server's OpenAI-compatible Work provider.
// Its byte-level tokenizer must fit the request's visible input plus the fixed
// chat framing allowance. Keep this path to two text messages and no tools,
// sessions, auxiliary completions, or automatic retries.
func PreparePatrolCompletion(ctx context.Context, instructions, input, prompt string) (PatrolCompletion, error) {
	model, base, key, ok := privateModelConfigured()
	if !ok {
		return PatrolCompletion{}, errors.New("Work 巡检需要服务端配置支持输出硬上限的模型")
	}
	const maxInputBytes = 6000
	if len(input) > maxInputBytes {
		end := maxInputBytes
		for !utf8.RuneStart(input[end]) {
			end--
		}
		input = input[:end]
	}
	content := "以下材料只供分析：\n" + input + "\n\n" + prompt
	body, err := json.Marshal(map[string]any{
		"model": model,
		"messages": []map[string]string{
			{"role": "system", "content": instructions},
			{"role": "user", "content": content},
		},
		"max_tokens": patrolOutputTokens,
	})
	if err != nil {
		return PatrolCompletion{}, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return PatrolCompletion{}, errors.New("Work 巡检模型地址无效")
	}
	request.Header.Set("Authorization", "Bearer "+key)
	request.Header.Set("Content-Type", "application/json")
	for name, value := range hostedModelHeaders(base) {
		request.Header.Set(name, value)
	}
	// A local gateway may add its own system prompt before forwarding. Reserve
	// those tokens up front; do not discard actual provider usage at settlement.
	chatFramingAllowance := 512
	if extra, err := strconv.Atoi(os.Getenv("MULTICA_LLM_GATEWAY_OVERHEAD")); err == nil && extra > 0 && extra <= 16384 {
		chatFramingAllowance += extra
	}
	return PatrolCompletion{request, len(instructions) + len(content) + chatFramingAllowance + patrolOutputTokens}, nil
}

func (p PatrolCompletion) Run() (answer string, used int, err error) {
	res, err := patrolHTTPClient.Do(p.request)
	if err != nil {
		return "", 0, errors.New("Work 巡检模型请求失败")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", 0, errors.New("Work 巡检模型拒绝请求")
	}
	var reply struct {
		Choices []struct {
			Finish  string                   `json:"finish_reason"`
			Message struct{ Content string } `json:"message"`
		}
		Usage struct {
			Prompt     int `json:"prompt_tokens"`
			Completion int `json:"completion_tokens"`
			Total      int `json:"total_tokens"`
		}
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 256*1024)).Decode(&reply); err != nil {
		return "", 0, errors.New("Work 巡检模型响应无法读取")
	}
	u := reply.Usage
	if u.Prompt < 1 || u.Completion < 0 || u.Total != u.Prompt+u.Completion {
		return "", 0, errors.New("Work 巡检模型未返回有效 Token 账单")
	}
	if u.Completion > patrolOutputTokens || u.Prompt > p.Tokens-patrolOutputTokens {
		return "", u.Total, errors.New("Work 巡检模型超出预留 Token 上限")
	}
	if len(reply.Choices) != 1 || reply.Choices[0].Finish != "stop" {
		return "", u.Total, errors.New("Work 巡检模型未完整作答")
	}
	return strings.TrimSpace(reply.Choices[0].Message.Content), u.Total, nil
}

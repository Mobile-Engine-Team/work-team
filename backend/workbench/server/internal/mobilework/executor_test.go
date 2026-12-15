package mobilework

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func configureMobileWorkTest(t *testing.T, binary, url string) {
	t.Helper()
	t.Setenv("WORKBENCH_WORK_MC_PATH", binary)
	t.Setenv("WORKBENCH_WORK_USE_PRIVATE_MODEL", "1")
	t.Setenv("MULTICA_LLM_DEFAULT_MODEL", "test-work-model")
	t.Setenv("MULTICA_LLM_BASE_URL", url)
	t.Setenv("MULTICA_LLM_API_KEY", "local-test-only")
}

func TestOpenWorkDirReusesSession(t *testing.T) {
	root := t.TempDir()
	t.Setenv("WORKBENCH_WORK_SESSIONS", root)
	first, cleanup, err := openWorkDir("conv-abc")
	if err != nil {
		t.Fatal(err)
	}
	cleanup()
	marker := filepath.Join(first, "session", "keep.txt")
	if err := os.WriteFile(marker, []byte("alive"), 0600); err != nil {
		t.Fatal(err)
	}
	second, cleanup, err := openWorkDir("conv-abc")
	if err != nil {
		t.Fatal(err)
	}
	cleanup()
	if first != second {
		t.Fatalf("dirs differ: %q vs %q", first, second)
	}
	raw, err := os.ReadFile(marker)
	if err != nil || string(raw) != "alive" {
		t.Fatalf("session file missing: %v %q", err, raw)
	}
	ephemeral, cleanup, err := openWorkDir("")
	if err != nil {
		t.Fatal(err)
	}
	cleanup()
	if _, err := os.Stat(ephemeral); !os.IsNotExist(err) {
		t.Fatalf("ephemeral dir should be removed, err=%v", err)
	}
}

// This test executable doubles as the recording MC on every host, including
// Windows where CreateProcess cannot execute a POSIX shebang fixture.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "run" {
		cwd, err := os.Getwd()
		if err != nil {
			os.Exit(2)
		}
		home := os.Getenv("HOME")
		config := os.Getenv("MOBILE_CODER_CONFIG")
		raw, err := os.ReadFile(config)
		if err != nil {
			os.Exit(3)
		}
		info, err := os.Stat(config)
		if err != nil || (runtime.GOOS != "windows" && info.Mode().Perm() != 0600) {
			os.Exit(4)
		}
		model := os.Args[len(os.Args)-1]
		reply := "**测试回复**"
		if model == "workbench/agent-chosen" {
			reply = "**覆盖模型**"
		} else if model != "workbench/test-work-model" {
			os.Exit(5)
		}
		prompt, _ := io.ReadAll(os.Stdin)
		if !slices.Equal(os.Args[1:], []string{"run", "--format", "json", "--yolo", "--agent", "work", "--title", "Work", "--dir", cwd, "--model", model}) || filepath.Clean(cwd) != filepath.Join(home, "session") || !strings.Contains(string(prompt), "当前问题：") || !strings.Contains(string(raw), `"permission":{"*":"deny"}`) || !strings.Contains(string(raw), `"memory":{"auto_dream":false,"auto_extract":false,"auto_recall":false,"session_memory":false}`) {
			os.Exit(6)
		}
		for _, name := range []string{"MULTICA_LLM_API_KEY", "MOBILE_CODER_TEST_INHERITED"} {
			if _, ok := os.LookupEnv(name); ok {
				os.Exit(7)
			}
		}
		if strings.Contains(string(prompt), "验证托管运行目录") {
			for key, part := range map[string]string{
				"XDG_CONFIG_HOME": "config", "XDG_DATA_HOME": "data",
				"XDG_STATE_HOME": "state", "XDG_CACHE_HOME": "cache",
			} {
				if os.Getenv(key) != filepath.Join(home, part) {
					os.Exit(8)
				}
			}
			reply = home
		}
		turn, _ := json.Marshal(Turn{Kind: "chat", Markdown: reply})
		json.NewEncoder(os.Stdout).Encode(map[string]any{"type": "text", "sessionID": "test", "part": map[string]string{"text": string(turn)}})
		fmt.Println(`{"type":"step_finish","part":{"reason":"stop"}}`)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestMobileWorkUsesManagedMC(t *testing.T) {
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	configureMobileWorkTest(t, binary, "http://127.0.0.1:1")
	t.Setenv("MOBILE_CODER_TEST_INHERITED", "private-test-value")
	for _, tc := range []struct{ model, reply string }{{"", "**测试回复**"}, {"agent-chosen", "**覆盖模型**"}} {
		turn, err := Conversation(context.Background(), "本地测试材料", "测试问题", tc.model)
		if err != nil || turn.Kind != "chat" || turn.Markdown != tc.reply {
			t.Fatalf("turn=%+v err=%v", turn, err)
		}
	}
	t.Setenv("WORKBENCH_WORK_MC_PATH", filepath.Join(t.TempDir(), "missing-cli"))
	if _, err := Model(); err == nil {
		t.Fatal("missing CLI should not be accepted")
	}
}

func TestBoardAnswerRemainsReadonly(t *testing.T) {
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	configureMobileWorkTest(t, binary, "http://127.0.0.1:1")
	t.Setenv("MOBILE_CODER_TEST_INHERITED", "private-test-value")
	answer, err := BoardAnswer(context.Background(), "只读看板", "本地测试材料", "测试问题", "")
	if err != nil || !strings.Contains(answer, "测试回复") {
		t.Fatalf("readonly board execution: %q %v", answer, err)
	}
}

func TestHostedRunKeepsWorkAndModelStateOffHostHome(t *testing.T) {
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	configureMobileWorkTest(t, binary, "http://127.0.0.1:1")
	t.Setenv("WORKBENCH_WORK_USE_PRIVATE_MODEL", "0")
	home := t.TempDir()
	t.Setenv("WORKBENCH_PRODUCT_HOME", home)
	config := filepath.Join(home, ".config", "mobile-coder")
	if err := os.MkdirAll(config, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(config, "mobile-coder.json"), []byte(`{"model":"host/private"}`), 0600); err != nil {
		t.Fatal(err)
	}
	sessions := t.TempDir()
	t.Setenv("WORKBENCH_WORK_SESSIONS", sessions)
	ctx := WithHostedRun(WithWorkDir(WithSessionKey(context.Background(), "hosted-conversation"), t.TempDir()))
	var previous string
	for range 2 {
		turn, err := Conversation(ctx, "团队材料", "验证托管运行目录", "")
		if err != nil {
			t.Fatal(err)
		}
		dir := turn.Markdown
		if dir == previous || !filepath.IsAbs(dir) {
			t.Fatalf("expected a fresh temporary directory, got %q", dir)
		}
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Fatalf("expected removed execution directory, err=%v", err)
		}
		previous = dir
	}
	if entries, err := os.ReadDir(sessions); err != nil || len(entries) != 0 {
		t.Fatalf("expected no durable session directories, got %v, %v", entries, err)
	}
	t.Setenv("MULTICA_LLM_API_KEY", "")
	if _, err := Conversation(ctx, "团队材料", "验证托管运行目录", ""); err == nil {
		t.Fatal("host model must not be used without the service model")
	}
}

func TestStripJSONCKeepsURLSchemes(t *testing.T) {
	raw := []byte(`{
  // product default
  "$schema": "https://placeholder.mobile-coder/config.json",
  "model": "jiutian-moma/deepseek/deepseek-v4-flash" /* keep */
}`)
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(stripJSONC(raw), &doc); err != nil {
		t.Fatal(err)
	}
	var model, schema string
	if json.Unmarshal(doc["model"], &model) != nil || model != "jiutian-moma/deepseek/deepseek-v4-flash" {
		t.Fatalf("model=%q", model)
	}
	if json.Unmarshal(doc["$schema"], &schema) != nil || schema != "https://placeholder.mobile-coder/config.json" {
		t.Fatalf("schema=%q", schema)
	}
}

func TestMobileWorkDefaultsToMobileCoderModel(t *testing.T) {
	home := t.TempDir()
	configDir := filepath.Join(home, ".config", "mobile-coder")
	if err := os.MkdirAll(configDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(configDir, "mobile-coder.jsonc"), []byte(`{
  // product default
  "$schema": "https://placeholder.mobile-coder/config.json",
  "model": "jiutian-moma/deepseek/deepseek-v4-flash",
  "memory": { "model": "ignore-me" }
}`), 0600); err != nil {
		t.Fatal(err)
	}
	// No inline provider block → keep the remembered default (auth-backed).
	binary := filepath.Join(t.TempDir(), "mc")
	if err := os.WriteFile(binary, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WORKBENCH_WORK_MC_PATH", binary)
	t.Setenv("WORKBENCH_PRODUCT_HOME", home)
	t.Setenv("WORKBENCH_WORK_USE_PRIVATE_MODEL", "")
	t.Setenv("MULTICA_LLM_DEFAULT_MODEL", "deepseek-flash")
	t.Setenv("MULTICA_LLM_BASE_URL", "https://api.deepseek.com")
	t.Setenv("MULTICA_LLM_API_KEY", "private-should-not-win")
	got, err := Model()
	if err != nil || got != "jiutian-moma/deepseek/deepseek-v4-flash" {
		t.Fatalf("got %q err=%v", got, err)
	}
	override, err := ResolveModel("openai/gpt-test")
	if err != nil || override != "openai/gpt-test" {
		t.Fatalf("override=%q err=%v", override, err)
	}
}

func TestMobileWorkPrefersConfiguredProvider(t *testing.T) {
	home := t.TempDir()
	configDir := filepath.Join(home, ".config", "mobile-coder")
	if err := os.MkdirAll(configDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(configDir, "mobile-coder.jsonc"), []byte(`{
  "model": "jiutian-moma/deepseek/deepseek-v4-flash",
  "provider": {"joinai": {"models": {"glm-local": {"name": "glm-local"}}}}
}`), 0600); err != nil {
		t.Fatal(err)
	}
	binary := filepath.Join(t.TempDir(), "mc")
	if err := os.WriteFile(binary, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WORKBENCH_WORK_MC_PATH", binary)
	t.Setenv("WORKBENCH_PRODUCT_HOME", home)
	t.Setenv("WORKBENCH_WORK_USE_PRIVATE_MODEL", "")
	got, err := Model()
	if err != nil || got != "joinai/glm-local" {
		t.Fatalf("got %q err=%v", got, err)
	}
}

// Opt-in contract test: uses the real Mobile Coder binary with a loopback model
// endpoint, so the test needs no external provider credentials or network.
func TestMobileWorkNativeCLI(t *testing.T) {
	binary := os.Getenv("WORKBENCH_TEST_MC_BINARY")
	if binary == "" {
		t.Skip("set WORKBENCH_TEST_MC_BINARY to test the native Mobile Coder CLI")
	}
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer local-test-only" {
			t.Errorf("unexpected model request: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if tools, ok := body["tools"].([]any); ok && len(tools) != 0 {
			t.Errorf("managed Work advertised tools: %v", toolNames(tools))
		}
		messages, _ := json.Marshal(body["messages"])
		answer := `{"kind":"chat","markdown":"**回路验证**"}`
		if strings.Contains(string(messages), "读取协作空间的真实任务") || strings.Contains(string(messages), "生成数据看板") {
			answer = `{"kind":"work","markdown":""}`
		}
		if !strings.Contains(string(messages), "MobileWork 的默认助手 Work") {
			t.Error("Work instructions did not reach the model (unexpected auxiliary request)")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, chunk := range []string{
			`{"index":0,"delta":{"role":"assistant"}}`,
			fmt.Sprintf(`{"index":0,"delta":{"content":%q}}`, answer),
			`{"index":0,"delta":{},"finish_reason":"stop"}`,
		} {
			fmt.Fprintf(w, "data: {\"id\":\"chatcmpl-test\",\"object\":\"chat.completion.chunk\",\"model\":\"test-work-model\",\"created\":1,\"choices\":[%s]}\n\n", chunk)
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer server.Close()
	configureMobileWorkTest(t, binary, server.URL+"/v1")
	// Compatibility router: boards/coding map to work; chat stays chat. Personal
	// workbench no longer uses this router for the main path.
	for _, tc := range []struct{ prompt, kind string }{{"请记住我喜欢简洁的回复", "chat"}, {"读取协作空间的真实任务", "work"}, {"生成数据看板", "work"}} {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		turn, err := Conversation(ctx, "用户的个人偏好：简洁", tc.prompt, "")
		cancel()
		if err != nil || turn.Kind != tc.kind {
			t.Fatalf("turn=%+v err=%v", turn, err)
		}
	}
	if got := calls.Load(); got != 3 {
		t.Errorf("got %d model calls; want one per Work turn", got)
	}
}

func toolNames(tools []any) []string {
	var names []string
	for _, raw := range tools {
		if tool, ok := raw.(map[string]any); ok {
			if fn, ok := tool["function"].(map[string]any); ok {
				names = append(names, fmt.Sprint(fn["name"]))
			}
		}
	}
	return names
}

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/mobilework"
	"github.com/multica-ai/multica/server/internal/remoteassistant"
)

type persistedCreds struct {
	ServerURL       string `json:"server_url"`
	WorkspaceID     string `json:"workspace_id"`
	NodeID          string `json:"node_id"`
	EnrollmentToken string `json:"enrollment_token"`
	Scope           string `json:"scope"`
	InstanceName    string `json:"instance_name"`
	MaxConcurrency  int    `json:"max_concurrency"`
}

type modelConfig struct {
	URL   string `json:"url"`
	Model string `json:"model"`
}

type runner struct {
	serverURL string
	creds     persistedCreds
	instance  string
	workDir   string
	mcPath    string
	cliPath   string
	harnesses []string
	model     *modelConfig
	modelKey  string
	http      *http.Client
	modelHTTP *http.Client
}

func isLocalHTTPHost(host string) bool {
	switch strings.ToLower(strings.TrimSpace(host)) {
	case "localhost", "127.0.0.1", "::1", "host.docker.internal":
		return true
	default:
		return false
	}
}

func validateEndpoint(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.User != nil || u.Host == "" ||
		(u.Scheme != "https" && !(u.Scheme == "http" && isLocalHTTPHost(u.Hostname()))) ||
		u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New("SERVER_URL 必须是 HTTPS 或本机回环 HTTP 地址")
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func findBinary(envKey string, candidates ...string) string {
	if v := strings.TrimSpace(os.Getenv(envKey)); v != "" {
		if _, err := os.Stat(v); err == nil {
			return v
		}
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		for _, name := range candidates {
			p := filepath.Join(dir, name)
			if info, statErr := os.Stat(p); statErr == nil && !info.IsDir() {
				return p
			}
		}
	}
	for _, name := range candidates {
		if p, err := exec.LookPath(name); err == nil {
			return p
		}
	}
	return ""
}

func discoverHarnesses(mcPath string) []string {
	var found []string
	if mcPath != "" {
		found = append(found, "mobilework")
	}
	for _, item := range []struct{ name, bin string }{
		{"claude", "claude"},
		{"codex", "codex"},
	} {
		if _, err := exec.LookPath(item.bin); err == nil {
			found = append(found, item.name)
		}
	}
	found = append(found, "chat-completions")
	return found
}

func defaultWorkDir() string {
	if v := strings.TrimSpace(os.Getenv("WORK_DIR")); v != "" {
		return v
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return filepath.Join(os.TempDir(), "workteam-runner")
	}
	return filepath.Join(home, ".workteam-runner")
}

func loadPersisted(path string) (persistedCreds, bool) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return persistedCreds{}, false
	}
	var c persistedCreds
	if json.Unmarshal(raw, &c) != nil || c.NodeID == "" || c.WorkspaceID == "" || c.EnrollmentToken == "" {
		return persistedCreds{}, false
	}
	return c, true
}

func savePersisted(path string, c persistedCreds) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func pairInteractively(ctx context.Context, client *http.Client, serverURL, name string, maxConc int, harnesses []string, modelName string) (persistedCreds, error) {
	host, _ := os.Hostname()
	initBody, _ := json.Marshal(map[string]any{
		"instance_name":   name,
		"max_concurrency": maxConc,
		"capabilities": map[string]any{
			"harness":   "unified",
			"harnesses": harnesses,
			"model":     modelName,
			"hostname":  host,
			"os":        runtime.GOOS + "/" + runtime.GOARCH,
		},
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, serverURL+"/api/runner-pairing/init", bytes.NewReader(initBody))
	if err != nil {
		return persistedCreds{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return persistedCreds{}, fmt.Errorf("连接服务端配对接口失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		return persistedCreds{}, fmt.Errorf("初始化配对失败: HTTP %d", resp.StatusCode)
	}
	var initRes struct {
		PairID      string `json:"pair_id"`
		PairCode    string `json:"pair_code"`
		PairSecret  string `json:"pair_secret"`
		PairAddress string `json:"pair_address"`
		ExpiresAt   string `json:"expires_at"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&initRes); err != nil {
		return persistedCreds{}, err
	}

	fmt.Println("============================================================")
	fmt.Println("  WorkTeam Runner 已就绪，请在客户端「接入新机器」粘贴：")
	fmt.Printf("  配对地址: %s\n", initRes.PairAddress)
	fmt.Printf("  配对码  : %s\n", initRes.PairCode)
	fmt.Printf("  已扫描执行器: %v\n", harnesses)
	fmt.Printf("  有效至  : %s\n", initRes.ExpiresAt)
	fmt.Println("============================================================")

	pollBody, _ := json.Marshal(map[string]string{"pair_secret": initRes.PairSecret})
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return persistedCreds{}, ctx.Err()
		case <-ticker.C:
			preq, err := http.NewRequestWithContext(ctx, http.MethodPost, serverURL+"/api/runner-pairing/"+initRes.PairID+"/poll", bytes.NewReader(pollBody))
			if err != nil {
				return persistedCreds{}, err
			}
			preq.Header.Set("Content-Type", "application/json")
			presp, err := client.Do(preq)
			if err != nil {
				continue
			}
			var pollRes struct {
				Status      string         `json:"status"`
				Credentials persistedCreds `json:"credentials"`
			}
			decodeErr := json.NewDecoder(presp.Body).Decode(&pollRes)
			presp.Body.Close()
			if presp.StatusCode == http.StatusNotFound {
				return persistedCreds{}, errors.New("配对码已过期，请重新启动 workteam-runner")
			}
			if decodeErr == nil && pollRes.Status == "claimed" {
				pollRes.Credentials.ServerURL = serverURL
				return pollRes.Credentials, nil
			}
		}
	}
}

func (r *runner) nodeURL(suffix string) string {
	return r.serverURL + "/api/remote-assistant-nodes/" + r.creds.WorkspaceID + "/" + r.creds.NodeID + suffix
}

func (r *runner) postNode(ctx context.Context, suffix string, body any, out any) error {
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.nodeURL(suffix), bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+r.creds.EnrollmentToken)
	req.Header.Set("X-Remote-Assistant-Instance", r.instance)
	resp, err := r.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	if out != nil {
		return json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(out)
	}
	return nil
}

// prepareRunSandbox creates an isolated per-task directory containing all
// built-in WorkTeam skills plus dynamic team skills pushed with the task.
func (r *runner) prepareRunSandbox(task remoteassistant.Task) (string, error) {
	runsRoot := filepath.Join(r.workDir, "runs")
	if err := os.MkdirAll(runsRoot, 0o700); err != nil {
		return "", err
	}
	runDir, err := os.MkdirTemp(runsRoot, "task-"+task.ID+"-*")
	if err != nil {
		return "", err
	}
	skillsDir := filepath.Join(runDir, ".skills")
	if err := mobilework.ExportBuiltinSkills(skillsDir); err != nil {
		_ = os.RemoveAll(runDir)
		return "", err
	}
	for _, s := range task.Skills {
		safeName := strings.NewReplacer("/", "_", "\\", "_", "..", "_").Replace(strings.TrimSpace(s.Name))
		if safeName == "" {
			continue
		}
		dir := filepath.Join(skillsDir, safeName)
		_ = os.MkdirAll(dir, 0o755)
		_ = os.WriteFile(filepath.Join(dir, "SKILL.md"), []byte(s.Content), 0o644)
	}
	return runDir, nil
}

func (r *runner) runWithMobileCoder(ctx context.Context, runDir string, task remoteassistant.Task) (string, error) {
	prompt := strings.TrimSpace(task.Instructions)
	if strings.TrimSpace(task.Input) != "" {
		if prompt != "" {
			prompt += "\n\n"
		}
		prompt += strings.TrimSpace(task.Input)
	}
	cmd := exec.CommandContext(ctx, r.mcPath, "run", prompt)
	cmd.Dir = runDir

	env := append([]string{}, os.Environ()...)
	// Inject the per-task short-lived token (bound to the triggering user's
	// permissions for team assistants, or member scope for personal agents).
	if task.APIToken != "" {
		env = append(env,
			"MULTICA_API_TOKEN="+task.APIToken,
			"MULTICA_API_URL="+r.serverURL,
			"MULTICA_WORKSPACE_ID="+task.WorkspaceID,
			"WORKBENCH_API="+r.serverURL,
		)
	}
	if r.cliPath != "" {
		env = append(env, "WORKBENCH_WORKTEAM_PATH="+r.cliPath)
		cliDir := filepath.Dir(r.cliPath)
		env = append(env, "PATH="+cliDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	}
	env = append(env, "WORKBENCH_SKILLS_DIR="+filepath.Join(runDir, ".skills"))
	cmd.Env = env

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		errText := strings.TrimSpace(stderr.String())
		if errText == "" {
			errText = err.Error()
		}
		return "", fmt.Errorf("Mobile Coder 执行失败: %s", errText)
	}
	return strings.TrimSpace(stdout.String()), nil
}

func (r *runner) runWithCloudTeamModel(ctx context.Context, task remoteassistant.Task) (string, error) {
	payload, _ := json.Marshal(map[string]string{
		"system": task.Instructions,
		"input":  "",
		"prompt": task.Input,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.serverURL+"/api/workbench/run-team-model/chat", bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+task.APIToken)
	req.Header.Set("X-Workspace-ID", task.WorkspaceID)
	req.Header.Set("X-Agent-ID", task.AgentID)
	req.Header.Set("X-Task-ID", task.ID)
	resp, err := r.modelHTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("云端能力库模型调用失败: HTTP %d", resp.StatusCode)
	}
	var out struct {
		Content string `json:"content"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&out); err != nil {
		return "", err
	}
	return strings.TrimSpace(out.Content), nil
}

func (r *runner) runTask(ctx context.Context, task remoteassistant.Task) (string, error) {
	runDir, err := r.prepareRunSandbox(task)
	if err != nil {
		return "", fmt.Errorf("准备隔离运行环境失败: %w", err)
	}
	defer os.RemoveAll(runDir)

	// 1. Prefer Mobile Coder (mc) with full built-in + team skills and scoped workteam CLI.
	if r.mcPath != "" {
		return r.runWithMobileCoder(ctx, runDir, task)
	}
	// 2. Cloud-proxied workspace catalog model via task_token (no keys on runner).
	if strings.HasPrefix(task.Model, "team-model:") && task.APIToken != "" {
		return r.runWithCloudTeamModel(ctx, task)
	}
	// 3. Fallback to local OpenAI-compatible MODEL_CONFIG.
	if r.model != nil {
		payload, _ := json.Marshal(map[string]any{
			"model": r.model.Model,
			"messages": []map[string]string{
				{"role": "system", "content": task.Instructions},
				{"role": "user", "content": task.Input},
			},
		})
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.model.URL, bytes.NewReader(payload))
		if err != nil {
			return "", err
		}
		req.Header.Set("Content-Type", "application/json")
		if r.modelKey != "" {
			req.Header.Set("Authorization", "Bearer "+r.modelKey)
		}
		resp, err := r.modelHTTP.Do(req)
		if err != nil {
			return "", err
		}
		defer resp.Body.Close()
		var out struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
		}
		if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&out); err != nil || len(out.Choices) == 0 {
			return "", errors.New("本地模型未返回有效内容")
		}
		return strings.TrimSpace(out.Choices[0].Message.Content), nil
	}
	return "", errors.New("当前机器未检测到 Mobile Coder (mc)，也未绑定团队模型或本地 MODEL_CONFIG")
}

func main() {
	serverFlag := flag.String("server", strings.TrimSpace(os.Getenv("SERVER_URL")), "WorkTeam API 地址（如 http://127.0.0.1:8080 或 https://...）")
	nameFlag := flag.String("name", strings.TrimSpace(os.Getenv("INSTANCE_NAME")), "运行时名称")
	workDirFlag := flag.String("dir", defaultWorkDir(), "工作目录与凭证保存路径")
	concFlag := flag.Int("concurrency", 4, "最大并发任务数")
	resetFlag := flag.Bool("reset", false, "忽略本地凭证并重新发起配对")
	flag.Parse()

	serverRaw := *serverFlag
	if serverRaw == "" {
		serverRaw = "http://127.0.0.1:8080"
	}
	serverURL, err := validateEndpoint(serverRaw)
	if err != nil {
		log.Fatal(err)
	}
	if v := strings.TrimSpace(os.Getenv("MAX_CONCURRENCY")); v != "" {
		if n, convErr := strconv.Atoi(v); convErr == nil && n >= 1 && n <= 50 {
			*concFlag = n
		}
	}
	name := *nameFlag
	if name == "" {
		if host, hErr := os.Hostname(); hErr == nil && host != "" {
			name = host
		} else {
			name = "workteam-runner"
		}
	}

	// Pre-extract built-in skills into the runner directory on startup.
	_ = mobilework.ExportBuiltinSkills(filepath.Join(*workDirFlag, "builtin-skills"))

	mcPath := findBinary("WORKBENCH_WORK_MC_PATH", "mc", "mobile-coder")
	cliPath := findBinary("WORKBENCH_WORKTEAM_PATH", "workteam", "multica")
	harnesses := discoverHarnesses(mcPath)

	denyRedirect := func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
	httpClient := &http.Client{Timeout: 25 * time.Second, CheckRedirect: denyRedirect}
	modelHTTP := &http.Client{Timeout: 10 * time.Minute, CheckRedirect: denyRedirect}

	var mcfg *modelConfig
	if cfgPath := strings.TrimSpace(os.Getenv("MODEL_CONFIG")); cfgPath != "" {
		if !filepath.IsAbs(cfgPath) {
			cfgPath = filepath.Join(*workDirFlag, cfgPath)
		}
		if raw, rErr := os.ReadFile(cfgPath); rErr == nil {
			var parsed modelConfig
			if json.Unmarshal(raw, &parsed) == nil && parsed.URL != "" && parsed.Model != "" {
				mcfg = &parsed
			}
		}
	}
	modelName := ""
	if mcfg != nil {
		modelName = mcfg.Model
	}

	credsFile := filepath.Join(*workDirFlag, "node.json")
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	var creds persistedCreds
	if !*resetFlag {
		if envTok := strings.TrimSpace(os.Getenv("ENROLLMENT_TOKEN")); envTok != "" && os.Getenv("WORKSPACE_ID") != "" && os.Getenv("NODE_ID") != "" {
			creds = persistedCreds{
				ServerURL:       serverURL,
				WorkspaceID:     strings.TrimSpace(os.Getenv("WORKSPACE_ID")),
				NodeID:          strings.TrimSpace(os.Getenv("NODE_ID")),
				EnrollmentToken: envTok,
				InstanceName:    name,
				MaxConcurrency:  *concFlag,
			}
		} else if loaded, ok := loadPersisted(credsFile); ok {
			creds = loaded
			if creds.ServerURL != "" {
				serverURL = creds.ServerURL
			}
		}
	}

	if creds.EnrollmentToken == "" {
		paired, pErr := pairInteractively(ctx, httpClient, serverURL, name, *concFlag, harnesses, modelName)
		if pErr != nil {
			log.Fatal(pErr)
		}
		if err := savePersisted(credsFile, paired); err != nil {
			log.Printf("警告：无法持久化凭证到 %s: %v", credsFile, err)
		}
		creds = paired
		log.Printf("配对成功！节点 %s（作用域：%s）已接入工作区 %s", creds.NodeID, creds.Scope, creds.WorkspaceID)
	}

	r := &runner{
		serverURL: serverURL,
		creds:     creds,
		instance:  uuid.NewString(),
		workDir:   *workDirFlag,
		mcPath:    mcPath,
		cliPath:   cliPath,
		harnesses: harnesses,
		model:     mcfg,
		modelKey:  strings.TrimSpace(os.Getenv("MODEL_API_KEY")),
		http:      httpClient,
		modelHTTP: modelHTTP,
	}

	hbReq := remoteassistant.Capabilities{
		Harness:   "unified",
		Harnesses: harnesses,
		Model:     modelName,
	}
	if err := r.postNode(ctx, "/heartbeat", hbReq, nil); err != nil {
		log.Printf("首次心跳失败（将在后台重试）: %v", err)
	} else {
		log.Printf("WorkTeam Runner 已上线：node=%s mc=%q cli=%q harnesses=%v", r.creds.NodeID, r.mcPath, r.cliPath, r.harnesses)
	}

	sem := make(chan struct{}, max(1, r.creds.MaxConcurrency))
	var wg sync.WaitGroup
	hbTicker := time.NewTicker(remoteassistant.HeartbeatInterval)
	pollTicker := time.NewTicker(2 * time.Second)
	defer hbTicker.Stop()
	defer pollTicker.Stop()

	for {
		select {
		case <-ctx.Done():
			wg.Wait()
			shutdown, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			_ = r.postNode(shutdown, "/disconnect", struct{}{}, nil)
			cancel()
			return
		case <-hbTicker.C:
			_ = r.postNode(ctx, "/heartbeat", hbReq, nil)
		case <-pollTicker.C:
			select {
			case sem <- struct{}{}:
			default:
				continue
			}
			var claimRes struct {
				Task *remoteassistant.Task `json:"task"`
			}
			err := r.postNode(ctx, "/claim", map[string]string{}, &claimRes)
			if err != nil || claimRes.Task == nil {
				<-sem
				continue
			}
			task := *claimRes.Task
			wg.Add(1)
			go func() {
				defer wg.Done()
				defer func() { <-sem }()
				if startErr := r.postNode(ctx, "/tasks/"+task.ID+"/start", map[string]string{
					"runtime_id":    r.creds.NodeID,
					"dispatched_at": task.DispatchedAt,
				}, nil); startErr != nil {
					log.Printf("任务 %s 启动确认失败: %v", task.ID, startErr)
					return
				}
				out, runErr := r.runTask(ctx, task)
				res := remoteassistant.Result{DispatchedAt: task.DispatchedAt, Output: out}
				if runErr != nil {
					log.Printf("任务 %s 执行失败: %v", task.ID, runErr)
					res.Error = runErr.Error()
				}
				if resErr := r.postNode(ctx, "/tasks/"+task.ID+"/result", res, nil); resErr != nil {
					log.Printf("任务 %s 回传结果失败: %v", task.ID, resErr)
				}
			}()
		}
	}
}

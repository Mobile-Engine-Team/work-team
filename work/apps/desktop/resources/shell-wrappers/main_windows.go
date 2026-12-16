//go:build windows

package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

// drainWindow bounds how long the wrapper keeps copying child output after the
// child itself has exited. Grandchildren started via Start-Process keep the
// child-side pipe write ends open, so stdout/stderr may never reach EOF; the
// wrapper must still exit promptly once the script is done.
const drainWindow = 500 * time.Millisecond

func main() {
	kind := wrapperKind(os.Args[0])
	realShell, err := resolveRealShell(kind)
	if err != nil {
		fmt.Fprintf(os.Stderr, "mobilework powershell-utf8 wrapper: %v\n", err)
		os.Exit(1)
	}

	// 语法错误发生在 -Command 前缀执行前，其他入口也可能不经过前缀。
	// 在解释器启动前设置共享控制台；没有控制台时由 -Command 前缀设置管道编码。
	setConsoleUTF8()
	args := rewriteArgs(os.Args[1:])
	cmd := exec.Command(realShell, args...)
	cmd.Env = withPythonUTF8(shellEnvironment(realShell, os.Environ()))
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}

	// The engine's shell tool only treats a command as finished after the child
	// exits AND its stdout/stderr pipes reach EOF. Forwarding our own inherited
	// handles lets grandchildren started with
	// Start-Process -RedirectStandardOutput keep the engine's write ends open
	// forever, hanging the tool on any background process that outlives the
	// script. Shuttle stdio through fresh pipes instead: the child (and any
	// grandchild) can only ever hold the fresh pipe ends, so the engine's
	// handles reach EOF as soon as this wrapper exits — right after the script.
	stdinR, stdinW, err := os.Pipe()
	if err != nil {
		fatalStart(realShell, err)
	}
	stdoutR, stdoutW, err := os.Pipe()
	if err != nil {
		fatalStart(realShell, err)
	}
	stderrR, stderrW, err := os.Pipe()
	if err != nil {
		fatalStart(realShell, err)
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = stdinR, stdoutW, stderrW

	if err := cmd.Start(); err != nil {
		fatalStart(realShell, err)
	}
	// Drop the ends owned by the child so EOF propagation only depends on the
	// child and its own descendants.
	stdinR.Close()
	stdoutW.Close()
	stderrW.Close()

	var copies sync.WaitGroup
	copies.Add(2)
	go func() {
		defer copies.Done()
		_, _ = io.Copy(os.Stdout, stdoutR)
	}()
	go func() {
		defer copies.Done()
		_, _ = io.Copy(os.Stderr, stderrR)
	}()

	// The engine spawns the tool with stdin ignored; a non-terminal stdin
	// (pipe/file) is still forwarded for manual invocations. Terminal stdin
	// cannot be drained safely, so the child simply sees EOF.
	if fi, err := os.Stdin.Stat(); err == nil && fi.Mode()&os.ModeCharDevice == 0 {
		copies.Add(1)
		go func() {
			defer copies.Done()
			_, _ = io.Copy(stdinW, os.Stdin)
			stdinW.Close()
		}()
	} else {
		stdinW.Close()
	}

	waitErr := cmd.Wait()

	// Trailing child output may still sit in the pipes; give the copy
	// goroutines a brief drain window, then exit regardless of whether
	// long-lived grandchildren have released the write ends.
	done := make(chan struct{})
	go func() {
		copies.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(drainWindow):
	}

	exitCode := 0
	if waitErr != nil {
		if exitErr, ok := waitErr.(*exec.ExitError); ok {
			exitCode = exitErr.ExitCode()
		} else {
			fmt.Fprintf(os.Stderr, "mobilework powershell-utf8 wrapper: failed to wait %s: %v\n", realShell, waitErr)
			exitCode = 1
		}
	}
	os.Exit(exitCode)
}

func setConsoleUTF8() {
	kernel32 := syscall.NewLazyDLL("kernel32.dll")
	for _, name := range []string{"SetConsoleOutputCP", "SetConsoleCP"} {
		if proc := kernel32.NewProc(name); proc.Find() == nil {
			proc.Call(uintptr(utf8CodePage))
		}
	}
}

func fatalStart(realShell string, err error) {
	fmt.Fprintf(os.Stderr, "mobilework powershell-utf8 wrapper: failed to run %s: %v\n", realShell, err)
	os.Exit(1)
}

func resolveRealShell(kind string) (string, error) {
	self, _ := os.Executable()
	selfDir := filepath.Clean(filepath.Dir(self))

	if kind == "pwsh" {
		if path, err := lookPathSkipping(selfDir, "pwsh.exe", "pwsh"); err == nil {
			return path, nil
		}
		kind = "powershell"
	}

	root := os.Getenv("SystemRoot")
	if root == "" {
		root = `C:\Windows`
	}
	candidate := filepath.Join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	if _, err := os.Stat(candidate); err != nil {
		if path, lookErr := lookPathSkipping(selfDir, "powershell.exe", "powershell"); lookErr == nil {
			return path, nil
		}
		return "", fmt.Errorf("system PowerShell not found at %s", candidate)
	}
	return candidate, nil
}

func lookPathSkipping(skipDir string, names ...string) (string, error) {
	pathEnv := os.Getenv("PATH")
	for _, dir := range filepath.SplitList(pathEnv) {
		clean := filepath.Clean(dir)
		if clean == "" || strings.EqualFold(clean, skipDir) {
			continue
		}
		for _, name := range names {
			candidate := filepath.Join(clean, name)
			if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
				return candidate, nil
			}
		}
	}
	return "", os.ErrNotExist
}

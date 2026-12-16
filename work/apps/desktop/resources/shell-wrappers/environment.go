package main

import (
	"path/filepath"
	"strings"
)

// The launching application may be PowerShell 7 while realShell is Windows
// PowerShell 5.1. Resolve built-in modules from the selected interpreter first;
// otherwise the inherited Utility module can hide commands such as Get-FileHash.
// Only the child's environment changes. Keep all other extension directories.
func shellEnvironment(realShell string, env []string) []string {
	out := make([]string, 0, len(env)+1)
	modulePath := ""
	for _, entry := range env {
		key, value, ok := strings.Cut(entry, "=")
		if ok && strings.EqualFold(key, "PSModulePath") {
			modulePath = value
			continue
		}
		out = append(out, entry)
	}

	modules := filepath.Join(filepath.Dir(realShell), "Modules")
	paths := []string{modules}
	// This wrapper targets Windows even when its pure helpers are tested elsewhere.
	for _, dir := range strings.Split(modulePath, ";") {
		if strings.TrimSpace(dir) == "" || strings.EqualFold(filepath.Clean(dir), modules) {
			continue
		}
		paths = append(paths, dir)
	}
	return append(out, "PSModulePath="+strings.Join(paths, ";"))
}

// Python 的管道标准流默认跟随 ANSI 代码页，不跟随控制台代码页。
// 只补标准流编码，保留调用方显式选择（包括 PYTHONUTF8=0）。
func withPythonUTF8(env []string) []string {
	for _, entry := range env {
		key, value, ok := strings.Cut(entry, "=")
		if ok && value != "" && (strings.EqualFold(key, "PYTHONIOENCODING") || strings.EqualFold(key, "PYTHONUTF8")) {
			return env
		}
	}
	out := make([]string, 0, len(env)+1)
	for _, entry := range env {
		key, _, _ := strings.Cut(entry, "=")
		if !strings.EqualFold(key, "PYTHONIOENCODING") {
			out = append(out, entry)
		}
	}
	return append(out, "PYTHONIOENCODING=utf-8")
}

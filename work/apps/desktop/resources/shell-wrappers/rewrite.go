// Shared arg-rewrite helpers for the Windows PowerShell UTF-8 wrapper.
// Kept free of Windows-only APIs so unit tests can run on any GOOS.
package main

import "strings"

const utf8CodePage = 65001

// 控制台、原生程序管道与 cmdlet 文件读写分别设置；显式 -Encoding 仍优先。
const utf8Prefix = "chcp 65001 > $null; [Console]::OutputEncoding = [Text.UTF8Encoding]::new(); $OutputEncoding = [Text.UTF8Encoding]::new(); $PSDefaultParameterValues['*:Encoding'] = 'utf8'; "

func rewriteArgs(args []string) []string {
	out := append([]string(nil), args...)
	for i := 0; i < len(out); i++ {
		flag := strings.ToLower(out[i])
		if flag == "-command" || flag == "/command" || flag == "-c" {
			if i+1 >= len(out) {
				return out
			}
			cmd := out[i+1]
			// 只有完整的包装器前缀才代表已初始化，命令中的同名字面量不算。
			if !strings.HasPrefix(cmd, utf8Prefix) {
				out[i+1] = utf8Prefix + cmd
			}
			return out
		}
	}
	return out
}

func wrapperKind(argv0 string) string {
	base := strings.ToLower(filepathBase(argv0))
	base = strings.TrimSuffix(base, ".exe")
	if strings.Contains(base, "pwsh") {
		return "pwsh"
	}
	return "powershell"
}

// filepathBase avoids importing path/filepath in the pure helper when tests
// only need basename semantics (slash or backslash).
func filepathBase(p string) string {
	p = strings.ReplaceAll(p, "\\", "/")
	if i := strings.LastIndex(p, "/"); i >= 0 {
		return p[i+1:]
	}
	return p
}

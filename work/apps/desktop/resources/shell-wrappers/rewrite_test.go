package main

import (
	"strings"
	"testing"
)

func TestRewriteArgsPrefixesCommand(t *testing.T) {
	got := rewriteArgs([]string{"-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `New-Item -Path "C:\桌面端-Work"`})
	if len(got) != 5 {
		t.Fatalf("len=%d", len(got))
	}
	if !strings.HasPrefix(got[4], utf8Prefix) {
		t.Fatalf("missing utf8 prefix: %q", got[4])
	}
	if !strings.Contains(got[4], `New-Item -Path "C:\桌面端-Work"`) {
		t.Fatalf("lost original command: %q", got[4])
	}
}

func TestRewriteArgsIsIdempotent(t *testing.T) {
	once := rewriteArgs([]string{"-Command", "Get-ChildItem"})
	twice := rewriteArgs(once)
	if once[1] != twice[1] {
		t.Fatalf("double-prefixed:\n once=%q\ntwice=%q", once[1], twice[1])
	}
}

func TestRewriteArgsInitializesFileEncodingWithExistingConsoleText(t *testing.T) {
	for _, command := range []string{
		`[Console]::OutputEncoding = [Text.UTF8Encoding]::new(); Get-Content nobom.txt`,
		`Write-Output '[Console]::OutputEncoding'; Get-Content nobom.txt`,
	} {
		got := rewriteArgs([]string{"-Command", command})
		if got[1] != utf8Prefix+command || !strings.Contains(got[1], "$PSDefaultParameterValues['*:Encoding'] = 'utf8'") {
			t.Fatalf("文件编码初始化缺失或原命令被改写：%q", got[1])
		}
	}
}

func TestRewriteArgsPreservesExplicitEncodingAndCallerArgs(t *testing.T) {
	for _, flag := range []string{"-Command", "-COMMAND", "/Command", "-c"} {
		command := "Get-Content old.txt -Encoding Default; exit 7"
		input := []string{flag, command}
		got := rewriteArgs(input)
		if got[1] != utf8Prefix+command || input[1] != command {
			t.Fatalf("显式编码、退出码或原参数被修改：%#v / %#v", got, input)
		}
	}
}

func TestRewriteArgsIgnoresNonCommandFlags(t *testing.T) {
	in := []string{"-NoProfile", "-NonInteractive", "-File", "script.ps1"}
	got := rewriteArgs(in)
	if got[3] != "script.ps1" {
		t.Fatalf("rewrote non-command args: %#v", got)
	}
}

func TestWrapperKind(t *testing.T) {
	if got := wrapperKind(`C:\a\powershell.exe`); got != "powershell" {
		t.Fatalf("got %q", got)
	}
	if got := wrapperKind(`C:\a\pwsh.exe`); got != "pwsh" {
		t.Fatalf("got %q", got)
	}
}

package daemon

import (
	"path/filepath"
	"testing"
)

func TestCodexDesktopBundlePathsFor_WindowsLayouts(t *testing.T) {
	home := `C:\Users\demo`
	got := codexDesktopBundlePathsFor("windows", home)
	want := []string{
		filepath.Join(home, ".codex", ".sandbox-bin", "codex.exe"),
		filepath.Join(home, ".codex", "plugins", ".plugin-appserver", "codex.exe"),
		filepath.Join(home, ".codex", "packages", "standalone", "current", "bin", "codex.exe"),
	}
	if len(got) != len(want) {
		t.Fatalf("paths=%#v, want %#v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("paths[%d]=%q, want %q", i, got[i], want[i])
		}
	}
	if paths := codexDesktopBundlePathsFor("windows", ""); len(paths) != 0 {
		t.Fatalf("empty home should yield no Windows candidates, got %#v", paths)
	}
}

func TestCodexDesktopBundlePathsFor_KeepsDarwinChatGPTOrder(t *testing.T) {
	home := "/Users/demo"
	got := codexDesktopBundlePathsFor("darwin", home)
	if len(got) < 6 {
		t.Fatalf("expected system+user ChatGPT/Codex candidates, got %#v", got)
	}
	if got[0] != "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" {
		t.Fatalf("first candidate=%q", got[0])
	}
	if got[3] != filepath.Join(home, "Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", "codex") {
		t.Fatalf("first user candidate=%q", got[3])
	}
}

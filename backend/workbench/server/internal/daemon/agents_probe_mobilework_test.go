package daemon

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestProbeAgentCLIsMobileWorkDoesNotDiscoverMidnightCommander(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses POSIX executable paths")
	}
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("PATH", dir)
	t.Setenv("SHELL", filepath.Join(dir, "missing-shell"))
	t.Setenv("MULTICA_MC_PATH", "")
	t.Setenv("MULTICA_MC_MODEL", "provider/work")
	makeExecutable := func(name string) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
			t.Fatal(err)
		}
		return canonicalExecutablePath(path)
	}
	makeExecutable("mc")
	if entry, ok := probeAgentCLIs()["mc"]; ok {
		t.Fatalf("discovered unrelated mc: %+v", entry)
	}
	binary := makeExecutable("mobile-coder")
	if entry := probeAgentCLIs()["mc"]; entry.Path != binary || entry.Model != "provider/work" {
		t.Fatalf("Mobile Coder not discovered: %+v", entry)
	}
	legacy := makeExecutable("mobile-coder-custom")
	t.Setenv("MULTICA_MC_PATH", legacy)
	if entry := probeAgentCLIs()["mc"]; entry.Path != legacy {
		t.Fatalf("explicit executable did not override discovery: %+v", entry)
	}
}

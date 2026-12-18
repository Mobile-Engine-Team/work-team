package mobilework

import (
	"debug/elf"
	"encoding/binary"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestValidateWorkBinaryRejectsArchMismatch(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("ELF fixtures are for unix hosts")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "fake-mc")
	// Minimal 64-bit LE ELF with e_machine = EM_X86_64 (62), regardless of host.
	hdr := make([]byte, 64)
	copy(hdr[0:4], elf.ELFMAG)
	hdr[4] = byte(elf.ELFCLASS64)
	hdr[5] = byte(elf.ELFDATA2LSB)
	hdr[6] = byte(elf.EV_CURRENT)
	binary.LittleEndian.PutUint16(hdr[16:18], uint16(elf.ET_EXEC))
	binary.LittleEndian.PutUint16(hdr[18:20], uint16(elf.EM_X86_64))
	binary.LittleEndian.PutUint32(hdr[20:24], uint32(elf.EV_CURRENT))
	if err := os.WriteFile(path, hdr, 0755); err != nil {
		t.Fatal(err)
	}
	arch, err := executableArch(path)
	if err != nil || arch != "amd64" {
		t.Fatalf("arch=%q err=%v", arch, err)
	}
	if runtime.GOARCH == "amd64" {
		if err := validateWorkBinary(path); err != nil {
			t.Fatal(err)
		}
		return
	}
	err = validateWorkBinary(path)
	if err == nil {
		t.Fatal("expected arch mismatch")
	}
	if got := err.Error(); !strings.Contains(got, "架构不匹配") || !strings.Contains(got, "amd64") {
		t.Fatalf("error=%q", got)
	}
}

func TestWorkBinaryCandidatesPreferArchSpecific(t *testing.T) {
	dir := t.TempDir()
	configured := filepath.Join(dir, "mobile-coder")
	if err := os.WriteFile(configured, []byte("x"), 0755); err != nil {
		t.Fatal(err)
	}
	archName := filepath.Join(dir, "mobile-coder-linux-"+normalizeGOARCH(runtime.GOARCH))
	if err := os.WriteFile(archName, []byte("y"), 0755); err != nil {
		t.Fatal(err)
	}
	cands := workBinaryCandidates(configured)
	if len(cands) < 2 || cands[0] != filepath.Clean(configured) {
		t.Fatalf("candidates=%v", cands)
	}
	found := false
	for _, c := range cands {
		if c == filepath.Clean(archName) {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing mobile-coder-linux-%s in %v", normalizeGOARCH(runtime.GOARCH), cands)
	}
}

func TestRequireWorkBinaryReportsArchMismatchNotMissing(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("ELF fixtures are for unix hosts")
	}
	dir := t.TempDir()
	wrong := filepath.Join(dir, "mobile-coder")
	machine := elf.EM_X86_64
	if runtime.GOARCH == "amd64" {
		machine = elf.EM_AARCH64
	}
	if err := os.WriteFile(wrong, minimalELF(uint16(machine)), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WORKBENCH_WORK_MC_PATH", wrong)
	_, err := requireWorkBinary()
	if err == nil {
		t.Fatal("expected error")
	}
	if got := err.Error(); !strings.Contains(got, "架构不匹配") {
		t.Fatalf("want 架构不匹配, got %q", got)
	}
}

func TestRequireWorkBinaryPicksMatchingArchSibling(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("ELF fixtures are for unix hosts")
	}
	dir := t.TempDir()
	wrong := filepath.Join(dir, "mobile-coder")
	// Wrong arch ELF (always write the opposite of host when possible).
	machine := elf.EM_AARCH64
	wantArch := "arm64"
	if runtime.GOARCH == "arm64" {
		machine = elf.EM_X86_64
		wantArch = "amd64"
	}
	if err := os.WriteFile(wrong, minimalELF(uint16(machine)), 0755); err != nil {
		t.Fatal(err)
	}
	right := filepath.Join(dir, "mobile-coder-linux-"+normalizeGOARCH(runtime.GOARCH))
	hostMachine := elf.EM_X86_64
	if runtime.GOARCH == "arm64" {
		hostMachine = elf.EM_AARCH64
	}
	if err := os.WriteFile(right, minimalELF(uint16(hostMachine)), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WORKBENCH_WORK_MC_PATH", wrong)
	got, err := requireWorkBinary()
	if err != nil {
		t.Fatal(err)
	}
	if got != filepath.Clean(right) {
		t.Fatalf("got %q want %q (wrong=%s)", got, right, wantArch)
	}
}

func minimalELF(machine uint16) []byte {
	hdr := make([]byte, 64)
	copy(hdr[0:4], elf.ELFMAG)
	hdr[4] = byte(elf.ELFCLASS64)
	hdr[5] = byte(elf.ELFDATA2LSB)
	hdr[6] = byte(elf.EV_CURRENT)
	binary.LittleEndian.PutUint16(hdr[16:18], uint16(elf.ET_EXEC))
	binary.LittleEndian.PutUint16(hdr[18:20], machine)
	binary.LittleEndian.PutUint32(hdr[20:24], uint32(elf.EV_CURRENT))
	return hdr
}

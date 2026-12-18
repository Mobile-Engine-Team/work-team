package mobilework

import (
	"debug/elf"
	"debug/macho"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// requireWorkBinary resolves WORKBENCH_WORK_MC_PATH to a Mobile Coder that
// matches this process's OS/arch. A file that merely exists and is +x is not
// enough: wrong-arch Linux ELFs used to pass HostedReadiness and then fail
// activation with HTTP 503 when actually executed.
func requireWorkBinary() (string, error) {
	configured := strings.TrimSpace(os.Getenv("WORKBENCH_WORK_MC_PATH"))
	if configured == "" {
		return "", errors.New("内置 Work 未配置 Mobile Coder 执行器")
	}
	// Prefer errors from files that exist (e.g. arch mismatch) over "missing"
	// siblings — otherwise a wrong-arch mobile-coder is reported as "未配置".
	var lastPresent error
	for _, candidate := range workBinaryCandidates(configured) {
		if err := validateWorkBinary(candidate); err != nil {
			if _, statErr := os.Stat(candidate); statErr == nil {
				lastPresent = err
			}
			continue
		}
		return candidate, nil
	}
	if lastPresent != nil {
		return "", lastPresent
	}
	return "", fmt.Errorf("内置 Work 未找到与当前平台 %s/%s 匹配的 Mobile Coder 执行器", runtime.GOOS, runtime.GOARCH)
}

func workBinaryCandidates(configured string) []string {
	configured = filepath.Clean(configured)
	info, err := os.Stat(configured)
	if err != nil {
		return []string{configured}
	}
	dir := configured
	if info.Mode().IsRegular() {
		dir = filepath.Dir(configured)
	}
	want := runtime.GOOS + "-" + normalizeGOARCH(runtime.GOARCH)
	arch := normalizeGOARCH(runtime.GOARCH)
	ordered := []string{
		configured,
		filepath.Join(dir, "mobile-coder"),
		filepath.Join(dir, "mobile-coder-"+want),
		filepath.Join(dir, "mobile-coder-linux-"+arch), // prepare-hosted-runner 固定名
		filepath.Join(dir, "mobile-coder-"+arch),
		filepath.Join(dir, want, "mobile-coder"),
		filepath.Join(dir, arch, "mobile-coder"),
		filepath.Join(dir, "linux-"+arch, "mobile-coder"),
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(ordered))
	for _, path := range ordered {
		path = filepath.Clean(path)
		if path == "" || seen[path] {
			continue
		}
		seen[path] = true
		out = append(out, path)
	}
	return out
}

func validateWorkBinary(path string) error {
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("内置 Work 未配置 Mobile Coder 执行器")
	}
	if !filepath.IsAbs(path) || !info.Mode().IsRegular() {
		return fmt.Errorf("内置 Work 执行器路径无效")
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0111 == 0 {
		return fmt.Errorf("内置 Work 执行器不可执行")
	}
	arch, err := executableArch(path)
	if err != nil {
		return err
	}
	if arch != "" && arch != normalizeGOARCH(runtime.GOARCH) {
		return fmt.Errorf("内置 Work 执行器架构不匹配：当前 API 为 %s/%s，执行器为 %s（请放入对应架构的 Mobile Coder）", runtime.GOOS, runtime.GOARCH, arch)
	}
	return nil
}

func normalizeGOARCH(arch string) string {
	switch arch {
	case "x86_64", "x64":
		return "amd64"
	case "aarch64", "arm64v8":
		return "arm64"
	default:
		return arch
	}
}

func executableArch(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("无法读取执行器：%w", err)
	}
	defer f.Close()

	var magic [4]byte
	if _, err := f.Read(magic[:]); err != nil {
		return "", fmt.Errorf("无法识别执行器格式")
	}
	if _, err := f.Seek(0, 0); err != nil {
		return "", err
	}

	switch {
	case magic[0] == '#' && magic[1] == '!':
		// Script wrappers (tests / host launchers) run via the local interpreter.
		return normalizeGOARCH(runtime.GOARCH), nil
	case string(magic[:]) == elf.ELFMAG:
		file, err := elf.NewFile(f)
		if err != nil {
			return "", fmt.Errorf("无效的 ELF 执行器")
		}
		defer file.Close()
		switch file.Machine {
		case elf.EM_X86_64:
			return "amd64", nil
		case elf.EM_AARCH64:
			return "arm64", nil
		case elf.EM_386:
			return "386", nil
		default:
			return "", fmt.Errorf("不支持的执行器 CPU：%s", file.Machine)
		}
	case magic[0] == 0xcf && magic[1] == 0xfa && magic[2] == 0xed && magic[3] == 0xfe,
		magic[0] == 0xce && magic[1] == 0xfa && magic[2] == 0xed && magic[3] == 0xfe,
		magic[0] == 0xca && magic[1] == 0xfe && magic[2] == 0xba && magic[3] == 0xbe:
		file, err := macho.NewFile(f)
		if err != nil {
			if fat, fatErr := macho.NewFatFile(f); fatErr == nil {
				defer fat.Close()
				for _, arch := range fat.Arches {
					if mapped := machoCPU(arch.Cpu); mapped == normalizeGOARCH(runtime.GOARCH) {
						return mapped, nil
					}
				}
				return "", fmt.Errorf("Mach-O 通用二进制不含当前架构 %s", runtime.GOARCH)
			}
			return "", fmt.Errorf("无效的 Mach-O 执行器")
		}
		defer file.Close()
		if mapped := machoCPU(file.Cpu); mapped != "" {
			return mapped, nil
		}
		return "", fmt.Errorf("不支持的 Mach-O CPU")
	case magic[0] == 'M' && magic[1] == 'Z':
		// PE: trust GOARCH when running on Windows; detailed parse is unnecessary here.
		if runtime.GOOS == "windows" {
			return normalizeGOARCH(runtime.GOARCH), nil
		}
		return "", fmt.Errorf("执行器是 Windows 程序，无法在 %s 上运行", runtime.GOOS)
	default:
		return "", fmt.Errorf("无法识别执行器格式")
	}
}

func machoCPU(cpu macho.Cpu) string {
	switch cpu {
	case macho.CpuAmd64:
		return "amd64"
	case macho.CpuArm64:
		return "arm64"
	case macho.Cpu386:
		return "386"
	default:
		return ""
	}
}

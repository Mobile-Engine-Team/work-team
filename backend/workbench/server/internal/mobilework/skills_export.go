package mobilework

import (
	"io/fs"
	"os"
	"path/filepath"
)

// ExportBuiltinSkills materializes all embedded WorkTeam system skills
// (workteam-cli, workteam-relay, a2ui, a2ui-standard, guidance) into destDir
// so any newly deployed workteam-runner has full skills out of the box.
func ExportBuiltinSkills(destDir string) error {
	return fs.WalkDir(builtinSkills, "skills", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel("skills", path)
		if err != nil || rel == "." {
			return err
		}
		target := filepath.Join(destDir, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		data, err := builtinSkills.ReadFile(path)
		if err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		return os.WriteFile(target, data, 0o644)
	})
}

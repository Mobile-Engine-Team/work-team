from pathlib import Path
import sys


path = Path(sys.argv[1]) / "internal/handler/runtime.go"
source = path.read_text()
needle = """			if writeRuntimeRevocationBusy(w, err) {
				return
			}
			if errors.Is(err, errRuntimeOwnerChanged)"""
replacement = """			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.ConstraintName == "member_machine_already_shared" {
				writeJSON(w, http.StatusConflict, map[string]any{
					"code": "member_machine_already_shared",
					"error": "该电脑已共享给其他团队。请先在原团队取消所有运行时共享。",
				})
				return
			}
""" + needle
assert source.count(needle) == 1
path.write_text(source.replace(needle, replacement))

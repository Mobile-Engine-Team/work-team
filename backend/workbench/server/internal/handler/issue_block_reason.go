package handler

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgconn"
)

type issueBlockReasonKey struct{}

func readIssueBlockReason(w http.ResponseWriter, status string, supplied *string, required bool) (string, bool) {
	var reason string
	if supplied != nil {
		reason = strings.TrimSpace(*supplied)
	}
	switch {
	case status != "blocked" && supplied != nil:
		writeError(w, http.StatusBadRequest, "只有已阻塞状态可以设置阻塞原因")
	case status == "blocked" && (supplied != nil || required) && reason == "":
		writeError(w, http.StatusUnprocessableEntity, "请填写阻塞原因")
	case utf8.RuneCountInString(reason) > 2000:
		writeError(w, http.StatusUnprocessableEntity, "阻塞原因最多 2000 字")
	default:
		return reason, true
	}
	return "", false
}

func withIssueBlockReason(ctx context.Context, reason string) context.Context {
	if reason == "" {
		return ctx
	}
	return context.WithValue(ctx, issueBlockReasonKey{}, reason)
}

func writeIssueBlockReasonError(w http.ResponseWriter, err error) bool {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.ConstraintName != "mobilework_issue_block_reason" {
		return false
	}
	writeError(w, http.StatusUnprocessableEntity, "请填写阻塞原因")
	return true
}

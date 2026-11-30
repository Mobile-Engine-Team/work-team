package handler

import (
	"context"
	"errors"
	"net/mail"
	"strings"

	"github.com/jackc/pgx/v5"
)

// Resolve an exact registered login, never a display name. The invitation
// still uses the existing recipient identity, consent and notification flow.
func (h *Handler) invitationRecipient(ctx context.Context, email, username string) (string, int, error) {
	email, username = strings.ToLower(strings.TrimSpace(email)), strings.ToLower(strings.TrimSpace(username))
	if email != "" && username != "" {
		return "", 422, errors.New("请填写用户名或邮箱中的一项")
	}
	// Accept usernames from older clients that submit the single email field.
	if username == "" && email != "" && !strings.Contains(email, "@") {
		username, email = email, ""
	}
	if username != "" {
		if !demoUsername.MatchString(username) {
			return "", 422, errors.New("用户名格式无效")
		}
		err := h.DB.QueryRow(ctx, `SELECT u.email FROM demo_password_account a JOIN "user" u ON u.id=a.user_id WHERE a.username=$1`, username).Scan(&email)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", 422, errors.New("该用户名尚未注册，请核对用户名或使用邮箱邀请")
		}
		if err != nil {
			return "", 500, errors.New("暂时无法核对邀请账号")
		}
		return strings.ToLower(email), 200, nil
	}
	parsed, err := mail.ParseAddress(email)
	if err != nil || parsed.Address != email || !strings.Contains(email, ".") || len(email) > 254 {
		return "", 422, errors.New("请输入有效的用户名或邮箱")
	}
	return email, 200, nil
}

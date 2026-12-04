package handler

import (
	"context"
	"os"
	"strings"

	"github.com/multica-ai/multica/server/internal/mobilework"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func workteamServerURL() string {
	// Prefer the API origin. Frontend origins (DSH) reject CLI bearer tokens → 401.
	for _, key := range []string{"MULTICA_SERVER_URL", "MULTICA_PUBLIC_URL", "WORKBENCH_API_URL", "LOCAL_UPLOAD_BASE_URL"} {
		if v := strings.TrimRight(strings.TrimSpace(os.Getenv(key)), "/"); v != "" {
			return v
		}
	}
	if port := strings.TrimSpace(os.Getenv("PORT")); port != "" {
		return "http://127.0.0.1:" + port
	}
	return "http://127.0.0.1:19015"
}

func (h *Handler) withWorkCLICreds(ctx context.Context, m db.Member, sessionKey ...string) context.Context {
	key := ""
	if len(sessionKey) > 0 {
		key = strings.TrimSpace(sessionKey[0])
	}
	if key != "" {
		ctx = mobilework.WithSessionKey(ctx, key)
	}
	ctx = mobilework.WithUserID(ctx, uuidToString(m.UserID))
	if onlineWork() {
		return context.WithValue(ctx, workMemberKey{}, m)
	}
	user, err := h.Queries.GetUser(ctx, m.UserID)
	if err != nil {
		return ctx
	}
	token, err := h.issueJWT(user)
	if err != nil || strings.TrimSpace(token) == "" {
		return ctx
	}
	return mobilework.WithCreds(ctx, mobilework.Creds{
		ServerURL:   workteamServerURL(),
		Token:       token,
		WorkspaceID: uuidToString(m.WorkspaceID),
		UserID:      uuidToString(m.UserID),
		SessionKey:  mobilework.SessionKeyFrom(ctx),
		Room:        mobilework.RoomFrom(ctx),
		Project:     mobilework.ProjectFrom(ctx),
	})
}

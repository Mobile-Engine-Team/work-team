package handler

import (
	"context"
	"github.com/golang-jwt/jwt/v5"
	"github.com/multica-ai/multica/server/internal/auth"
	"os"
	"strings"
	"time"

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
		ctx = context.WithValue(ctx, workMemberKey{}, m)
	}
	user, err := h.Queries.GetUser(ctx, m.UserID)
	if err != nil {
		return ctx
	}
	if auth.IsTemporarilyDisabledUser(uuidToString(user.ID), user.Email) {
		return ctx
	}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"sub": uuidToString(user.ID), "email": user.Email, "work_read_workspace": uuidToString(m.WorkspaceID), "exp": time.Now().Add(mobilework.TurnTimeout()).Unix()}).SignedString(auth.JWTSecret())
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

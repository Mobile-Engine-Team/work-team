package mobilework

import (
	"context"
	"strings"
)

// Creds lets service-managed Work call workteam CLI as the invoking member.
type Creds struct {
	ServerURL   string
	Token       string
	WorkspaceID string
	// SessionKey pins the on-disk execution directory across turns of one
	// product conversation / room / issue / chat session.
	SessionKey string
}

type credsKey struct{}

func credsValue(ctx context.Context) (Creds, bool) {
	creds, ok := ctx.Value(credsKey{}).(Creds)
	return creds, ok
}

func WithCreds(ctx context.Context, creds Creds) context.Context {
	if strings.TrimSpace(creds.ServerURL) == "" || strings.TrimSpace(creds.Token) == "" {
		return ctx
	}
	if existing, ok := credsValue(ctx); ok && strings.TrimSpace(creds.SessionKey) == "" {
		creds.SessionKey = existing.SessionKey
	}
	return context.WithValue(ctx, credsKey{}, creds)
}

func CredsFrom(ctx context.Context) (Creds, bool) {
	creds, ok := credsValue(ctx)
	return creds, ok && strings.TrimSpace(creds.Token) != ""
}

// WithSessionKey binds a durable Work execution directory to this request.
func WithSessionKey(ctx context.Context, key string) context.Context {
	key = strings.TrimSpace(key)
	if key == "" {
		return ctx
	}
	creds, _ := credsValue(ctx)
	creds.SessionKey = key
	return context.WithValue(ctx, credsKey{}, creds)
}

func SessionKeyFrom(ctx context.Context) string {
	creds, ok := credsValue(ctx)
	if !ok {
		return ""
	}
	return strings.TrimSpace(creds.SessionKey)
}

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
	UserID      string
	// SessionKey pins the on-disk execution directory across turns of one
	// product conversation / room / issue / chat session.
	SessionKey string
	// Room is the collaboration room id for group @Work CLI self-fetch scope.
	Room string
	// Project selects a machine-local working directory for this account.
	Project string
	// WorkDir is an already-resolved absolute cwd override.
	WorkDir string
}

type credsKey struct{}
type hostedRunKey struct{}

// WithHostedRun keeps team execution state and model configuration separate
// from the host user's Mobile Coder installation.
func WithHostedRun(ctx context.Context) context.Context {
	return context.WithValue(ctx, hostedRunKey{}, true)
}

func credsValue(ctx context.Context) (Creds, bool) {
	creds, ok := ctx.Value(credsKey{}).(Creds)
	return creds, ok
}

func WithCreds(ctx context.Context, creds Creds) context.Context {
	if strings.TrimSpace(creds.ServerURL) == "" || strings.TrimSpace(creds.Token) == "" {
		return ctx
	}
	if existing, ok := credsValue(ctx); ok {
		if strings.TrimSpace(creds.SessionKey) == "" {
			creds.SessionKey = existing.SessionKey
		}
		if strings.TrimSpace(creds.Room) == "" {
			creds.Room = existing.Room
		}
		if strings.TrimSpace(creds.Project) == "" {
			creds.Project = existing.Project
		}
		if strings.TrimSpace(creds.WorkDir) == "" {
			creds.WorkDir = existing.WorkDir
		}
		if strings.TrimSpace(creds.UserID) == "" {
			creds.UserID = existing.UserID
		}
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

// WithRoom binds the collaboration room this Work turn may CLI-read.
func WithRoom(ctx context.Context, roomID string) context.Context {
	roomID = strings.TrimSpace(roomID)
	if roomID == "" {
		return ctx
	}
	creds, _ := credsValue(ctx)
	creds.Room = roomID
	return context.WithValue(ctx, credsKey{}, creds)
}

func RoomFrom(ctx context.Context) string {
	creds, ok := credsValue(ctx)
	if !ok {
		return ""
	}
	return strings.TrimSpace(creds.Room)
}

// WithProject selects the local working directory for a product project.
func WithProject(ctx context.Context, projectID string) context.Context {
	projectID = strings.TrimSpace(projectID)
	if projectID == "" {
		return ctx
	}
	creds, _ := credsValue(ctx)
	creds.Project = projectID
	return context.WithValue(ctx, credsKey{}, creds)
}

func ProjectFrom(ctx context.Context) string {
	creds, ok := credsValue(ctx)
	if !ok {
		return ""
	}
	return strings.TrimSpace(creds.Project)
}

func WithWorkDir(ctx context.Context, dir string) context.Context {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return ctx
	}
	creds, _ := credsValue(ctx)
	creds.WorkDir = dir
	return context.WithValue(ctx, credsKey{}, creds)
}

func WorkDirFrom(ctx context.Context) string {
	creds, ok := credsValue(ctx)
	if !ok {
		return ""
	}
	if dir := strings.TrimSpace(creds.WorkDir); dir != "" {
		return dir
	}
	return LookupProjectWorkDir(creds.UserID, creds.Project)
}

func WithUserID(ctx context.Context, userID string) context.Context {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return ctx
	}
	creds, _ := credsValue(ctx)
	creds.UserID = userID
	return context.WithValue(ctx, credsKey{}, creds)
}

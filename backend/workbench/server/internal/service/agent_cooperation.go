package service

import (
	"context"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Derived background work retains the authorizing member and the exact triggering context.
func (s *TaskService) EnqueueProactiveTask(ctx context.Context, issue db.Issue, agent, comment, actor pgtype.UUID, note string) (db.AgentTaskQueue, error) {
	return s.enqueueMentionTask(ctx, issue, agent, comment, false, pgtype.UUID{}, false, note, actor, pgtype.UUID{}, OriginDerived)
}

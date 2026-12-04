package handler

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestRoomWorkLeaseDoesNotStealLiveCompletion(t *testing.T) {
	if roomWorkLease() <= roomWorkTimeout() {
		t.Fatal("recovery lease must exceed bounded execution")
	}
	ctx := context.Background()
	tx, err := testPool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	// Connection-local tables exercise the production claim without touching
	// any business rows or other fixtures.
	_, err = tx.Exec(ctx, `
CREATE TEMP TABLE collaboration_room(id uuid, workspace_id uuid) ON COMMIT DROP;
CREATE TEMP TABLE collaboration_message(id uuid, room_id uuid, sender_id uuid, content text) ON COMMIT DROP;
CREATE TEMP TABLE collaboration_work(message_id uuid, status text, attempt int, updated_at timestamptz) ON COMMIT DROP;
INSERT INTO collaboration_room VALUES(gen_random_uuid(),gen_random_uuid());
INSERT INTO collaboration_message SELECT gen_random_uuid(),id,gen_random_uuid(),'lease regression' FROM collaboration_room;
INSERT INTO collaboration_work SELECT id,'running',1,now()-interval '139 seconds' FROM collaboration_message;`)
	if err != nil {
		t.Fatal(err)
	}
	claim := func() (int, error) {
		var msg, ws, uid, room, prompt string
		var attempt int
		err := tx.QueryRow(ctx, claimRoomWork, roomWorkLease().Seconds()).Scan(&msg, &ws, &uid, &room, &prompt, &attempt)
		return attempt, err
	}
	if _, err = claim(); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("139-second live attempt was stolen: %v", err)
	}
	_, err = tx.Exec(ctx, "UPDATE collaboration_work SET updated_at=now()-make_interval(secs => $1)", roomWorkLease().Seconds()+1)
	if err != nil {
		t.Fatal(err)
	}
	if attempt, err := claim(); err != nil || attempt != 2 {
		t.Fatalf("expired attempt not recovered: attempt=%d error=%v", attempt, err)
	}
	if _, err = claim(); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("fresh recovered attempt was stolen: %v", err)
	}
}

package security

import (
	"testing"
	"time"
)

func TestPairingLifecycle(t *testing.T) {
	store := NewPairingStore()
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	store.nowFunc = func() time.Time { return now }

	sess, err := store.Init("cloud-node-1", 4, PairingCapabilities{
		Harness:   "unified",
		Harnesses: []string{"mobilework", "claude", "codex", "chat-completions"},
		Hostname:  "srv-01",
	})
	if err != nil {
		t.Fatalf("init failed: %v", err)
	}
	if _, claimed, err := store.Poll(sess.PairID, sess.PairSecret); err != nil || claimed {
		t.Fatalf("expected pending poll, got claimed=%v err=%v", claimed, err)
	}
	if _, _, err := store.Poll(sess.PairID, "wrong"); err != ErrPairingSecret {
		t.Fatalf("expected secret mismatch, got %v", err)
	}

	// Parse both URI and raw code
	uri := "workteam://pair?server=https://api.example.com&code=" + sess.PairCode
	found, err := store.LookupForClaim(uri)
	if err != nil || found.PairID != sess.PairID {
		t.Fatalf("lookup by URI failed: %v", err)
	}

	want := ClaimedCredentials{
		WorkspaceID:     "ws-1",
		NodeID:          "node-1",
		EnrollmentToken: "wt_secret",
		Scope:           ScopeWorkspace,
		InstanceName:    "cloud-node-1",
		MaxConcurrency:  4,
	}
	if err := store.CompleteClaim(sess.PairID, want); err != nil {
		t.Fatalf("complete claim failed: %v", err)
	}
	got, claimed, err := store.Poll(sess.PairID, sess.PairSecret)
	if err != nil || !claimed || got.EnrollmentToken != want.EnrollmentToken || got.Scope != ScopeWorkspace {
		t.Fatalf("expected claimed credentials, got %+v claimed=%v err=%v", got, claimed, err)
	}
	// Second poll must fail because credentials are delivered once.
	if _, _, err := store.Poll(sess.PairID, sess.PairSecret); err != ErrPairingNotFound {
		t.Fatalf("expected consumed session to be deleted, got %v", err)
	}
}

func TestPairingReservation(t *testing.T) {
	s := NewPairingStore()
	now := time.Now()
	s.nowFunc = func() time.Time { return now }
	p, err := s.Init("node", 2, PairingCapabilities{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.ReserveClaim(p.PairCode); err != nil {
		t.Fatal(err)
	}
	if _, err = s.ReserveClaim(p.PairCode); err != ErrPairingClaimed {
		t.Fatal("concurrent duplicate")
	}
	s.ReleaseClaim(p.PairID)
	if _, err = s.ReserveClaim(p.PairCode); err != nil {
		t.Fatal(err)
	}
	now = p.ExpiresAt.Add(time.Second)
	if err = s.CompleteClaim(p.PairID, ClaimedCredentials{NodeID: "only"}); err != nil {
		t.Fatal(err)
	}
	if c, ok, err := s.Poll(p.PairID, p.PairSecret); err != nil || !ok || c.NodeID != "only" {
		t.Fatal("lost committed node")
	}
}

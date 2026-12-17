package security

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	ScopeWorkspace = "workspace"
	ScopeMember    = "member"
	PairingTTL     = 10 * time.Minute
)

var (
	ErrPairingNotFound = errors.New("配对码无效或已过期")
	ErrPairingSecret   = errors.New("配对轮询凭证无效")
	ErrPairingClaimed  = errors.New("配对码已被认领")
)

type PairingCapabilities struct {
	Harness   string   `json:"harness"`
	Harnesses []string `json:"harnesses,omitempty"`
	Model     string   `json:"model,omitempty"`
	Hostname  string   `json:"hostname,omitempty"`
	OS        string   `json:"os,omitempty"`
}

type ClaimedCredentials struct {
	WorkspaceID     string `json:"workspace_id"`
	NodeID          string `json:"node_id"`
	EnrollmentToken string `json:"enrollment_token"`
	Scope           string `json:"scope"`
	InstanceName    string `json:"instance_name"`
	MaxConcurrency  int    `json:"max_concurrency"`
}

type PairingSession struct {
	PairID       string
	PairCode     string
	PairSecret   string
	InstanceName string
	MaxConc      int
	Capabilities PairingCapabilities
	ExpiresAt    time.Time
	Claimed      *ClaimedCredentials
	claiming     bool
}

type PairingStore struct {
	mu      sync.Mutex
	byID    map[string]*PairingSession
	byCode  map[string]string
	nowFunc func() time.Time
}

func NewPairingStore() *PairingStore {
	return &PairingStore{
		byID:    make(map[string]*PairingSession),
		byCode:  make(map[string]string),
		nowFunc: time.Now,
	}
}

func (s *PairingStore) now() time.Time {
	if s.nowFunc != nil {
		return s.nowFunc()
	}
	return time.Now()
}

func (s *PairingStore) pruneLocked(now time.Time) {
	for id, sess := range s.byID {
		if !sess.claiming && now.After(sess.ExpiresAt) {
			delete(s.byCode, sess.PairCode)
			delete(s.byID, id)
		}
	}
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// formatPairCode creates an easy-to-copy 8-char code like WT-A1B2-C3D4.
func generatePairCode() (string, error) {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	var out strings.Builder
	out.WriteString("WT-")
	for i, v := range b {
		if i == 4 {
			out.WriteByte('-')
		}
		out.WriteByte(alphabet[int(v)%len(alphabet)])
	}
	return out.String(), nil
}

// ParsePairingInput accepts either a raw pair code (WT-XXXX-XXXX) or a pairing
// address (workteam://pair?code=WT-XXXX-XXXX or https://host/pair?code=...).
func ParsePairingInput(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if strings.Contains(trimmed, "://") {
		if u, err := url.Parse(trimmed); err == nil {
			if c := strings.TrimSpace(u.Query().Get("code")); c != "" {
				return strings.ToUpper(c)
			}
		}
	}
	return strings.ToUpper(trimmed)
}

func (s *PairingStore) Init(instanceName string, maxConc int, caps PairingCapabilities) (*PairingSession, error) {
	if maxConc < 1 || maxConc > 50 {
		maxConc = 2
	}
	id, err := randomHex(16)
	if err != nil {
		return nil, err
	}
	secret, err := randomHex(32)
	if err != nil {
		return nil, err
	}
	code, err := generatePairCode()
	if err != nil {
		return nil, err
	}
	now := s.now()
	sess := &PairingSession{
		PairID:       id,
		PairCode:     code,
		PairSecret:   secret,
		InstanceName: strings.TrimSpace(instanceName),
		MaxConc:      maxConc,
		Capabilities: caps,
		ExpiresAt:    now.Add(PairingTTL),
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked(now)
	s.byID[id] = sess
	s.byCode[code] = id
	return sess, nil
}

func (s *PairingStore) LookupForClaim(rawInput string) (*PairingSession, error) {
	return s.lookup(rawInput, false)
}

// Reserve before inserting a runtime. Releasing after a failed transaction
// makes the original code usable again without exposing uncommitted credentials.
func (s *PairingStore) ReserveClaim(rawInput string) (*PairingSession, error) {
	return s.lookup(rawInput, true)
}
func (s *PairingStore) ReleaseClaim(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if sess := s.byID[id]; sess != nil {
		sess.claiming = false
	}
}
func (s *PairingStore) lookup(rawInput string, reserve bool) (*PairingSession, error) {
	code := ParsePairingInput(rawInput)
	if code == "" {
		return nil, ErrPairingNotFound
	}
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked(now)
	id, ok := s.byCode[code]
	if !ok {
		return nil, ErrPairingNotFound
	}
	sess := s.byID[id]
	if sess == nil || now.After(sess.ExpiresAt) {
		return nil, ErrPairingNotFound
	}
	if sess.claiming || sess.Claimed != nil {
		return nil, ErrPairingClaimed
	}
	sess.claiming = reserve
	cp := *sess
	return &cp, nil
}

func (s *PairingStore) CompleteClaim(pairID string, creds ClaimedCredentials) error {
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked(now)
	sess, ok := s.byID[pairID]
	if !ok || (!sess.claiming && now.After(sess.ExpiresAt)) {
		return ErrPairingNotFound
	}
	if sess.Claimed != nil {
		return ErrPairingClaimed
	}
	cp := creds
	if sess.claiming {
		sess.ExpiresAt = now.Add(time.Minute)
	}
	sess.claiming = false
	sess.Claimed = &cp
	delete(s.byCode, sess.PairCode)
	return nil
}

// Poll returns (creds, true, nil) once claimed and deletes the session so the
// enrollment token is delivered exactly once.
func (s *PairingStore) Poll(pairID, secret string) (*ClaimedCredentials, bool, error) {
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked(now)
	sess, ok := s.byID[pairID]
	if !ok || now.After(sess.ExpiresAt) {
		return nil, false, ErrPairingNotFound
	}
	if subtle.ConstantTimeCompare([]byte(sess.PairSecret), []byte(secret)) != 1 {
		return nil, false, ErrPairingSecret
	}
	if sess.Claimed == nil {
		return nil, false, nil
	}
	creds := *sess.Claimed
	delete(s.byCode, sess.PairCode)
	delete(s.byID, pairID)
	return &creds, true, nil
}

// Package workdispatch is the wire contract for a managed Work turn. The secret
// and private context are sent only in the authenticated daemon claim, never in
// generic task history. The ordinary completion receipt holds only ciphertext.
package workdispatch

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"errors"
	"github.com/multica-ai/multica/server/internal/workbench"
)

type Request struct {
	Kind, Workspace, Session, Project, Owner, Instructions, Input, Prompt, Model string
	// Room is the collaboration room id when this turn answers a group @Work.
	// Daemon CLI self-fetch uses it to scope session reads (see roomTaskReadScope).
	Room string
	Key  []byte
}

func (r Request) aead() (cipher.AEAD, error) {
	b, e := aes.NewCipher(r.Key)
	if e != nil {
		return nil, e
	}
	return cipher.NewGCMWithRandomNonce(b)
}
func (r Request) Seal(task, answer string) (string, error) {
	a, e := r.aead()
	if e != nil {
		return "", e
	}
	return base64.StdEncoding.EncodeToString(a.Seal(nil, nil, []byte(answer), []byte(task))), nil
}
func (r Request) Open(task, s string) (string, error) {
	a, e := r.aead()
	if e != nil {
		return "", e
	}
	v, e := base64.StdEncoding.DecodeString(s)
	if e != nil {
		return "", e
	}
	v, e = a.Open(nil, nil, v, []byte(task))
	if e != nil {
		return "", errors.New("invalid daemon result")
	}
	return string(v), nil
}

type View struct {
	Corpus            workbench.Corpus
	ID, User, History string
	Base              *workbench.Result
}

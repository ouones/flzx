package repo

import (
	"path/filepath"
	"testing"
)

func TestGetUserAuthStateReturnsPasswordChangedAt(t *testing.T) {
	r, err := Open(filepath.Join(t.TempDir(), "auth.db"))
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer r.Close()

	user, err := r.GetUserByID(1)
	if err != nil || user == nil {
		t.Fatalf("seeded administrator missing: %+v %v", user, err)
	}
	state, err := r.GetUserAuthState(1)
	if err != nil {
		t.Fatalf("GetUserAuthState() error = %v", err)
	}
	if state == nil || state.ID != 1 || state.PasswordChangedAt != user.PasswordChangedAt || state.Status != 1 {
		t.Fatalf("unexpected auth state: %+v", state)
	}
}

package repo

import (
	"errors"
	"path/filepath"
	"testing"

	"go-backend/internal/store/model"
)

func seedTargetLabelForward(t *testing.T, r *Repository, name, remoteAddr string) int64 {
	t.Helper()
	f := model.Forward{
		UserID: 1, UserName: "admin_user", Name: name, TunnelID: 1,
		RemoteAddr: remoteAddr, Strategy: "round", Status: 1,
		CreatedTime: 1, UpdatedTime: 1,
	}
	if err := r.DB().Create(&f).Error; err != nil {
		t.Fatalf("create forward %s: %v", name, err)
	}
	return f.ID
}

func createTargetLabel(t *testing.T, r *Repository, forwardID int64, host string, port int) *model.ForwardTargetLabel {
	t.Helper()
	label := &model.ForwardTargetLabel{
		ForwardID: forwardID, TargetHost: host, TargetPort: port,
		CreatedBy: 1, CreatedTime: 100,
	}
	if err := r.CreateForwardTargetLabel(label); err != nil {
		t.Fatalf("create target label: %v", err)
	}
	return label
}

func listTargetLabels(t *testing.T, r *Repository) []model.ForwardTargetLabel {
	t.Helper()
	rows, err := r.ListNetworkForwardTargetLabels(nil)
	if err != nil {
		t.Fatalf("list target labels: %v", err)
	}
	return rows
}

func TestForwardTargetLabelPersistsAcrossRestartAndScopesByTarget(t *testing.T) {
	path := filepath.Join(t.TempDir(), "target-labels.db")
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	first := seedTargetLabelForward(t, r, "first", "198.51.100.160:20001,198.51.100.160:20002,198.51.100.161:443")
	second := seedTargetLabelForward(t, r, "second", "198.51.100.160:20001")
	firstLabel := createTargetLabel(t, r, first, "198.51.100.160", 20002)
	secondLabel := createTargetLabel(t, r, second, "198.51.100.160", 20001)
	domainLabel := createTargetLabel(t, r, first, "198.51.100.161", 443)
	if err := r.Close(); err != nil {
		t.Fatal(err)
	}

	r, err = Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer r.Close()
	rows := listTargetLabels(t, r)
	if len(rows) != 3 || rows[0].ID != firstLabel.ID || rows[1].ID != secondLabel.ID || rows[2].ID != domainLabel.ID {
		t.Fatalf("labels did not persist: %+v", rows)
	}
	if rows[0].TargetHost != "198.51.100.160" || rows[0].TargetPort != 20002 {
		t.Fatalf("unexpected persisted target: %+v", rows[0])
	}
	dup := &model.ForwardTargetLabel{ForwardID: first, TargetHost: "198.51.100.160", TargetPort: 20002}
	if err := r.CreateForwardTargetLabel(dup); err == nil {
		t.Fatal("expected duplicate rule+host+port label to be rejected")
	}
	// Scoping by forward IDs only returns labels for those rules.
	scoped, err := r.ListNetworkForwardTargetLabels([]int64{second})
	if err != nil || len(scoped) != 1 || scoped[0].ID != secondLabel.ID {
		t.Fatalf("scoped list mismatch: rows=%+v err=%v", scoped, err)
	}
	empty, err := r.ListNetworkForwardTargetLabels([]int64{})
	if err != nil || len(empty) != 0 {
		t.Fatalf("empty scope should return no labels: rows=%+v err=%v", empty, err)
	}
}

func TestForwardTargetLabelCleanupOnForwardChanges(t *testing.T) {
	r, err := Open(filepath.Join(t.TempDir(), "target-label-cleanup.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	up := seedTargetLabelForward(t, r, "multi", "198.51.100.160:20001,198.51.100.161:443,198.51.100.160:20002")
	keep := createTargetLabel(t, r, up, "198.51.100.161", 443)
	removed := createTargetLabel(t, r, up, "198.51.100.160", 20002)

	// Renaming only keeps every label.
	if err := r.UpdateForward(up, "renamed", 1, "198.51.100.160:20001,198.51.100.161:443,198.51.100.160:20002", "round", 2, 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	if rows := listTargetLabels(t, r); len(rows) != 2 {
		t.Fatalf("renaming must preserve labels: %+v", rows)
	}

	// Reordering the configured targets keeps labels bound to host+port.
	if err := r.UpdateForward(up, "renamed", 1, "198.51.100.160:20002,198.51.100.160:20001,198.51.100.161:443", "round", 3, 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	rows := listTargetLabels(t, r)
	if len(rows) != 2 || rows[0].ID != keep.ID || rows[1].ID != removed.ID {
		t.Fatalf("reordering must preserve labels: %+v", rows)
	}

	// Replacing one target clears only its label; re-adding the old target later must not inherit it.
	if err := r.UpdateForward(up, "renamed", 1, "198.51.100.160:20002,198.51.100.160:20001,198.51.100.171:8443", "round", 4, 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	rows = listTargetLabels(t, r)
	if len(rows) != 1 || rows[0].ID != removed.ID {
		t.Fatalf("expected only unchanged target label to remain, got %+v", rows)
	}
	if err := r.UpdateForward(up, "renamed", 1, "198.51.100.160:20002,198.51.100.160:20001,198.51.100.161:443", "round", 5, 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	rows = listTargetLabels(t, r)
	if len(rows) != 1 || rows[0].ID != removed.ID {
		t.Fatalf("re-added target must not inherit deleted label, got %+v", rows)
	}

	// Removing a target clears its label as well.
	if err := r.UpdateForward(up, "renamed", 1, "198.51.100.160:20001,198.51.100.161:443", "round", 6, 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	if rows := listTargetLabels(t, r); len(rows) != 0 {
		t.Fatalf("removed target label should be cleared, got %+v", rows)
	}
	createTargetLabel(t, r, up, "198.51.100.161", 443)

	// Deleting the rule clears its labels.
	if err := r.DeleteForwardCascade(up); err != nil {
		t.Fatal(err)
	}
	if rows := listTargetLabels(t, r); len(rows) != 0 {
		t.Fatalf("deleted forward labels should be cleared, got %+v", rows)
	}
}

func TestForwardTargetLabelStartupCleanupRemovesOnlyInvalidLabels(t *testing.T) {
	path := filepath.Join(t.TempDir(), "target-label-startup.db")
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	up := seedTargetLabelForward(t, r, "up", "198.51.100.160:20001,198.51.100.170:20002")
	other := seedTargetLabelForward(t, r, "other", "198.51.100.180:20004")
	gone := seedTargetLabelForward(t, r, "gone", "198.51.100.52:40003")
	keep := createTargetLabel(t, r, up, "198.51.100.160", 20001)
	createTargetLabel(t, r, up, "198.51.100.170", 20002)
	createTargetLabel(t, r, other, "198.51.100.180", 20004)
	createTargetLabel(t, r, gone, "198.51.100.52", 40003)

	// Simulate an unclean shutdown/direct DB edit: replace one target and delete a forward.
	if err := r.DB().Exec(`UPDATE forward SET remote_addr = ? WHERE id = ?`, "198.51.100.160:20001,198.51.100.171:20003", up).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`DELETE FROM forward WHERE id = ?`, gone).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.Close(); err != nil {
		t.Fatal(err)
	}

	r, err = Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer r.Close()
	rows := listTargetLabels(t, r)
	if len(rows) != 2 || rows[0].ID != keep.ID {
		t.Fatalf("expected valid labels for two forwards after startup cleanup, got %+v", rows)
	}
	for _, row := range rows {
		if row.ForwardID == up && row.TargetPort != 20001 {
			t.Fatalf("stale target label survived restart: %+v", row)
		}
	}
}

func TestForwardTargetLabelMigrationAddsTableToExistingV12Database(t *testing.T) {
	path := filepath.Join(t.TempDir(), "target-label-upgrade.db")
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	f := seedTargetLabelForward(t, r, "existing", "198.51.100.160:20001")
	if err := r.DB().Exec("DROP TABLE forward_target_label").Error; err != nil {
		t.Fatal(err)
	}
	r.Close()
	r, err = Open(path)
	if err != nil {
		t.Fatalf("reopen existing v12 database: %v", err)
	}
	defer r.Close()
	if !r.DB().Migrator().HasTable(&model.ForwardTargetLabel{}) {
		t.Fatal("forward_target_label table missing after upgrade")
	}
	var name string
	if err := r.DB().Raw("SELECT name FROM forward WHERE id = ?", f).Scan(&name).Error; err != nil || name != "existing" {
		t.Fatalf("existing forward changed during upgrade: %q %v", name, err)
	}
	label := createTargetLabel(t, r, f, "198.51.100.160", 20001)
	if label.ID <= 0 {
		t.Fatal("new target label table is not writable after upgrade")
	}
	if err := r.CreateForwardTargetLabel(&model.ForwardTargetLabel{ForwardID: f, TargetHost: "198.51.100.160", TargetPort: 20001}); err == nil {
		t.Fatal("target label unique index missing after upgrade")
	}
}

func TestForwardTargetLabelMethodsGuardUninitializedRepository(t *testing.T) {
	var nilRepo *Repository
	if _, err := nilRepo.ListNetworkForwardTargetLabels(nil); !errors.Is(err, ErrRepositoryNotInitialized) {
		t.Fatalf("expected not initialized error, got %v", err)
	}
	if _, err := nilRepo.FindForwardTargetLabel(1, "198.51.100.161", 443); !errors.Is(err, ErrRepositoryNotInitialized) {
		t.Fatalf("expected not initialized error, got %v", err)
	}
	if err := nilRepo.CreateForwardTargetLabel(&model.ForwardTargetLabel{}); !errors.Is(err, ErrRepositoryNotInitialized) {
		t.Fatalf("expected not initialized error, got %v", err)
	}
	if err := nilRepo.DeleteForwardTargetLabel(1); !errors.Is(err, ErrRepositoryNotInitialized) {
		t.Fatalf("expected not initialized error, got %v", err)
	}
}

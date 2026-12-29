package repo

import (
	"errors"
	"path/filepath"
	"testing"

	"go-backend/internal/store/model"
)

func seedPortLinkForward(t *testing.T, r *Repository, name, remoteAddr string) int64 {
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

func seedPortLinkPort(t *testing.T, r *Repository, forwardID, nodeID int64, port int) {
	t.Helper()
	row := model.ForwardPort{ForwardID: forwardID, NodeID: nodeID, Port: port}
	if err := r.DB().Create(&row).Error; err != nil {
		t.Fatalf("create forward_port: %v", err)
	}
}

func listLinks(t *testing.T, r *Repository) []model.ForwardPortLink {
	t.Helper()
	rows, err := r.ListNetworkForwardPortLinks(nil)
	if err != nil {
		t.Fatalf("list links: %v", err)
	}
	return rows
}

func TestForwardPortLinkPersistsAcrossRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "links.db")
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	up := seedPortLinkForward(t, r, "up", "198.51.100.160:20001")
	down := seedPortLinkForward(t, r, "down", "198.51.100.50:40001")
	seedPortLinkPort(t, r, up, 1, 10001)
	seedPortLinkPort(t, r, down, 2, 30001)
	link := &model.ForwardPortLink{
		UpstreamForwardID: up, UpstreamTargetIndex: 0,
		UpstreamHost: "198.51.100.160", UpstreamPort: 20001,
		DownstreamForwardID: down, DownstreamNodeID: 2, DownstreamPort: 30001,
		CreatedBy: 1, CreatedTime: 100,
	}
	if err := r.CreateForwardPortLink(link); err != nil {
		t.Fatalf("create link: %v", err)
	}
	if link.ID <= 0 {
		t.Fatalf("expected id assigned")
	}
	if err := r.Close(); err != nil {
		t.Fatal(err)
	}

	r, err = Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer r.Close()
	rows := listLinks(t, r)
	if len(rows) != 1 || rows[0].ID != link.ID || rows[0].DownstreamPort != 30001 {
		t.Fatalf("link did not persist: %+v", rows)
	}
	// Unique upstream target constraint rejects a second destination for the same target.
	dup := &model.ForwardPortLink{
		UpstreamForwardID: up, UpstreamTargetIndex: 0,
		UpstreamHost: "198.51.100.160", UpstreamPort: 20001,
		DownstreamForwardID: down, DownstreamNodeID: 2, DownstreamPort: 30001,
	}
	if err := r.CreateForwardPortLink(dup); err == nil {
		t.Fatal("expected duplicate upstream target to be rejected")
	}
}

func TestForwardPortLinkCleanupOnForwardChanges(t *testing.T) {
	r, err := Open(filepath.Join(t.TempDir(), "cleanup.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	up := seedPortLinkForward(t, r, "multi", "198.51.100.160:20001,198.51.100.170:20002")
	down := seedPortLinkForward(t, r, "down", "198.51.100.50:40001")
	other := seedPortLinkForward(t, r, "other", "198.51.100.51:40002")
	seedPortLinkPort(t, r, up, 1, 10001)
	seedPortLinkPort(t, r, down, 2, 30001)
	seedPortLinkPort(t, r, other, 3, 30002)

	makeLink := func(upstreamID int64, targetIndex int, host string, port int, downID, downNode int64, downPort int) int64 {
		link := &model.ForwardPortLink{
			UpstreamForwardID: upstreamID, UpstreamTargetIndex: targetIndex,
			UpstreamHost: host, UpstreamPort: port,
			DownstreamForwardID: downID, DownstreamNodeID: downNode, DownstreamPort: downPort,
		}
		if err := r.CreateForwardPortLink(link); err != nil {
			t.Fatalf("create link: %v", err)
		}
		return link.ID
	}
	target0 := makeLink(up, 0, "198.51.100.160", 20001, down, 2, 30001)
	_ = makeLink(up, 1, "198.51.100.170", 20002, other, 3, 30002)

	// Renaming only keeps every marker.
	if err := r.UpdateForward(up, "renamed", 1, "198.51.100.160:20001,198.51.100.170:20002", "round", 2, 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	if len(listLinks(t, r)) != 2 {
		t.Fatal("renaming must preserve markers")
	}

	// Replacing one target only clears the marker tied to that target.
	if err := r.UpdateForward(up, "renamed", 1, "198.51.100.160:20001,198.51.100.171:20003", "round", 3, 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	rows := listLinks(t, r)
	if len(rows) != 1 || rows[0].ID != target0 {
		t.Fatalf("expected only target0 marker to remain, got %+v", rows)
	}

	// Changing the selected downstream entry port clears the marker pointing at it.
	if err := r.ReplaceForwardPorts(down, []struct {
		NodeID int64
		Port   int
		InIP   string
	}{{NodeID: 2, Port: 30002}}); err != nil {
		t.Fatal(err)
	}
	if len(listLinks(t, r)) != 0 {
		t.Fatalf("expected downstream port change to clear marker, got %+v", listLinks(t, r))
	}

	// Deleting either side clears the affected markers and leaves unrelated ones.
	keepDown := seedPortLinkForward(t, r, "keep-down", "198.51.100.52:40003")
	seedPortLinkPort(t, r, keepDown, 4, 30003)
	keepLink := makeLink(up, 0, "198.51.100.160", 20001, keepDown, 4, 30003)
	_ = makeLink(up, 1, "198.51.100.171", 20003, other, 3, 30002)
	if err := r.DeleteForwardCascade(other); err != nil {
		t.Fatal(err)
	}
	rows = listLinks(t, r)
	if len(rows) != 1 || rows[0].ID != keepLink {
		t.Fatalf("deleting downstream must only remove affected markers, got %+v", rows)
	}
	if err := r.DeleteForwardCascade(up); err != nil {
		t.Fatal(err)
	}
	if len(listLinks(t, r)) != 0 {
		t.Fatalf("deleting upstream must remove its markers, got %+v", listLinks(t, r))
	}
}

func TestForwardPortLinkStartupCleanupRemovesOnlyInvalidMarkers(t *testing.T) {
	path := filepath.Join(t.TempDir(), "startup-cleanup.db")
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	up := seedPortLinkForward(t, r, "up", "198.51.100.160:20001,198.51.100.170:20002")
	up2 := seedPortLinkForward(t, r, "up2", "198.51.100.180:20004")
	keepDown := seedPortLinkForward(t, r, "keep-down", "198.51.100.50:40001")
	movedDown := seedPortLinkForward(t, r, "moved-down", "198.51.100.51:40002")
	gone := seedPortLinkForward(t, r, "gone", "198.51.100.52:40003")
	other := seedPortLinkForward(t, r, "other", "198.51.100.53:40004")
	seedPortLinkPort(t, r, up, 1, 10001)
	seedPortLinkPort(t, r, up2, 4, 10002)
	seedPortLinkPort(t, r, keepDown, 2, 30003)
	seedPortLinkPort(t, r, movedDown, 3, 30001)
	seedPortLinkPort(t, r, other, 4, 30004)

	create := func(upstreamID int64, index int, host string, port int, downID, downNode int64, downPort int) int64 {
		link := &model.ForwardPortLink{
			UpstreamForwardID: upstreamID, UpstreamTargetIndex: index,
			UpstreamHost: host, UpstreamPort: port,
			DownstreamForwardID: downID, DownstreamNodeID: downNode, DownstreamPort: downPort,
		}
		if err := r.CreateForwardPortLink(link); err != nil {
			t.Fatalf("create link: %v", err)
		}
		return link.ID
	}
	keep := create(up, 0, "198.51.100.160", 20001, keepDown, 2, 30003)
	create(up, 1, "198.51.100.170", 20002, other, 4, 30004)
	create(up2, 0, "198.51.100.180", 20004, movedDown, 3, 30001)
	create(gone, 0, "198.51.100.52", 40003, keepDown, 2, 30003)

	// Simulate an unclean shutdown/direct DB edit: replace one upstream target,
	// move a downstream port, and delete a forward without cascade cleanup.
	if err := r.DB().Exec(`UPDATE forward SET remote_addr = ? WHERE id = ?`, "198.51.100.160:20001,198.51.100.171:20003", up).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`UPDATE forward_port SET port = 30002 WHERE forward_id = ? AND node_id = 3`, movedDown).Error; err != nil {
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
	rows := listLinks(t, r)
	if len(rows) != 1 || rows[0].ID != keep {
		_ = r.Close()
		t.Fatalf("expected only valid marker %d after startup cleanup, got %+v", keep, rows)
	}

	// Valid markers survive a clean restart and a rename.
	create(up, 1, "198.51.100.171", 20003, keepDown, 2, 30003)
	if err := r.UpdateForward(up, "renamed", 1, "198.51.100.160:20001,198.51.100.171:20003", "round", 3, 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	if err := r.Close(); err != nil {
		t.Fatal(err)
	}
	r, err = Open(path)
	if err != nil {
		t.Fatalf("reopen after clean update: %v", err)
	}
	defer r.Close()
	rows = listLinks(t, r)
	if len(rows) != 2 || rows[0].ID != keep {
		t.Fatalf("valid markers lost across restart: %+v", rows)
	}
}

func TestForwardPortLinkMigrationAddsTableToExistingV12Database(t *testing.T) {
	path := filepath.Join(t.TempDir(), "upgrade.db")
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	f := seedPortLinkForward(t, r, "existing", "198.51.100.160:20001")
	if err := r.DB().Exec("DROP TABLE forward_port_link").Error; err != nil {
		t.Fatal(err)
	}
	r.Close()
	r, err = Open(path)
	if err != nil {
		t.Fatalf("reopen existing v12 database: %v", err)
	}
	defer r.Close()
	if !r.DB().Migrator().HasTable(&model.ForwardPortLink{}) {
		t.Fatal("forward_port_link table missing after upgrade")
	}
	var name string
	if err := r.DB().Raw("SELECT name FROM forward WHERE id = ?", f).Scan(&name).Error; err != nil || name != "existing" {
		t.Fatalf("existing forward changed during upgrade: %q %v", name, err)
	}
}

func TestForwardPortLinkMethodsGuardUninitializedRepository(t *testing.T) {
	var nilRepo *Repository
	if _, err := nilRepo.ListNetworkForwardPortLinks(nil); !errors.Is(err, ErrRepositoryNotInitialized) {
		t.Fatalf("expected not initialized error, got %v", err)
	}
	if err := nilRepo.CreateForwardPortLink(&model.ForwardPortLink{}); !errors.Is(err, ErrRepositoryNotInitialized) {
		t.Fatalf("expected not initialized error, got %v", err)
	}
}

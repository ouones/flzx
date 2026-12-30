package repo

import (
	"path/filepath"
	"testing"
)

func TestResetForwardFlowOnlyUpdatesSelectedForward(t *testing.T) {
	r, err := Open(filepath.Join(t.TempDir(), "forward-flow-reset.db"))
	if err != nil {
		t.Fatalf("open repo: %v", err)
	}
	defer r.Close()

	const originalUpdated int64 = 1000
	if err := r.DB().Exec(`
		INSERT INTO tunnel(id,name,type,created_time,updated_time,status,in_ip,inx) VALUES (1,'tunnel',1,1000,1000,1,NULL,0)`).Error; err != nil {
		t.Fatalf("insert tunnel: %v", err)
	}
	if err := r.DB().Exec(`
		INSERT INTO forward(id, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
		VALUES
		  (20, 'target', 1, '127.0.0.1:80', 'fifo', 111, 222, 1000, ?, 1, 0),
		  (21, 'other', 1, '127.0.0.1:81', 'fifo', 333, 444, 1000, ?, 1, 1)
	`, originalUpdated, originalUpdated).Error; err != nil {
		t.Fatalf("insert forwards: %v", err)
	}

	const resetAt int64 = 2000
	if err := r.ResetForwardFlow(20, resetAt); err != nil {
		t.Fatalf("ResetForwardFlow: %v", err)
	}

	assertForwardFlowResetValue(t, r, "SELECT in_flow FROM forward WHERE id = 20", 0)
	assertForwardFlowResetValue(t, r, "SELECT out_flow FROM forward WHERE id = 20", 0)
	assertForwardFlowResetValue(t, r, "SELECT updated_time FROM forward WHERE id = 20", resetAt)
	assertForwardFlowResetValue(t, r, "SELECT in_flow FROM forward WHERE id = 21", 333)
	assertForwardFlowResetValue(t, r, "SELECT out_flow FROM forward WHERE id = 21", 444)
}

func TestResetForwardFlowRejectsUninitializedRepository(t *testing.T) {
	var r *Repository
	if err := r.ResetForwardFlow(20, 2000); err == nil {
		t.Fatal("expected uninitialized repository error")
	}
}

func assertForwardFlowResetValue(t *testing.T, r *Repository, query string, want int64) {
	t.Helper()
	var got int64
	if err := r.DB().Raw(query).Scan(&got).Error; err != nil {
		t.Fatalf("query %q: %v", query, err)
	}
	if got != want {
		t.Fatalf("query %q returned %d, want %d", query, got, want)
	}
}

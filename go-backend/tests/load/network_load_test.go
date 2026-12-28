package load_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"testing"
	"time"

	"go-backend/internal/authtest"
	httpserver "go-backend/internal/http"
	"go-backend/internal/http/handler"
	"go-backend/internal/http/middleware"
	"go-backend/internal/store/repo"
)

const loadNodes = 80

var loadRegions = []string{"HK", "JP", "SG", "US", "DE", "GB", "TW", "KR", "AU", "CA", "FR", "NL", "IN", "BR", "ZA", "AE", "TH", "VN", "MY", "ID"}

func percentile(values []float64, p float64) float64 {
	if len(values) == 0 {
		return 0
	}
	sorted := append([]float64(nil), values...)
	sort.Float64s(sorted)
	idx := int(float64(len(sorted))*p + 0.999999)
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return sorted[idx]
}

func seedLoadFixture(t *testing.T, n int, distributed bool) (http.Handler, *repo.Repository, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "load.db")
	r, err := repo.Open(path)
	if err != nil {
		t.Fatalf("open repo: %v", err)
	}
	t.Cleanup(func() { _ = r.Close() })
	now := time.Now().UnixMilli()
	if err := r.SetUserMustChangePassword(1, false); err != nil {
		t.Fatalf("clear must_change_password: %v", err)
	}
	db := r.DB()
	tx := db.Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	for i := 0; i < loadNodes; i++ {
		ip := fmt.Sprintf("198.51.%d.%d", 100+i/250, 10+i%250)
		if err := tx.Exec(`
			INSERT INTO node(id, name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
			VALUES(?, ?, ?, ?, ?, '', '1000-65535', '', 'v1', ?, ?, 1, '[::]', '[::]', ?)
		`, i+1, fmt.Sprintf("N%02d", i+1), fmt.Sprintf("load-secret-%d", i+1), ip, ip, now, now, i).Error; err != nil {
			t.Fatalf("insert node %d: %v", i+1, err)
		}
	}
	for i := 0; i < loadNodes; i++ {
		if err := tx.Exec(`
			INSERT INTO tunnel(id, name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
			VALUES(?, ?, 1.0, 1, 99999, ?, ?, 1, NULL, ?)
		`, i+1, fmt.Sprintf("tunnel-%d", i+1), now, now, i).Error; err != nil {
			t.Fatalf("insert tunnel %d: %v", i+1, err)
		}
		if err := tx.Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, i+1, i+1).Error; err != nil {
			t.Fatalf("insert chain %d: %v", i+1, err)
		}
	}
	for i := 0; i < n; i++ {
		fwdID := int64(i + 1)
		src := 0
		dst := (i * 37) % loadNodes
		if distributed {
			src = (i * 13) % loadNodes
			dst = (i*29 + 7) % loadNodes
		}
		if src == dst {
			dst = (dst + 1) % loadNodes
		}
		port := 20000 + (i % 30000)
		targetIP := fmt.Sprintf("198.51.%d.%d", 100+dst/250, 10+dst%250)
		if err := tx.Exec(`
			INSERT INTO forward(id, user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
			VALUES(?, 1, 'admin_user', ?, ?, ?, 'round', 0, 0, ?, ?, 1, ?)
		`, fwdID, fmt.Sprintf("Rule %d", fwdID), src+1, fmt.Sprintf("%s:443", targetIP), now, now, i).Error; err != nil {
			t.Fatalf("insert forward %d: %v", fwdID, err)
		}
		if err := tx.Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, fwdID, src+1, port).Error; err != nil {
			t.Fatalf("insert port %d: %v", fwdID, err)
		}
	}
	if err := tx.Commit().Error; err != nil {
		t.Fatal(err)
	}
	h := handler.New(r, "load-secret-jwt")
	router := httpserver.NewRouter(h, "load-secret-jwt", middleware.OriginPolicy{})
	token, err := authtest.Session(r, 1, "load-secret-jwt")
	if err != nil {
		t.Fatalf("session: %v", err)
	}
	return router, r, token
}

func TestNetworkSnapshotLoad(t *testing.T) {
	if os.Getenv("FLZX_RUN_LOAD") != "1" {
		t.Skip("set FLZX_RUN_LOAD=1 to run the acceptance load measurement")
	}
	for _, n := range []int{100, 1000, 10000} {
		for _, distributed := range []bool{false, true} {
			mode := "concentrated"
			if distributed {
				mode = "dispersed"
			}
			router, _, token := seedLoadFixture(t, n, distributed)
			body := []byte(`{}`)
			call := func() (int, float64) {
				req := httptest.NewRequest(http.MethodPost, "/api/v1/network/snapshot", bytes.NewReader(body))
				req.Header.Set("Content-Type", "application/json")
				authtest.Browser(req, token)
				rec := httptest.NewRecorder()
				start := time.Now()
				router.ServeHTTP(rec, req)
				elapsed := float64(time.Since(start).Microseconds()) / 1000
				if rec.Code != http.StatusOK {
					t.Fatalf("snapshot HTTP %d", rec.Code)
				}
				var out struct {
					Code int `json:"code"`
				}
				if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || out.Code != 0 {
					t.Fatalf("snapshot envelope code=%d err=%v body=%.200s", out.Code, err, rec.Body.String())
				}
				return rec.Body.Len(), elapsed
			}
			for i := 0; i < 2; i++ {
				call()
			}
			times := make([]float64, 0, 10)
			bytesOut := 0
			for i := 0; i < 10; i++ {
				size, ms := call()
				times = append(times, ms)
				bytesOut = size
			}
			fmt.Printf("LOAD snapshot n=%d mode=%s p50=%.1fms p95=%.1fms bytes=%d\n", n, mode, percentile(times, 0.5), percentile(times, 0.95), bytesOut)
		}
	}
}

package handler

import (
	"testing"
	"time"

	"go-backend/internal/authtest"
	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

func TestFlowStatisticsAdminAndUserPackage24hSeries(t *testing.T) {
	router, h, r, secret := setupUsersTestRouter(t)
	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatalf("admin token: %v", err)
	}

	now := time.Now()
	nowMs := now.UnixMilli()
	if err := r.DB().Exec(`INSERT INTO tunnel(name, type, flow, status, created_time, updated_time, inx) VALUES('T1', 1, 1, 1, ?, ?, 1)`, nowMs, nowMs).Error; err != nil {
		t.Fatalf("seed tunnel: %v", err)
	}
	tunnelID := mustLastInsertID(t, r, "tunnel")

	// Create normal user alice.
	createRes := postJSON(t, router, adminToken, "/api/v1/user/create", map[string]interface{}{
		"user":          "alice",
		"pwd":           "secret123",
		"status":        1,
		"expTime":       0,
		"flow":          50,
		"flowMiB":       0,
		"flowResetTime": 1,
		"num":           5,
		"tunnelIds":     []int64{tunnelID},
	})
	if createRes.Code != 0 {
		t.Fatalf("create alice: %+v", createRes)
	}
	alice, err := r.GetUserByUsername("alice")
	if err != nil || alice == nil {
		t.Fatalf("lookup alice: %v %+v", err, alice)
	}
	if err := r.DB().Model(&model.User{}).Where("id = ?", alice.ID).Update("password_changed_at", alice.PasswordChangedAt-1000).Error; err != nil {
		t.Fatalf("backdate alice password_changed_at: %v", err)
	}
	aliceToken, err := authtest.Session(r, alice.ID, secret)
	if err != nil {
		t.Fatalf("alice token: %v", err)
	}

	// Record traffic for both admin (user 1) and alice across two hours within 24h.
	twoHoursAgo := now.Add(-2 * time.Hour)
	if err := r.DB().Exec(`INSERT INTO node(id, name, secret, server_ip, port, tcp_listen_addr, udp_listen_addr, created_time, updated_time, status) VALUES(1, 'n1', 's1', '198.51.100.1', '1000-2000', '[::]', '[::]', 1000, 1000, 1)`).Error; err != nil {
		t.Fatalf("seed node: %v", err)
	}
	if err := r.DB().Exec(`INSERT INTO forward(id, user_id, user_name, name, tunnel_id, remote_addr, strategy, created_time, updated_time, status, inx) VALUES(10, 1, 'admin', 'f', ?, '192.0.2.1:80', 'round', 1000, 1000, 1, 0)`, tunnelID).Error; err != nil {
		t.Fatalf("seed forward: %v", err)
	}
	if _, err := r.ApplyTrafficAccounting([]repo.FlowUploadCounterDelta{
		{ForwardID: 10, NodeID: 1, TunnelID: tunnelID, UserID: 1, InFlow: 1000, OutFlow: 2000, BilledInFlow: 1000, BilledOutFlow: 2000},
		{UserID: alice.ID, InFlow: 500, OutFlow: 500, BilledInFlow: 500, BilledOutFlow: 500},
	}, nil, twoHoursAgo); err != nil {
		t.Fatalf("apply twoHoursAgo deltas: %v", err)
	}
	if _, err := r.ApplyTrafficAccounting([]repo.FlowUploadCounterDelta{
		{UserID: alice.ID, InFlow: 1200, OutFlow: 800, BilledInFlow: 1200, BilledOutFlow: 800},
	}, nil, now); err != nil {
		t.Fatalf("apply current hour deltas: %v", err)
	}

	// An ordinary-user session is not a valid management session.
	denied := postJSON(t, productionRouterFor(h, secret), aliceToken, "/api/v1/flow/statistics", map[string]interface{}{})
	if denied.Code == 0 {
		t.Fatalf("ordinary session reached /api/v1/flow/statistics: %+v", denied)
	}

	// Admin gets 24 hourly buckets aggregating all users.
	adminStats := postJSON(t, router, adminToken, "/api/v1/flow/statistics", map[string]interface{}{})
	if adminStats.Code != 0 {
		t.Fatalf("admin /api/v1/flow/statistics failed: %+v", adminStats)
	}
	adminPoints, ok := adminStats.Data.([]interface{})
	if !ok || len(adminPoints) != 24 {
		t.Fatalf("expected 24 hourly buckets, got %T len=%d", adminStats.Data, len(adminPoints))
	}
	var adminTotal24h float64
	for _, raw := range adminPoints {
		pt := raw.(map[string]interface{})
		adminTotal24h += pt["flow"].(float64)
	}
	if int64(adminTotal24h) != 3000 {
		t.Fatalf("expected aggregated real 24h total 3000, got %v", adminTotal24h)
	}
	lastAdminPoint := adminPoints[23].(map[string]interface{})
	if int64(lastAdminPoint["flow"].(float64)) != 0 {
		t.Fatalf("expected current hour real flow=0, got %+v", lastAdminPoint)
	}
	twoHoursAgoPoint := adminPoints[21].(map[string]interface{})
	if int64(twoHoursAgoPoint["flow"].(float64)) != 3000 {
		t.Fatalf("expected -2h bucket real flow=3000, got %+v", twoHoursAgoPoint)
	}

	// Alice gets only her own 24h traffic via /api/v1/user/package.
	pkgRes := postJSON(t, router, aliceToken, "/api/v1/user/package", map[string]interface{}{})
	if pkgRes.Code != 0 {
		t.Fatalf("alice /api/v1/user/package failed: %+v", pkgRes)
	}
	pkgData := pkgRes.Data.(map[string]interface{})
	userPoints, ok := pkgData["statisticsFlows"].([]interface{})
	if !ok || len(userPoints) != 24 {
		t.Fatalf("expected 24 user hourly buckets, got %T len=%d", pkgData["statisticsFlows"], len(userPoints))
	}
	var aliceTotal24h float64
	for _, raw := range userPoints {
		pt := raw.(map[string]interface{})
		aliceTotal24h += pt["flow"].(float64)
	}
	if int64(aliceTotal24h) != 3000 {
		t.Fatalf("expected alice 24h total 3000 (isolated from admin), got %v", aliceTotal24h)
	}

	// Verify 48h pruning job and clean background jobs start/stop lifecycle.
	expiredAt := now.Add(-50 * time.Hour)
	if err := r.DB().Create(&model.StatisticsFlow{
		UserID:      alice.ID,
		Flow:        777,
		TotalFlow:   777,
		Time:        expiredAt.Format("15:00"),
		CreatedTime: expiredAt.UnixMilli(),
	}).Error; err != nil {
		t.Fatalf("insert expired row: %v", err)
	}
	h.pruneOldStatisticsFlow(now)
	remaining, err := r.ListStatisticsFlowsSince(0)
	if err != nil {
		t.Fatalf("list remaining stats: %v", err)
	}
	for _, row := range remaining {
		if row.Flow == 777 {
			t.Fatalf("expected >48h statistics_flow row to be pruned")
		}
	}

	h.StartBackgroundJobs()
	h.StopBackgroundJobs()
}

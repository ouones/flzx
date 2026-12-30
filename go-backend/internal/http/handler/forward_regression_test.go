package handler

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"go-backend/internal/authtest"
	"go-backend/internal/http/middleware"
	"go-backend/internal/http/response"
	"go-backend/internal/kernel"
	"go-backend/internal/store/model"
	"go-backend/internal/ws"

	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestForwardStorageErrorsArePrivate(t *testing.T) {
	a, router, admin := setupForwardReconciliation(t, nil)
	db := a.h.repo.DB()
	const marker = "private-forward-storage-marker"
	var injected atomic.Int32
	fail := func(tx *gorm.DB) {
		if tx.Statement.Table == "forward" {
			injected.Add(1)
			tx.AddError(errors.New(marker))
		}
	}
	// Fail only the list SELECT. The update must reach its actual write.
	mustWriteFixture(t, db.Callback().Query().After("gorm:query").Register("test:forward-list", func(tx *gorm.DB) {
		if strings.Contains(tx.Statement.SQL.String(), "AS tunnel_name") {
			fail(tx)
		}
	}))
	mustWriteFixture(t, db.Callback().Create().Before("gorm:create").Register("test:forward-create", fail))
	mustWriteFixture(t, db.Callback().Update().Before("gorm:update").Register("test:forward-update", fail))

	create := map[string]any{"name": "new", "tunnelId": 10, "remoteAddr": "192.0.2.9:80", "inPort": 30002}
	for role, token := range map[string]string{"admin": admin, "admin2": admin} {
		for action, body := range map[string]map[string]any{
			"list":   {},
			"create": create,
			"update": {"id": 31, "name": "renamed"},
		} {
			t.Run(role+"/"+action, func(t *testing.T) {
				before := injected.Load()
				got := postJSON(t, router, token, "/api/v1/forward/"+action, body)
				if injected.Load() == before || got.Code != -2 || got.Msg != response.InternalErrorMessage || got.Data != nil {
					t.Fatalf("injected=%d, unexpected response %+v", injected.Load()-before, got)
				}
			})
		}
	}
	create["inPort"] = 30001
	got := postJSON(t, router, admin, "/api/v1/forward/create", create)
	if got.Code != -1 || !strings.Contains(got.Msg, "已被其他转发占用") {
		t.Fatalf("expected actionable port conflict, got %+v", got)
	}
}

func middlewareBrowserSession(h *Handler, secret string, next http.Handler) http.Handler {
	return middleware.BrowserSession(middleware.AuthOptions{
		BrowserClaims: h.BrowserClaims, SessionSecret: secret, GetUserAuthState: h.GetUserAuthState,
	})(next)
}

func setupForwardReconciliation(t *testing.T, reply func(cleanupAgentCommand) ws.CommandResult) (*cleanupAgent, http.Handler, string) {
	t.Helper()
	a := newCleanupAgentWithReply(t, reply)
	h := a.h
	r := h.repo
	if err := r.DB().Model(&model.Node{}).Where("id=1").Update("port", "30000-30010,31000-31010").Error; err != nil {
		t.Fatal(err)
	}
	for _, row := range []any{
		&model.NodeKernel{NodeID: 1, KernelType: kernel.TypeRealm, Version: kernel.RealmVersion, Status: kernelStatusRunning, Enabled: 1},
		&model.Tunnel{ID: 10, Name: "line", Type: 1, Status: 1},
		&model.ChainTunnel{TunnelID: 10, ChainType: "1", NodeID: 1},
		&model.Forward{ID: 31, Name: "rule", TunnelID: 10, RemoteAddr: "192.0.2.1:80", Strategy: "round", Status: 1},
		&model.ForwardPort{ForwardID: 31, NodeID: 1, Port: 30001},
	} {
		if err := r.DB().Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := r.SetUserMustChangePassword(1, false); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	h.Register(mux)
	const key = "local-review-key"
	token, err := authtest.Session(r, 1, key)
	if err != nil {
		t.Fatal(err)
	}
	return a, middlewareBrowserSession(h, key, mux), token
}

func TestDisabledTunnelBlocksCreateUpdateRedeployAndPauses(t *testing.T) {
	a, router, token := setupForwardReconciliation(t, nil)
	res := postJSON(t, router, token, "/api/v1/tunnel/update", map[string]any{
		"id": 10, "name": "line", "status": 0,
		"inNodeId": []map[string]any{{"nodeId": 1, "strategy": "round"}},
	})
	if res.Code != 0 {
		t.Fatalf("disable tunnel: %+v", res)
	}
	f, err := a.h.getForwardRecord(31)
	if err != nil || f.Status != 0 || f.PauseReason != model.ForwardPauseReasonDisabled {
		t.Fatalf("disabled tunnel did not pause existing forward: %+v %v", f, err)
	}
	if res := postJSON(t, router, token, "/api/v1/forward/create", map[string]any{"name": "new", "tunnelId": 10, "remoteAddr": "192.0.2.9:80", "inPort": 30002}); res.Code == 0 {
		t.Fatal("create succeeded on disabled tunnel")
	}
	if res := postJSON(t, router, token, "/api/v1/forward/update", map[string]any{"id": 31, "name": "renamed"}); res.Code == 0 {
		t.Fatal("update succeeded on disabled tunnel")
	}
	if res := postJSON(t, router, token, "/api/v1/forward/resume", map[string]any{"id": 31}); res.Code == 0 {
		t.Fatal("resume succeeded on disabled tunnel")
	}
	endpoints, _, err := a.h.realmNodeEndpoints(1, realmRenderOptions{})
	if err != nil || len(endpoints) != 0 {
		t.Fatalf("disabled tunnel rendered: %+v %v", endpoints, err)
	}
	if res := postJSON(t, router, token, "/api/v1/tunnel/update", map[string]any{
		"id": 10, "name": "line", "status": 1,
		"inNodeId": []map[string]any{{"nodeId": 1, "strategy": "round"}},
	}); res.Code != 0 {
		t.Fatalf("enable tunnel: %+v", res)
	}
	f, err = a.h.getForwardRecord(31)
	if err != nil || f.Status != 0 || f.PauseReason != model.ForwardPauseReasonDisabled {
		t.Fatalf("enabling tunnel resumed forward without admin action: %+v %v", f, err)
	}
	if res := postJSON(t, router, token, "/api/v1/forward/resume", map[string]any{"id": 31}); res.Code != 0 {
		t.Fatalf("manual resume after enabling tunnel: %+v", res)
	}
	f, err = a.h.getForwardRecord(31)
	if err != nil || f.Status != 1 || f.PauseReason != model.ForwardPauseReasonNone {
		t.Fatalf("manual resume did not restore forward: %+v %v", f, err)
	}
}

func TestRemovedUserAndQuotaInputsDoNotPauseOrBlockForward(t *testing.T) {
	a, router, token := setupForwardReconciliation(t, nil)
	a.h.runResetAndExpiryJob(time.Now())
	f, err := a.h.getForwardRecord(31)
	if err != nil {
		t.Fatal(err)
	}
	if f.Status != 1 || f.PauseReason == model.ForwardPauseReasonDisabled {
		t.Fatalf("scheduled jobs changed running rule: %+v", f)
	}
	if res := postJSON(t, router, token, "/api/v1/forward/resume", map[string]any{"id": 31}); res.Code != 0 {
		t.Fatalf("resume after old quota values: %+v", res)
	}
}

func TestForwardRegressionFailedUpdate(t *testing.T) {
	a, router, token := setupForwardReconciliation(t, func(cmd cleanupAgentCommand) ws.CommandResult {
		if cmd.Type == "KernelApply" && strings.Contains(string(cmd.Data), ":30002") {
			return ws.CommandResult{Message: "realm apply failed: listen tcp :30002: bind: address already in use"}
		}
		return ws.CommandResult{Success: true}
	})
	res := postJSON(t, router, token, "/api/v1/forward/update", map[string]any{"id": 31, "inPort": 30002})
	ports, err := a.h.listForwardPorts(31)
	if err != nil {
		t.Fatal(err)
	}
	cmds := a.commandsOfType("KernelApply")
	t.Logf("applies=%d API code=%d port before=30001 after=%d", len(cmds), res.Code, ports[0].Port)
	if res.Code == 0 || ports[0].Port != 30001 {
		t.Error("unsuccessful update was saved")
	}
	if len(cmds) < 2 || !strings.Contains(string(cmds[len(cmds)-1].Data), ":30001") {
		t.Fatalf("expected rollback apply restoring port 30001, got %+v", cmds)
	}
}

func TestForwardRegressionPortGap(t *testing.T) {
	a, router, _ := setupForwardReconciliation(t, nil)
	token, err := authtest.Session(a.h.repo, 1, "local-review-key")
	if err != nil {
		t.Fatal(err)
	}
	res := postJSON(t, router, token, "/api/v1/forward/create", map[string]any{"name": "gap", "tunnelId": 10, "inPort": 30500, "remoteAddr": "192.0.2.3:443"})
	t.Logf("API code=%d applies=%d", res.Code, len(a.commandsOfType("KernelApply")))
	if res.Code == 0 {
		t.Error("accepted port not in either range")
	}
	if len(a.commandsOfType("KernelApply")) != 0 {
		t.Error("invalid port triggered KernelApply")
	}
}

func TestForwardRegressionReconnect(t *testing.T) {
	a, _, _ := setupForwardReconciliation(t, nil)
	a.h.onNodeOnline(1)
	cmds := a.commandsOfType("KernelApply")
	t.Logf("one tunnel, one forward, KernelApply calls=%d", len(cmds))
	if len(cmds) != 1 {
		t.Errorf("expected exactly one deployment, got %d", len(cmds))
	}
}

func TestForwardRegressionPending(t *testing.T) {
	a, _, _ := setupForwardReconciliation(t, nil)
	if err := a.h.repo.MarkForwardPausePending(31, "quota", time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := a.h.redeployTunnelAndForwards(10); err != nil {
		t.Fatal(err)
	}
	cmds := a.commandsOfType("KernelApply")
	if len(cmds) == 0 || strings.Contains(string(cmds[len(cmds)-1].Data), ":30001") {
		t.Errorf("pending pause lost during tunnel deploy: %+v", cmds)
	}
}

func TestForwardRegressionManualPauseResume(t *testing.T) {
	a, router, token := setupForwardReconciliation(t, nil)
	initial, err := a.h.getForwardRecord(31)
	if err != nil {
		t.Fatal(err)
	}
	if err = a.h.syncForwardServices(initial); err != nil {
		t.Fatal(err)
	}
	sent := a.commandsOfType("KernelApply")
	if len(sent) != 1 || !strings.Contains(string(sent[0].Data), ":30001") {
		t.Fatal("initial service was not deployed")
	}
	res := postJSON(t, router, token, "/api/v1/forward/pause", map[string]any{"id": 31})
	f, err := a.h.getForwardRecord(31)
	if err != nil {
		t.Fatal(err)
	}
	if res.Code != 0 || f.Status != 0 || f.PauseReason != model.ForwardPauseReasonManual {
		t.Fatalf("pause failed: %+v %+v", res, f)
	}
	commands := a.commandsOfType("KernelApply")
	if len(commands) < 2 || strings.Contains(string(commands[len(commands)-1].Data), ":30001") {
		t.Fatalf("paused listener not removed: %+v", commands)
	}
	if res := postJSON(t, router, token, "/api/v1/forward/resume", map[string]any{"id": 31}); res.Code != 0 {
		t.Fatalf("resume failed: %+v", res)
	}
	a.h.onNodeOnline(1)
	commands = a.commandsOfType("KernelApply")
	if !strings.Contains(string(commands[len(commands)-1].Data), ":30001") {
		t.Fatal("resumed listener missing from render")
	}
}

func TestForwardRegressionTunnelDeletion(t *testing.T) {
	for _, op := range []string{"delete", "batch-delete", "delete-with-forwards", "batch-delete-with-forwards"} {
		t.Run(op, func(t *testing.T) {
			a, router, token := setupForwardReconciliation(t, nil)
			body := map[string]any{}
			if strings.HasPrefix(op, "batch-") {
				body["ids"] = []int64{10}
			} else {
				body["id"] = 10
			}
			if strings.HasSuffix(op, "with-forwards") {
				body["action"] = "delete_forwards"
			}
			initial := postJSON(t, router, token, "/api/v1/tunnel/"+op, body)
			if strings.HasPrefix(op, "batch-") {
				if initial.Code != 0 || initial.Data.(map[string]any)["failCount"] != float64(1) {
					t.Fatalf("unexpected rejection: %+v", initial)
				}
			} else if initial.Code == 0 {
				t.Fatal("unconfirmed cascade succeeded")
			}
			if f, e := a.h.repo.GetForwardRecord(31); e != nil || f == nil || len(a.commandsOfType("KernelApply")) != 0 {
				t.Fatal("unconfirmed deletion changed state")
			}
			preview, e := a.h.buildTunnelDeletePreview(10)
			if e != nil {
				t.Fatal(e)
			}
			body["action"] = "delete_forwards"
			path := "delete-with-forwards"
			if strings.HasPrefix(op, "batch-") {
				path = "batch-delete-with-forwards"
				body["previewVersions"] = map[int64]string{10: preview.PreviewVersion}
			} else {
				body["previewVersion"] = preview.PreviewVersion
			}
			res := postJSON(t, router, token, "/api/v1/tunnel/"+path, body)
			fwd, err := a.h.repo.GetForwardRecord(31)
			if err != nil || res.Code != 0 || fwd != nil {
				t.Fatalf("delete failed: %+v fwd=%+v err=%v", res, fwd, err)
			}
			cmds := a.commandsOfType("KernelApply")
			if len(cmds) != 1 || strings.Contains(string(cmds[0].Data), ":30001") || !strings.Contains(string(cmds[0].Data), `"enabled":false`) {
				t.Fatalf("missing realm cleanup: %+v", cmds)
			}
		})
	}
}

func TestForwardCleanupRetriesRejectedTunnelDelete(t *testing.T) {
	a, _, _ := setupForwardReconciliation(t, nil)
	r := a.h.repo
	if err := r.DB().Exec("CREATE TRIGGER reject_delete BEFORE DELETE ON forward_port BEGIN SELECT RAISE(FAIL,'blocked'); END").Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DeleteTunnelCascade(10); err == nil {
		t.Fatal("expected rollback")
	}
	if rows, err := r.PendingForwardCleanups(1); err != nil || len(rows) != 0 {
		t.Fatalf("failed delete queued cleanup: %+v %v", rows, err)
	}
	if err := r.DB().Exec("DROP TRIGGER reject_delete").Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DeleteTunnelCascade(10); err != nil {
		t.Fatal(err)
	}
	if err := a.h.flushForwardCleanups(1); err != nil {
		t.Fatal(err)
	}
	if rows, err := r.PendingForwardCleanups(1); err != nil || len(rows) != 0 {
		t.Fatalf("cleanup not cleared: %+v %v", rows, err)
	}
}

func TestForwardCleanupSurvivesOfflineTunnelDeletion(t *testing.T) {
	a, _, _ := setupForwardReconciliation(t, nil)
	// Perform the deletion without a WebSocket server, then reconnect to
	// the same repository after both the grant and forward have gone.
	offline := &Handler{repo: a.h.repo}
	preview, err := offline.buildTunnelDeletePreview(10)
	if err != nil {
		t.Fatal(err)
	}
	if err := offline.deleteTunnelByID(10, preview.PreviewVersion); err != nil {
		t.Fatal(err)
	}
	if cmds := a.commandsOfType("KernelApply"); len(cmds) != 0 {
		t.Fatal("sent to offline node")
	}
	a.h.onNodeOnline(1)
	cmds := a.commandsOfType("KernelApply")
	if len(cmds) == 0 || strings.Contains(string(cmds[len(cmds)-1].Data), ":30001") || !strings.Contains(string(cmds[len(cmds)-1].Data), `"enabled":false`) {
		t.Fatalf("did not reconcile after reconnect: %+v", cmds)
	}
	if rows, err := a.h.repo.PendingForwardCleanups(1); err != nil || len(rows) != 0 {
		t.Fatalf("pending cleanup not cleared after reconnect: %+v %v", rows, err)
	}
}

func TestForwardPendingRealmEndpointIsExcluded(t *testing.T) {
	a, _, _ := setupForwardReconciliation(t, nil)
	if endpoints, _, err := a.h.realmNodeEndpoints(1, realmRenderOptions{}); err != nil || len(endpoints) != 1 {
		t.Fatalf("initial endpoints: %+v %v", endpoints, err)
	}
	if err := a.h.repo.MarkForwardPausePending(31, model.ForwardPauseReasonDisabled, time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if endpoints, _, err := a.h.realmNodeEndpoints(1, realmRenderOptions{}); err != nil || len(endpoints) != 0 {
		t.Fatalf("pending endpoint rendered: %+v %v", endpoints, err)
	}
}

func TestForwardRegressionMultiEntryRename(t *testing.T) {
	a, router, token := setupForwardReconciliation(t, nil)
	db := a.h.repo.DB()
	for _, row := range []any{
		&model.Node{ID: 2, Name: "other", Secret: "other-test-node", ServerIP: "192.0.2.2", Port: "32000", Status: 0},
		&model.ChainTunnel{TunnelID: 10, ChainType: "1", NodeID: 2},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := a.h.syncTunnelForwardsEntryPortsWithRepo(a.h.repo, 10, []int64{1, 2}); err != nil {
		t.Fatal(err)
	}
	summary := postJSON(t, router, token, "/api/v1/tunnel/list", map[string]any{})
	if summary.Code != 0 {
		t.Fatal(summary)
	}
	item := summary.Data.([]any)[0].(map[string]any)
	_ = item

	if p := a.h.pickTunnelPort(10); p != 0 {
		t.Fatalf("picked unavailable port %d", p)
	}
	ports, err := a.h.listForwardPorts(31)
	if err != nil || len(ports) != 2 {
		t.Fatalf("setup ports: %+v %v", ports, err)
	}
	res := postJSON(t, router, token, "/api/v1/forward/update", map[string]any{"id": 31, "name": "renamed"})
	t.Logf("ports=%+v rename code=%d msg=%q", ports, res.Code, res.Msg)
	after, err := a.h.listForwardPorts(31)
	if err != nil || res.Code != 0 || len(after) != 2 || after[0].Port != ports[0].Port || after[1].Port != ports[1].Port {
		t.Fatalf("rename changed ports: %v %+v", err, after)
	}
}

type forwardQueryCounter struct {
	logger.Interface
	selects int
}

func (c *forwardQueryCounter) Trace(ctx context.Context, begin time.Time, fc func() (string, int64), err error) {
	q, _ := fc()
	if strings.HasPrefix(strings.ToUpper(strings.TrimSpace(q)), "SELECT") {
		c.selects++
	}
}

func TestForwardRegressionListQueries(t *testing.T) {
	a, router, token := setupForwardReconciliation(t, nil)
	db := a.h.repo.DB()
	var baseline int
	for _, n := range []int{1, 51} {
		for i := len(a.commandsOfType("KernelApply")); i < 0; i++ {
		}
		if n > 1 {
			for i := 1; i < n; i++ {
				if err := db.Create(&model.Forward{ID: 100 + int64(i), Name: "other", TunnelID: 10, RemoteAddr: "192.0.2.1:80", Status: 1}).Error; err != nil {
					t.Fatal(err)
				}
			}
		}
		counter := &forwardQueryCounter{Interface: db.Logger}
		old := db.Logger
		db.Logger = counter
		res := postJSON(t, router, token, "/api/v1/forward/list", map[string]any{})
		db.Logger = old
		if res.Code != 0 {
			t.Fatalf("unexpected response: %+v", res)
		}
		rows := res.Data.([]any)
		if n == 1 {
			baseline = counter.selects
			if len(rows) != 1 {
				t.Fatalf("unexpected rows: %d", len(rows))
			}
			continue
		}
		if len(rows) != n {
			t.Fatalf("admin should see all rules: got %d want %d", len(rows), n)
		}
		if counter.selects > baseline {
			t.Errorf("list queries scale with rule count: %d > %d", counter.selects, baseline)
		}
	}
}

func TestForwardRegressionRejectedUpdateRollsBack(t *testing.T) {
	a, router, token := setupForwardReconciliation(t, func(cmd cleanupAgentCommand) ws.CommandResult {
		if cmd.Type == "KernelApply" && strings.Contains(string(cmd.Data), "192.0.2.2:443") {
			return ws.CommandResult{Message: "simulated update failure"}
		}
		return ws.CommandResult{Success: true}
	})
	get := func() model.Forward {
		var f model.Forward
		if err := a.h.repo.DB().First(&f, 31).Error; err != nil {
			t.Fatal(err)
		}
		return f
	}
	before := get()
	res := postJSON(t, router, token, "/api/v1/forward/update", map[string]any{"id": 31, "remoteAddr": "192.0.2.2:443"})
	after := get()
	t.Logf("code=%d before=%s after=%s updatedTime changed=%v", res.Code, before.RemoteAddr, after.RemoteAddr, before.UpdatedTime != after.UpdatedTime)
	if res.Code == 0 || before.RemoteAddr != after.RemoteAddr {
		t.Fatal("expected failed update followed by rollback")
	}
}

func TestForwardMonthlyResetLeavesManualPausedRulePaused(t *testing.T) {
	a, _, _ := setupForwardReconciliation(t, nil)
	now := time.Date(2026, 12, 1, 0, 0, 5, 0, time.Local)
	r := a.h.repo
	if err := r.UpdateForwardStatusWithReason(31, 0, model.ForwardPauseReasonManual, now.Add(-time.Hour).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Create(&model.Forward{
		ID: 32, Name: "manual", TunnelID: 10,
		RemoteAddr: "192.0.2.1:81", Strategy: "round", Status: 0, PauseReason: model.ForwardPauseReasonManual}).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Create(&model.ForwardPort{ForwardID: 32, NodeID: 1, Port: 30002}).Error; err != nil {
		t.Fatal(err)
	}
	// Maintenance never resumes or pauses manually controlled rules.
	a.h.runResetAndExpiryJob(now)
	a.h.onNodeOnline(1)
	for _, id := range []int64{31, 32} {
		f, err := a.h.getForwardRecord(id)
		if err != nil || f.Status != 0 || f.PauseReason != model.ForwardPauseReasonManual {
			t.Fatalf("manual pause changed for %d: %+v %v", id, f, err)
		}
	}
}

func TestForwardUpdateSwitchTunnelEmptyPortAutoAllocates(t *testing.T) {
	a, router, token := setupForwardReconciliation(t, nil)
	db := a.h.repo.DB()
	for _, row := range []any{
		&model.Node{ID: 2, Name: "other", Secret: "other-test-node", ServerIP: "192.0.2.2", Port: "32000-32005", Status: 0},
		&model.Tunnel{ID: 11, Name: "target", Type: 1, Status: 1},
		&model.ChainTunnel{TunnelID: 11, ChainType: "1", NodeID: 2},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}

	// Explicitly requesting an out-of-range port on the target tunnel must still fail.
	bad := postJSON(t, router, token, "/api/v1/forward/update", map[string]any{"id": 31, "tunnelId": 11, "inPort": 30001})
	if bad.Code == 0 {
		t.Fatal("expected explicit out-of-range port on target tunnel to fail")
	}

	// Clearing inPort (null) while switching tunnels auto-allocates from the target tunnel range.
	ok := postJSON(t, router, token, "/api/v1/forward/update", map[string]any{"id": 31, "tunnelId": 11, "inPort": nil})
	if ok.Code != 0 {
		t.Fatalf("expected auto-allocated migration to succeed, got %+v", ok)
	}
	ports, err := a.h.listForwardPorts(31)
	if err != nil || len(ports) != 1 || ports[0].NodeID != 2 || ports[0].Port < 32000 || ports[0].Port > 32005 {
		t.Fatalf("unexpected migrated ports: %+v err=%v", ports, err)
	}
}

func TestNodePortSpecValidationAndEmptySegments(t *testing.T) {
	_, router, token := setupForwardReconciliation(t, nil)
	if res := postJSON(t, router, token, "/api/v1/node/create", map[string]any{
		"name": "bad-port-node", "serverIp": "192.0.2.9", "port": "100-99",
	}); res.Code == 0 {
		t.Fatal("expected invalid node port range to be rejected")
	}
	if res := postJSON(t, router, token, "/api/v1/node/create", map[string]any{
		"name": "comma-only-node", "serverIp": "192.0.2.9", "port": ",",
	}); res.Code == 0 {
		t.Fatal("expected comma-only node port spec to be rejected")
	}
	if res := postJSON(t, router, token, "/api/v1/node/create", map[string]any{
		"name": "trailing-comma-node", "serverIp": "192.0.2.10", "port": "30000-30010,31000,",
	}); res.Code != 0 {
		t.Fatalf("expected trailing-comma port spec to succeed, got %+v", res)
	}
}

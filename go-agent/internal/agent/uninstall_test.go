package agent

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The Agent must never delete protected files itself. The updater's tests
// cover removal of the installation and services by the independent worker.
func fakeInstall(t *testing.T) string {
	t.Helper()
	oldDir, oldSchedule := ServiceStateDir, uninstallSchedule
	oldKernels, oldExit := uninstallKernels, uninstallExit
	t.Cleanup(func() {
		ServiceStateDir, uninstallSchedule = oldDir, oldSchedule
		uninstallKernels, uninstallExit = oldKernels, oldExit
	})
	t.Setenv("FLZX_AGENT_CONTAINER", "0")
	dir := filepath.Join(t.TempDir(), "flzx-agent")
	ServiceStateDir = dir
	if err := os.MkdirAll(filepath.Join(dir, "bin"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"flzx-agent", "config.json", "bin/realm"} {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte("protected"), 0600); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if b, err := os.ReadFile(path); err != nil || string(b) != "protected" {
				t.Errorf("agent modified protected file %s", path)
			}
		})
	}
	marker := filepath.Join(dir, uninstallMarker)
	if err := os.WriteFile(marker, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if AgentUninstalled() {
		t.Fatal("empty marker revoked the node")
	}
	return marker
}

func TestIsolatedAgentUninstall(t *testing.T) {
	for _, tc := range []struct {
		name, mode        string
		container, worker bool
	}{
		{"worker", "scheduled", false, true},
		{"no-updater", "manual", false, false},
		{"container", "manual", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			marker := fakeInstall(t)
			if tc.container {
				t.Setenv("FLZX_AGENT_CONTAINER", "1")
			}
			w, panel := newTCPPingTestReporter(t)
			w.version = "test"
			w.startTCPPingWorkers()
			calls, stopped, exited := 0, false, false
			uninstallSchedule = func(path, version string) (bool, error) {
				calls++
				if tc.container || path != filepath.Dir(marker) || version != w.version {
					t.Fatal("unexpected host removal request")
				}
				if tc.worker {
					return true, os.WriteFile(marker, []byte("worker"), 0600)
				}
				return false, nil
			}
			uninstallKernels = func() error {
				if w.ctx.Err() == nil || !AgentUninstalled() {
					t.Fatal("kernel cleanup before revocation and disconnection")
				}
				if w.uninstallMu.TryLock() {
					w.uninstallMu.Unlock()
					t.Fatal("SIGTERM could interrupt kernel cleanup")
				}
				stopped = true
				return nil
			}
			uninstallExit = func(code int) {
				if code != 0 || !stopped {
					t.Fatal("unexpected exit before kernel cleanup")
				}
				exited = true
			}

			w.routeCommand(w.ctx, CommandMessage{Type: "UninstallAgent", RequestId: "retire"})
			var response struct {
				CommandResponse
				Data map[string]string `json:"data"`
			}
			readEncryptedPanelJSON(t, panel, w, &response)
			if !response.Success || response.Type != "UninstallAgentResponse" || response.RequestId != "retire" || response.Data["mode"] != tc.mode {
				t.Fatalf("unexpected uninstall reply: %+v", response)
			}
			if !stopped || exited == tc.worker {
				t.Fatalf("stopped %v, exited %v", stopped, exited)
			}
			if !w.uninstallMu.TryLock() {
				t.Fatal("shutdown still blocked after cleanup")
			}
			w.uninstallMu.Unlock()
			if b, _ := os.ReadFile(marker); tc.worker && string(b) != "worker" {
				t.Fatal("agent replaced worker's marker")
			}
			if _, err := w.handleUninstallAgent(); err == nil || calls > 1 || (!tc.container && calls == 0) {
				t.Fatalf("duplicate uninstall err=%v, updater requests=%d", err, calls)
			}
		})
	}
}

func TestAgentUninstallRejected(t *testing.T) {
	for _, tc := range []struct {
		name, wantError string
		data            any
	}{
		{"foreign-directory", "不接受参数", map[string]string{"dir": "/etc"}},
		{"unsupported", "不支持自动卸载", nil},
		{"upgrade-in-progress", "busy", nil},
		{"marker-write-failed", "保存节点停用标记失败", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			marker := fakeInstall(t)
			switch tc.name {
			case "unsupported":
				ServiceStateDir = ""
			case "marker-write-failed":
				t.Setenv("FLZX_AGENT_CONTAINER", "1")
				ServiceStateDir = filepath.Join(ServiceStateDir, "missing")
			}
			uninstallSchedule = func(string, string) (bool, error) {
				if tc.name != "upgrade-in-progress" {
					t.Fatal("unexpected updater request")
				}
				return false, errors.New("busy")
			}
			uninstallKernels = func() error { t.Fatal("stopped a working node"); return nil }
			uninstallExit = func(int) { t.Fatal("exited after rejecting uninstall") }
			w, panel := newTCPPingTestReporter(t)
			w.routeCommand(w.ctx, CommandMessage{Type: "UninstallAgent", Data: tc.data})
			var response CommandResponse
			readEncryptedPanelJSON(t, panel, w, &response)
			if response.Success || !strings.Contains(response.Message, tc.wantError) {
				t.Fatalf("unexpected uninstall reply: %+v", response)
			}
			if b, err := os.ReadFile(marker); err != nil || len(b) != 0 || w.ctx.Err() != nil || !w.uninstallMu.TryLock() {
				t.Fatal("failed request disabled node or blocked retries")
			}
			w.uninstallMu.Unlock()
		})
	}
}

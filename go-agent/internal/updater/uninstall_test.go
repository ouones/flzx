package updater

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestRemovalRequiresMatchingTicket(t *testing.T) {
	dir := t.TempDir()
	marker := filepath.Join(dir, ".uninstalled")
	if err := os.WriteFile(marker, nil, 0600); err != nil {
		t.Fatal(err)
	}
	var staleJob string
	for _, failure := range []bool{true, false} {
		err := dispatchRemoval(dir, func(_ context.Context, ticket string) error {
			staleJob = filepath.Join(dir, ticket)
			if failure {
				return errors.New("launch failed")
			}
			return nil
		}, 50*time.Millisecond)
		if err == nil {
			t.Fatal("missing worker reported success")
		}
		if err := os.Rename(staleJob, marker); !os.IsNotExist(err) {
			t.Fatal("expired launch was allowed to proceed")
		}
		if b, err := os.ReadFile(marker); err != nil || len(b) != 0 {
			t.Fatal("failed launch revoked the agent")
		}
	}

	if err := dispatchRemoval(dir, func(_ context.Context, ticket string) error {
		return os.Remove(filepath.Join(dir, ticket))
	}, time.Second); err == nil {
		t.Fatal("stale marker accepted")
	}
	if err := dispatchRemoval(dir, func(_ context.Context, ticket string) error {
		return os.Rename(filepath.Join(dir, ticket), marker)
	}, time.Second); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(marker); err != nil || string(b) != "revoked\n" {
		t.Fatal("missing durable revocation")
	}
}

func TestRemovalServiceIdentity(t *testing.T) {
	h := removalHost{systemd: true}
	const agent = "/etc/flzx-agent/flzx-agent"
	for _, bad := range []string{"#ExecStart=" + agent, "ExecStart=" + agent + "-other", "ExecStart=" + agent + " -updater", "ExecStart=" + agent + "\nExecStart=/bin/other"} {
		if h.ownsService("flzx-agent", bad) {
			t.Fatal(bad)
		}
	}
	if !h.ownsService("flzx-updater", " ExecStart = \""+agent+"\"  -updater\n") || !(removalHost{}).ownsService("flzx-agent", "command='"+agent+"'") {
		t.Fatal("rejected FLZX service")
	}
}

func TestRemovalMountGuard(t *testing.T) {
	for _, path := range []string{"/etc/flzx-agent", "/etc/flzx-agent/realm-state", "/etc/flzx-agent/nested/volume", "/etc/flzx-agent2", "/etc"} {
		err := checkMounts("10 1 0:1 / " + path + " rw - ext4 /dev/example rw")
		if (err != nil) != (path != "/etc" && path != "/etc/flzx-agent2") {
			t.Errorf("mount %s: %v", path, err)
		}
	}
}

func removalFixture(t *testing.T, h removalHost) []string {
	t.Helper()
	dir := filepath.Join(h.etc, "flzx-agent")
	files := []string{filepath.Join(dir, "flzx-agent"), filepath.Join(dir, "config.json"),
		filepath.Join(dir, "bin", "realm"), filepath.Join(dir, "meter-state", "nft.json"),
		filepath.Join(dir, "realm-state", "state.json"), h.unit("flzx-agent"), h.unit("flzx-updater")}
	for _, path := range append(files, filepath.Join(h.etc, "keep")) {
		if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return files
}

func checkRemoval(t *testing.T, etc string, files []string, keep bool) {
	t.Helper()
	for _, path := range append(files, filepath.Join(etc, "flzx-agent")) {
		if _, err := os.Lstat(path); keep && err != nil || !keep && !os.IsNotExist(err) {
			t.Errorf("unexpected state of %s: %v", path, err)
		}
	}
	if b, err := os.ReadFile(filepath.Join(etc, "keep")); err != nil || string(b) != "fixture" {
		t.Fatal("unrelated file was modified")
	}
}

// Exercise both service managers with stub commands and a temporary /etc.
// No test can call a host service, alter accounts or modify the firewall.
func TestRemovalCleansOnlyInstalledServicesAndData(t *testing.T) {
	for _, tc := range []struct {
		name                             string
		systemd, stopFails, accountFails bool
	}{
		{"systemd", true, false, false},
		{"openrc", false, false, false},
		{"still-running", true, true, false},
		{"account-failure", false, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			etc := t.TempDir()
			dir := filepath.Join(etc, "flzx-agent")
			config := filepath.Join(dir, "config.json")
			var calls []string
			host := removalHost{etc: etc, systemd: tc.systemd}
			host.run = func(name string, args ...string) ([]byte, error) {
				cmd := name + " " + strings.Join(args, " ")
				calls = append(calls, cmd)
				if tc.stopFails && strings.Contains(cmd, "stop") {
					return nil, errors.New("busy")
				}
				if cmd == "nft list tables" {
					return []byte("table inet other\ntable ip flzx_kernel\ntable inet flzx_kernel\n"), nil
				}
				return nil, nil
			}
			host.accounts = func(path string) error {
				if path != dir {
					t.Fatal("foreign account directory")
				}
				if _, err := os.Stat(config); err != nil {
					t.Fatal("account manifest removed too early")
				}
				calls = append(calls, "accounts")
				if tc.accountFails {
					return errors.New("account busy")
				}
				return nil
			}
			files := removalFixture(t, host)
			if err := host.cleanup(); (err != nil) != (tc.stopFails || tc.accountFails) {
				t.Fatalf("cleanup %v (calls %v)", err, calls)
			}
			checkRemoval(t, etc, files, tc.stopFails)
			if tc.stopFails {
				if len(calls) != 1 {
					t.Fatal(calls)
				}
				return
			}
			want := []string{"systemctl stop flzx-agent.service", "systemctl stop flzx-updater.service",
				"nft list tables", "nft delete table inet flzx_kernel", "systemctl disable flzx-agent.service",
				"systemctl disable flzx-updater.service", "systemctl daemon-reload", "accounts"}
			if !tc.systemd {
				want = []string{"rc-service flzx-agent stop", "rc-service flzx-updater stop",
					"nft list tables", "nft delete table inet flzx_kernel", "rc-update del flzx-agent default",
					"rc-update del flzx-updater default", "accounts"}
			}
			if !slices.Equal(calls, want) {
				t.Fatal(calls)
			}
		})
	}
}

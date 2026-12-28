package updater

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Run the handoff across a real process boundary. Use only a temporary
// installation and private child processes, never the host service manager.
func TestDetachedRemoval(t *testing.T) {
	if ticket := os.Getenv("FLZX_TEST_REMOVAL_TICKET"); ticket != "" {
		testRemovalWorker(t, ticket)
		return
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, manager := range []string{"systemd", "openrc"} {
		t.Run(manager, func(t *testing.T) {
			root := t.TempDir()
			etc := filepath.Join(root, "fixture")
			h := removalHost{etc: etc, systemd: manager == "systemd"}
			dir := filepath.Join(etc, binary)
			files := removalFixture(t, h)
			var ack io.WriteCloser
			var worker *exec.Cmd
			var log bytes.Buffer
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			err := dispatchRemoval(dir, func(_ context.Context, ticket string) error {
				worker = exec.CommandContext(ctx, exe, "-test.run=^TestDetachedRemoval$")
				worker.Dir = root
				worker.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
				worker.Env = []string{"FLZX_TEST_REMOVAL_TICKET=" + ticket, "FLZX_TEST_INIT=" + manager,
					"TMPDIR=" + os.TempDir(), "PATH=/usr/bin:/bin"}
				worker.Stdout, worker.Stderr = &log, &log
				var err error
				ack, err = worker.StdinPipe()
				if err != nil {
					return err
				}
				return worker.Start()
			}, 4*time.Second)
			if worker == nil || worker.Process == nil {
				t.Fatal("worker did not start", err)
			}
			ack.Close()
			if waitErr := worker.Wait(); err != nil || waitErr != nil {
				t.Fatalf("handoff %v, worker %v: %s", err, waitErr, &log)
			}
			checkRemoval(t, etc, files, false)
			t.Logf("verified %s: files 7->0, processes 2->0, unrelated file preserved", manager)
		})
	}
}

func testRemovalWorker(t *testing.T, ticket string) {
	root, err := os.Getwd()
	if err != nil || !ticketName.MatchString(ticket) || !strings.HasPrefix(root, filepath.Join(os.TempDir(), "TestDetachedRemoval")) {
		t.Fatal("invalid test root or ticket")
	}
	h := removalHost{etc: filepath.Join(root, "fixture"), systemd: os.Getenv("FLZX_TEST_INIT") == "systemd"}
	dir := filepath.Join(h.etc, binary)
	children := map[string]*exec.Cmd{}
	for _, name := range services {
		cmd := exec.Command("sleep", "20")
		cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		children[name] = cmd
		defer func() {
			if cmd.ProcessState == nil {
				_ = cmd.Process.Kill()
				_ = cmd.Wait()
			}
		}()
	}
	h.run = func(tool string, args ...string) ([]byte, error) {
		var name string
		switch {
		case tool == "systemctl" && args[0] == "stop":
			name = strings.TrimSuffix(args[1], ".service")
		case tool == "rc-service" && args[1] == "stop":
			name = args[0]
		default:
			return nil, nil
		}
		// Like the real agent, wait for the updater's reply before exiting.
		if name == binary {
			if _, err := io.Copy(io.Discard, os.Stdin); err != nil {
				return nil, err
			}
		}
		cmd := children[name]
		if cmd == nil || cmd.Process.Signal(syscall.SIGTERM) != nil {
			return nil, fmt.Errorf("could not signal fixture %s", name)
		}
		var exit *exec.ExitError
		if !errors.As(cmd.Wait(), &exit) || exit.Sys().(syscall.WaitStatus).Signal() != syscall.SIGTERM {
			return nil, errors.New("process did not terminate on SIGTERM")
		}
		delete(children, name)
		return nil, nil
	}
	h.accounts = func(string) error { return nil }
	if err := runRemoval(dir, ticket, func() error { return nil }, h.cleanup); err != nil || len(children) != 0 {
		t.Fatal(err, len(children))
	}
}

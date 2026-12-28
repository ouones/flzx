package updater

import (
	"context"
	"errors"
	"os"
	"testing"
)

// All paths, worker launches and service operations are local test doubles.
func TestUninstallSharesUpdateLockAndRejectsParameters(t *testing.T) {
	m, upgrade := testManager(t)
	req := request{Command: uninstallCommand, Version: upgrade.Version}
	for _, bad := range []request{
		{Command: uninstallCommand, Version: "stale"},
		{Command: uninstallCommand, Version: req.Version, Action: "upgrade"},
		{Command: uninstallCommand, Version: req.Version, Tag: "other"},
		{Command: uninstallCommand, Version: req.Version, JobID: upgrade.JobID},
	} {
		if _, err := m.handle(bad); err == nil {
			t.Fatal("accepted an invalid command")
		}
	}
	launch := func(_ context.Context, ticket string) error {
		return runRemoval(m.dir, ticket, func() error { return nil }, func() error { return nil })
	}
	m.launchRemoval = launch
	l, err := lock(m.path(".update.lock"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.handle(req); err == nil {
		t.Fatal("ignored an active installation")
	}
	l.Close()
	m.launchRemoval = func(context.Context, string) error {
		return errors.New("no service manager")
	}
	if _, err := m.handle(req); err == nil || m.reloading {
		t.Fatal("failed launch accepted")
	}
	if _, err := os.Stat(m.path(".uninstalled")); !os.IsNotExist(err) {
		t.Fatal("revoked on failure")
	}
	m.launchRemoval = launch
	ln, err := m.listen(uint32(os.Getgid()))
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		if c, err := ln.AcceptUnix(); err == nil {
			m.serveOne(c, uint32(os.Getuid()))
		}
	}()
	if ok, err := ScheduleUninstall(m.dir, req.Version+" (linux/amd64)"); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if _, err := m.handle(req); err == nil {
		t.Fatal("duplicate launch")
	}
	if _, err := m.handle(upgrade); err == nil {
		t.Fatal("accepted an upgrade during uninstall")
	}
}

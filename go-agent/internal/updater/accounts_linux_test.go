package updater

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

// Account commands are always simulated, even when the tests run as root.
func TestRemoveRecordedAccounts(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	path := filepath.Join(dir, "passwd")
	const record = "flzx-agent:123:456\n"
	const passwd = "flzx-agent:x:123:456::/nonexistent:/sbin/nologin\n"
	for _, tc := range []struct {
		name, records, local, flag, value, want string
	}{
		{"unknown name", "other:123:456\n", strings.ReplaceAll(passwd, "flzx-agent", "other"), "", "", ""},
		{"duplicate", record + record, passwd, "", "", ""},
		{"duplicate local", record, passwd + passwd, "", "", ""},
		{"malformed", "flzx-agent:123:456:extra\n", passwd, "", "", ""},
		{"reassigned", "flzx-agent:124:456\n", passwd, "", "", ""},
		{"different database", record, strings.ReplaceAll(passwd, ":123:", ":321:"), "", "", ""},
		{"nonlocal", record, "", "", "", ""},
		{"renamed group", record, passwd, "-gn", "users", ""},
		{"additional group", record, passwd, "-G", "456 789", ""},
		{"login shell", record, strings.ReplaceAll(passwd, "/sbin/nologin", "/bin/sh"), "", "", ""},
		{"home", record, strings.ReplaceAll(passwd, "/nonexistent", "/home/user"), "", "", ""},
		{"busybox", record, passwd, "", "", "deluser flzx-agent"},
		{"false", record, strings.ReplaceAll(passwd, "/sbin/nologin", "/bin/false"), "", "", "deluser flzx-agent"},
		{"userdel failure", record, passwd, "", "", "userdel flzx-agent"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := os.WriteFile(path, []byte(tc.local), 0600); err != nil {
				t.Fatal(err)
			}
			var fail error
			if strings.HasPrefix(tc.want, "userdel ") {
				bin := t.TempDir()
				t.Setenv("PATH", bin)
				if err := os.WriteFile(filepath.Join(bin, "userdel"), nil, 0700); err != nil {
					t.Fatal(err)
				}
				fail = errors.New("delete failed")
			}
			ids := map[string]string{"-u": "123", "-g": "456", "-gn": "flzx-agent", "-G": "456"}
			if tc.flag != "" {
				ids[tc.flag] = tc.value
			}
			var calls string
			run := func(tool string, args ...string) ([]byte, error) {
				if tool == "id" {
					return []byte(ids[args[0]] + "\n"), nil
				}
				calls += tool + " " + strings.Join(args, " ")
				return nil, fail
			}
			if err := removeRecordedAccounts(tc.records, path, run); !errors.Is(err, fail) || calls != tc.want {
				t.Fatalf("unexpected account deletion %q (%v)", calls, err)
			}
		})
	}
}

func TestManagedAccountRecordSafety(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	if err := removeManagedAccounts(dir); err != nil {
		t.Fatalf("legacy install: %v", err)
	}
	for _, id := range []string{"", "0", "01", "+3", "-2", "1 ", "4294967295", "4294967296"} {
		if validAccountID(id) {
			t.Fatalf("accepted unsafe ID %q", id)
		}
	}
	if err := os.Chmod(dir, 0755); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, ".managed-accounts")
	other := filepath.Join(dir, "other")
	if err := os.WriteFile(other, nil, 0600); err != nil {
		t.Fatal(err)
	}
	for _, create := range []func() error{
		func() error { return os.Symlink(other, file) },
		func() error { return os.Link(other, file) },
		func() error { return unix.Mkfifo(file, 0600) },
		func() error { return os.WriteFile(file, nil, 0700) },
	} {
		if err := create(); err != nil {
			t.Fatal(err)
		}
		if err := removeManagedAccounts(dir); err == nil {
			t.Fatal("untrusted account record accepted")
		}
		if err := os.Remove(file); err != nil {
			t.Fatal(err)
		}
	}
}

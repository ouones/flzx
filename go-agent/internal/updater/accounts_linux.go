package updater

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

// Older installations have no ownership record. Never infer ownership from
// the service names alone or follow links to another installation's records.
func removeManagedAccounts(dir string) error {
	parent, err := unix.Open(dir, unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	defer unix.Close(parent)
	fd, err := unix.Openat(parent, ".managed-accounts", unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC|unix.O_NOCTTY, 0)
	if errors.Is(err, unix.ENOENT) {
		return nil
	}
	if err != nil {
		return err
	}
	file := os.NewFile(uintptr(fd), ".managed-accounts")
	defer file.Close()
	var d, f unix.Stat_t
	if unix.Fstat(parent, &d) != nil || d.Uid != 0 || d.Mode != unix.S_IFDIR|0755 ||
		unix.Fstat(fd, &f) != nil || f.Uid != 0 || f.Gid != 0 || f.Mode != unix.S_IFREG|0600 || f.Nlink != 1 {
		return errors.New("账户记录不可信，已保留系统账户")
	}
	records, err := io.ReadAll(io.LimitReader(file, 4097))
	if err != nil || len(records) > 4096 {
		return errors.New("无法读取专用账户记录")
	}
	return removeRecordedAccounts(string(records), "/etc/passwd", runHostCommand)
}

func uniqueAccountEntry(data, name string) []string {
	var entry []string
	for line := range strings.SplitSeq(data, "\n") {
		if strings.HasPrefix(line, name+":") {
			if entry != nil {
				return nil
			}
			entry = strings.Split(line, ":")
		}
	}
	return entry
}

func validAccountID(s string) bool {
	n, err := strconv.ParseUint(s, 10, 32)
	return err == nil && n > 0 && n < 1<<32-1 && s[0] != '0'
}

var serviceShell = regexp.MustCompile(`^(/[^:]+/nologin|/bin/false)$`)

// Check both the system's current identity resolution and the local passwd
// entry. Never remove a home directory or act on user-supplied account names.
func removeRecordedAccounts(records, passwdPath string, run func(string, ...string) ([]byte, error)) error {
	remove := "userdel"
	if _, err := exec.LookPath(remove); err != nil {
		remove = "deluser"
	}
	var result error
	for _, name := range []string{"flzx-agent", "flzx-realm", "flzx-meter"} {
		record := uniqueAccountEntry(records, name)
		if len(record) != 3 || !validAccountID(record[1]) || !validAccountID(record[2]) {
			continue
		}
		uid, gid := record[1], record[2]
		matches := func(flag, expected string) bool {
			out, err := run("id", flag, name)
			return err == nil && strings.TrimSuffix(string(out), "\n") == expected
		}
		if !matches("-u", uid) || !matches("-g", gid) || !matches("-gn", name) || !matches("-G", gid) {
			continue
		}
		passwd, err := os.ReadFile(passwdPath)
		if err != nil {
			return errors.Join(result, err)
		}
		p := uniqueAccountEntry(string(passwd), name)
		if len(p) != 7 || p[2] != uid || p[3] != gid || p[5] != "/nonexistent" || !serviceShell.MatchString(p[6]) {
			continue
		}
		_, err = run(remove, name)
		result = errors.Join(result, err)
	}
	return result
}

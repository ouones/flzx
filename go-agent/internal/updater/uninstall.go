package updater

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// The worker can claim this one-use marker only after taking the install
// lock. On timeout, unlink and rename race atomically: only one can win.
func dispatchRemoval(dir string, launch func(context.Context, string) error, timeout time.Duration) error {
	f, err := os.CreateTemp(dir, ".uninstall-")
	if err != nil {
		return err
	}
	ticket := f.Name()
	defer os.Remove(ticket)
	if _, err := f.WriteString("revoked\n"); err != nil {
		f.Close()
		return err
	}
	original, err := f.Stat()
	if closeErr := f.Close(); closeErr != nil {
		return closeErr
	}
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	launchErr := launch(ctx, filepath.Base(ticket))
	for launchErr == nil && ctx.Err() == nil {
		if _, err := os.Lstat(ticket); err != nil {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	// systemd-run can time out even after the worker has started.
	os.Remove(ticket)
	marker, err := os.Lstat(filepath.Join(dir, ".uninstalled"))
	if err == nil && os.SameFile(original, marker) {
		return nil
	}
	if launchErr != nil {
		return launchErr
	}
	return errors.New("卸载任务未就绪，请检查安装锁及服务文件")
}

type removalHost struct {
	etc      string
	systemd  bool
	run      func(string, ...string) ([]byte, error)
	accounts func(string) error
}

var services = [...]string{"flzx-agent", "flzx-updater"}

func (h removalHost) unit(name string) string {
	if h.systemd {
		return filepath.Join(h.etc, "systemd", "system", name+".service")
	}
	return filepath.Join(h.etc, "init.d", name)
}

// Reject foreign service definitions and installations with bind mounts.
// RemoveAll does not follow symlinks, but would descend into mounted data.
func (h removalHost) checkInstallation(trusted func(string, bool) bool) error {
	for _, name := range services {
		path := h.unit(name)
		if !trusted(path, false) {
			return fmt.Errorf("无法确认服务文件 %s", path)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if !h.ownsService(name, string(data)) {
			return fmt.Errorf("非 FLZX 安装脚本生成的服务 %s", name)
		}
	}
	mounts, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return err
	}
	return checkMounts(string(mounts))
}

func (h removalHost) ownsService(name, unit string) bool {
	key := "ExecStart"
	if !h.systemd {
		key = "command"
	}
	found := false
	for line := range strings.SplitSeq(unit, "\n") {
		k, value, ok := strings.Cut(line, "=")
		if !ok || strings.TrimSpace(k) != key {
			continue
		}
		args := strings.Fields(value)
		if found || len(args) == 0 || strings.Trim(args[0], `"'`) != "/etc/flzx-agent/flzx-agent" ||
			h.systemd && slices.Contains(args[1:], "-updater") != (name == "flzx-updater") {
			return false
		}
		found = true
	}
	return found
}

func checkMounts(mounts string) error {
	for _, line := range strings.Split(mounts, "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 5 && (fields[4] == "/etc/flzx-agent" || strings.HasPrefix(fields[4], "/etc/flzx-agent/")) {
			return errors.New("节点目录存在独立挂载，请在宿主机手动卸载")
		}
	}
	return nil
}

func (h removalHost) cleanup() error {
	// Never remove a live installation if a stop fails.
	for _, name := range services {
		var err error
		if h.systemd {
			_, err = h.run("systemctl", "stop", name+".service")
		} else {
			_, err = h.run("rc-service", name, "stop")
		}
		if err != nil {
			return err
		}
	}
	// The metering worker normally removes the table. Retry precisely this
	// table if it survived, without affecting unrelated firewall rules.
	var warnings []error
	out, err := h.run("nft", "list", "tables")
	if err == nil {
		for _, line := range strings.Split(string(out), "\n") {
			f := strings.Fields(line)
			if len(f) >= 3 && f[0] == "table" && f[1] == "inet" && strings.Trim(f[2], `"`) == "flzx_kernel" {
				_, err = h.run("nft", "delete", "table", "inet", "flzx_kernel")
				break
			}
		}
	}
	warnings = append(warnings, err)
	for _, name := range services {
		if h.systemd {
			_, err = h.run("systemctl", "disable", name+".service")
		} else {
			_, err = h.run("rc-update", "del", name, "default")
		}
		warnings = append(warnings, err, os.Remove(h.unit(name)))
	}
	if h.systemd {
		_, err = h.run("systemctl", "daemon-reload")
		warnings = append(warnings, err)
	}
	dir := filepath.Join(h.etc, "flzx-agent")
	warnings = append(warnings, h.accounts(dir), os.RemoveAll(dir))
	return errors.Join(warnings...)
}

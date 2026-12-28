package updater

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"syscall"
	"time"
)

const helperPath = "/usr/sbin:/usr/bin:/sbin:/bin"

var ticketName = regexp.MustCompile(`^\.uninstall-[0-9]+$`)

func (m *manager) scheduleRemoval(req request) (Status, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	st := m.state.Status
	if req != (request{Command: uninstallCommand, Version: st.Version}) || m.reloading {
		return Status{}, errors.New("节点版本或卸载请求无效，请检查升级服务")
	}
	if err := dispatchRemoval(m.dir, m.launchRemoval, 4*time.Second); err != nil {
		log.Printf("无法启动卸载任务: %v", err)
		return Status{}, errors.New("卸载任务启动失败，请检查 flzx-updater 和宿主机服务后重试")
	}
	m.reloading = true
	st.Phase = "uninstalling"
	return st, nil
}

func systemdHost() bool {
	_, err := os.Stat("/run/systemd/system")
	return err == nil
}

// No network-provided arguments reach the service manager. A transient unit
// leaves the updater's read-only mount namespace and survives its shutdown.
func launchRemoval(ctx context.Context, ticket string) error {
	exe := filepath.Join(installDir, binary)
	if systemdHost() {
		cmd := exec.CommandContext(ctx, "systemd-run", "--quiet", "--collect",
			"--unit=flzx-uninstall", exe, "-uninstall-worker", ticket)
		return cmd.Run()
	}
	// OpenRC stops the two installed daemons by pidfile. Detach from their
	// session and do not inherit the updater's working directory or pipes.
	cmd := exec.Command(exe, "-uninstall-worker", ticket)
	cmd.Dir = "/"
	cmd.Env = []string{"PATH=" + helperPath}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func trustedPath(path string, dir bool) bool {
	fi, err := os.Lstat(path)
	if err != nil || fi.Sys().(*syscall.Stat_t).Uid != 0 || fi.Mode().Perm()&0022 != 0 {
		return false
	}
	if dir {
		return fi.IsDir()
	}
	return fi.Mode().IsRegular()
}

// RunUninstall only runs from the installed, root-owned binary.
func RunUninstall(ticket string) error {
	exe := filepath.Join(installDir, binary)
	if !trustedPath(installDir, true) || !trustedPath(exe, false) {
		return errors.New("无效的卸载任务或安装目录")
	}
	if err := os.Setenv("PATH", helperPath); err != nil {
		return err
	}
	host := removalHost{etc: "/etc", systemd: systemdHost(), run: runHostCommand, accounts: removeManagedAccounts}
	return runRemoval(installDir, ticket, func() error {
		running, err := os.Stat("/proc/self/exe")
		if err != nil {
			return err
		}
		if installed, err := os.Stat(exe); err != nil || !os.SameFile(running, installed) ||
			!trustedPath(filepath.Join(installDir, ticket), false) {
			return errors.New("安装程序或卸载任务已变更，卸载已取消")
		}
		return host.checkInstallation(trustedPath)
	}, host.cleanup)
}

func runRemoval(dir, ticket string, check, cleanup func() error) error {
	if !ticketName.MatchString(ticket) {
		return errors.New("无效的卸载任务")
	}
	job := filepath.Join(dir, ticket)
	defer os.Remove(job)
	l, err := lock(filepath.Join(dir, ".update.lock"))
	if err != nil {
		return errors.New("安装目录正在使用")
	}
	defer l.Close()
	if err := check(); err != nil {
		return err
	}
	if err := os.Rename(job, filepath.Join(dir, ".uninstalled")); err != nil {
		return err
	}
	if err := cleanup(); err != nil {
		return fmt.Errorf("FLZX 卸载未完成，请在宿主机核查: %w", err)
	}
	log.Print("FLZX 节点卸载完成")
	return nil
}

func runHostCommand(name string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = "/"
	cmd.Env = []string{"PATH=" + helperPath, "LC_ALL=C"}
	out, err := cmd.CombinedOutput()
	if err != nil {
		return out, fmt.Errorf("%s %v: %w", name, args, err)
	}
	return out, nil
}

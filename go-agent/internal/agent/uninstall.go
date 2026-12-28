package agent

import (
	"fmt"
	"os"
	"path/filepath"

	"flzx-agent/internal/kernel"
	"flzx-agent/internal/updater"
)

const (
	uninstallMarker    = ".uninstalled"
	uninstallScheduled = "scheduled"
	uninstallManual    = "manual"
)

// Set by the Linux service bootstrap before dropping privileges.
var ServiceStateDir string

// Tests substitute these operations to avoid touching host services.
var (
	uninstallKernels  = func() error { return kernel.Active().Uninstall() }
	uninstallExit     = os.Exit
	uninstallSchedule = updater.ScheduleUninstall
)

// AgentUninstalled checks the marker pre-created empty by the service.
func AgentUninstalled() bool {
	if ServiceStateDir == "" {
		return false
	}
	info, err := os.Stat(filepath.Join(ServiceStateDir, uninstallMarker))
	return err == nil && info.Mode().IsRegular() && info.Size() > 0
}

// The updater commits the marker only after a separate worker owns the
// installation lock. A busy or failed launch must leave the node usable.
func (w *WebSocketReporter) handleUninstallAgent() (string, error) {
	if ServiceStateDir == "" {
		return "", fmt.Errorf("当前安装不支持自动卸载，请在宿主机手动卸载")
	}
	if w.ctx.Err() != nil {
		return "", fmt.Errorf("节点已停止")
	}
	if !InContainer() {
		scheduled, err := uninstallSchedule(ServiceStateDir, w.version)
		if err != nil {
			return "", err
		}
		if scheduled {
			return uninstallScheduled, nil
		}
	}
	// Containers and installations without an updater can only revoke.
	if err := os.WriteFile(filepath.Join(ServiceStateDir, uninstallMarker), []byte("revoked\n"), 0600); err != nil {
		return "", fmt.Errorf("保存节点停用标记失败: %w", err)
	}
	return uninstallManual, nil
}

// Called after sending the reply. The command handler runs outside the
// reporter's worker group, so Stop can wait for the connection to close.
func (w *WebSocketReporter) runAgentUninstall(mode string) {
	fmt.Printf("节点已受理卸载请求，处理方式：%s\n", mode)
	w.stopWorkers()
	if err := uninstallKernels(); err != nil {
		fmt.Printf("⚠️ 清理 realm 和 nftables 规则失败: %v\n", err)
	}
	// A scheduled removal stops this process through the service manager.
	// OpenRC needs a live pidfile target until that happens.
	if mode == uninstallManual {
		uninstallExit(0)
	}
}

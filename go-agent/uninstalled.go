package main

import (
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"flzx-agent/internal/agent"
)

// idleAfterUninstall keeps an uninstalled agent's container from crash-looping
// under its restart policy until someone removes the container.
func idleAfterUninstall() {
	if !agent.InContainer() {
		fmt.Println("节点已停用，不再连接面板。如有残留，请在宿主机运行 install.sh 选择 2 卸载。")
		os.Exit(0)
	}
	fmt.Println("容器节点已停用，不再连接面板。请在宿主机移除容器并清理专用数据卷。")
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop
	os.Exit(0)
}

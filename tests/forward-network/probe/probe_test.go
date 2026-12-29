package agent

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"sync/atomic"
	"testing"
	"time"
)

func TestNetworkValidation(t *testing.T) {
	for _, mode := range []string{"direct", "one", "two", "proxy-v1", "closed-downstream"} {
		t.Run(mode, func(t *testing.T) {
			nextPort := 21003
			listen := func() net.Listener {
				l, e := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", nextPort))
				nextPort--
				if e != nil {
					t.Fatal(e)
				}
				return l
			}
			var connections, payload atomic.Int64
			sink := listen()
			defer sink.Close()
			target := sink.Addr().String()
			if mode == "closed-downstream" {
				sink.Close()
			}
			go func() {
				for {
					c, e := sink.Accept()
					if e != nil {
						return
					}
					connections.Add(1)
					c.SetReadDeadline(time.Now().Add(time.Second))
					n, _ := io.Copy(io.Discard, c)
					payload.Add(n)
					c.Close()
				}
			}()
			hops := 1
			if mode == "two" {
				hops = 2
			}
			if mode == "direct" {
				hops = 0
			}
			for range hops {
				l := listen()
				addr := l.Addr().String()
				l.Close()
				args := []string{"-l", addr, "-r", target, "--log-level", "error"}
				if mode == "proxy-v1" {
					args = append(args, "--send-proxy", "true", "--send-proxy-version", "1")
				}
				cmd := exec.Command(os.Getenv("REALM"), args...)
				cmd.Stderr = os.Stderr
				if e := cmd.Start(); e != nil {
					t.Fatal(e)
				}
				defer func() { cmd.Process.Kill(); cmd.Wait() }()
				target = addr
				time.Sleep(300 * time.Millisecond)
			}
			port, _ := net.ResolveTCPAddr("tcp4", target)
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			ok := 0
			start := time.Now()
			for range 100 {
				_, _, e := tcpPingHost(ctx, "127.0.0.1", port.Port, 1, 3000)
				if e == nil {
					ok++
				}
				time.Sleep(10 * time.Millisecond)
			}
			elapsed := time.Since(start)
			time.Sleep(500 * time.Millisecond)
			fmt.Printf("%s OK=%d/100 accepted=%d applicationBytes=%d duration=%s\n", mode, ok, connections.Load(), payload.Load(), elapsed)
			if mode == "closed-downstream" && connections.Load() != 0 {
				t.Error("closed sink accepted connection")
			}
			if mode != "closed-downstream" && connections.Load() != 100 {
				t.Error("unexpected number of downstream connections")
			}
			if ok != 100 {
				t.Error("probe failed")
			}
		})
	}
}

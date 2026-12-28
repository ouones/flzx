package agent

import (
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"testing"

	"github.com/gorilla/websocket"
)

// TestAcceptanceNode runs the real agent reporter and local kernel manager
// against a disposable panel on loopback. Build it with go test -c and an
// overlay from the acceptance script; it is never part of the agent binary.
func TestAcceptanceNode(t *testing.T) {
	addr := strings.TrimSpace(os.Getenv("FLZX_PANEL_ADDR"))
	secret := strings.TrimSpace(os.Getenv("FLZX_NODE_SECRET"))
	if addr == "" || secret == "" {
		t.Skip("acceptance node helper requires FLZX_PANEL_ADDR and FLZX_NODE_SECRET")
	}
	wsDial = func(dialer *websocket.Dialer, rawURL string, header http.Header) (*websocket.Conn, *http.Response, error) {
		return dialer.Dial(strings.Replace(rawURL, "wss://", "ws://", 1), header)
	}
	reporter := StartWebSocketReporter(addr, secret, "acceptance (test/amd64)")
	defer reporter.Stop()
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	<-sig
}

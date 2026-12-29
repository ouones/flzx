package handler

import (
	"net"
	"reflect"
	"strings"
	"testing"
	"time"

	"go-backend/internal/store/model"
)

func TestStrictForwardTargetsRejectDomainsAndInvalidEndpoints(t *testing.T) {
	for _, target := range []string{
		"", ",\n", "public.example:443", "192.0.2.20", "192.0.2.20:0", "192.0.2.20:65536",
		"[::1]:0", "[::1]:65536", "[::1]", "::1:443", "2001:db8::1:80", "[2001:db8::1]80",
		"[192.0.2.1]:80", "192.0.2.1:80:90", "192.0.2.1:abc", "192.0.2.1:-1", "192.0.2.1:+80",
		"192.0.2.999:80", "010.0.0.1:80", "[:::]:443", "[2001:db8::1%eth0]:443",
		"192.0.2.1:80,example.com:443", "192.0.2.1:80,127.0.0.1:80:90", "192.0.2.1: 80", "192.0.2.1 :80",
	} {
		t.Run(target, func(t *testing.T) {
			if _, err := normalizeForwardRemoteAddr(target); err == nil {
				t.Fatalf("invalid target accepted: %q", target)
			}
		})
	}

	got, err := normalizeForwardRemoteAddr("192.0.2.30:80\n[2001:DB8::20]:443,[::ffff:192.0.2.1]:8443")
	want := "192.0.2.30:80,[2001:db8::20]:443,192.0.2.1:8443"
	if err != nil || got != want {
		t.Fatalf("normalize preserve order and canonical IPv6: got %q, %v", got, err)
	}
}

func TestForwardRuntimeUsesAllocatedPort(t *testing.T) {
	node := &nodeRecord{TCPListenAddr: "[::]", UDPListenAddr: "[::]"}
	for _, bind := range []string{"0.0.0.0:31000", "[::]:31000"} {
		if validateListenIP(bind) == nil {
			t.Fatalf("API should reject embedded port: %s", bind)
		}
		tcp, udp := realmListenAddrs(node, 30000, bind)
		for _, addr := range []string{tcp, udp} {
			if _, port, _ := net.SplitHostPort(addr); port != "30000" {
				t.Fatal("realm port overridden")
			}
		}
	}
	for _, ip := range []string{"", "192.0.2.1", "::1", "[2001:db8::1]"} {
		if err := validateListenIP(ip); err != nil {
			t.Fatalf("valid listen IP rejected: %q: %v", ip, err)
		}
	}
}

func TestForwardRuntimeDoesNotMutateStoredRule(t *testing.T) {
	_, h, r, _ := setupUsersTestRouter(t)
	seedSecurityUser(t, r)
	forward := &forwardRecord{UserID: 2, RemoteAddr: "192.0.2.20:443", Name: "user"}
	prepared, err := h.prepareForwardForRuntime(forward)
	if err != nil || prepared == forward || !reflect.DeepEqual(prepared, forward) {
		t.Fatalf("expected an independent runtime copy: %v", err)
	}
	prepared.RemoteAddr = "192.0.2.21:443"
	if strings.Contains(forward.RemoteAddr, ".21:") {
		t.Fatal("runtime altered the stored rule")
	}
	forward.RemoteAddr = "127.0.0.1:80"
	if _, err := h.prepareForwardForRuntime(forward); err == nil {
		t.Fatal("old unsafe user rule should be rejected during redeploy")
	}
	if _, _, err := h.prepareForwardDiagnosis(forward); err == nil {
		t.Fatal("diagnosis must reject unsafe user targets")
	}
	if err := r.DB().Create(&model.Tunnel{ID: 1, Name: "sec-tunnel", Type: 1, Flow: 1, TrafficRatio: 1, Status: 1}).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Create(&model.Forward{ID: 1, UserID: 2, UserName: "user", Name: "unsafe", TunnelID: 1, RemoteAddr: "127.0.0.1:80", Strategy: "round", Status: 0}).Error; err != nil {
		t.Fatal(err)
	}
	forward.ID = 1
	forward.TunnelID = 1
	if err := h.applyManualForwardStatusChange(forward, 1, time.Now().UnixMilli()); err == nil {
		t.Fatal("resume must reject unsafe user targets")
	}
	forward.UserID = 1
	if _, err := h.prepareForwardForRuntime(forward); err != nil {
		t.Fatalf("admin private forwarding must remain available: %v", err)
	}
}

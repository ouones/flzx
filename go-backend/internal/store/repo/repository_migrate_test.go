package repo

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	gsqlite "github.com/glebarez/sqlite"
	"go-backend/internal/store/model"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestFreshSchemaRefusesUnversionedNodeWithoutChangingIt(t *testing.T) {
	db, err := gorm.Open(gsqlite.Open(":memory:"), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() {
		sqlDB, _ := db.DB()
		if sqlDB != nil {
			_ = sqlDB.Close()
		}
	})

	if err := db.Exec(`
		CREATE TABLE node (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name VARCHAR(100) NOT NULL,
			secret VARCHAR(100) NOT NULL,
			server_ip VARCHAR(100) NOT NULL,
			port TEXT NOT NULL,
			interface_name VARCHAR(200),
			version VARCHAR(100),
			http INTEGER NOT NULL DEFAULT 0,
			tls INTEGER NOT NULL DEFAULT 0,
			socks INTEGER NOT NULL DEFAULT 0,
			created_time INTEGER NOT NULL,
			updated_time INTEGER,
			status INTEGER NOT NULL
		)
	`).Error; err != nil {
		t.Fatalf("create legacy node table: %v", err)
	}

	if err := initializeSchema(db); !errors.Is(err, ErrIncompatibleSchema) {
		t.Fatalf("expected incompatible schema, got %v", err)
	}
	if db.Migrator().HasColumn(&model.Node{}, "nft_error") || db.Migrator().HasTable(&model.User{}) {
		t.Fatal("an unversioned database was modified")
	}
}

func TestOpenPreservesUnsupportedForwardDatabase(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "legacy-forward.db")
	db, err := gorm.Open(gsqlite.Open(dbPath), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open legacy sqlite: %v", err)
	}

	if err := db.Exec(`
		CREATE TABLE forward (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL,
			user_name VARCHAR(100) NOT NULL,
			name VARCHAR(100) NOT NULL,
			tunnel_id INTEGER NOT NULL,
			remote_addr TEXT NOT NULL,
			strategy VARCHAR(100) NOT NULL DEFAULT 'round',
			in_flow INTEGER NOT NULL DEFAULT 0,
			out_flow INTEGER NOT NULL DEFAULT 0,
			created_time INTEGER NOT NULL,
			updated_time INTEGER NOT NULL,
			status INTEGER NOT NULL,
			inx INTEGER NOT NULL DEFAULT 0
		)
	`).Error; err != nil {
		t.Fatalf("create legacy forward table: %v", err)
	}
	if err := db.Exec(`
		INSERT INTO forward(id, user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
		VALUES(1, 2, 'legacy-user', 'legacy-forward', 3, '127.0.0.1:9000', 'round', 0, 0, 1, 1, 1, 0)
	`).Error; err != nil {
		t.Fatalf("insert legacy forward: %v", err)
	}
	if sqlDB, _ := db.DB(); sqlDB != nil {
		_ = sqlDB.Close()
	}

	if r, err := Open(dbPath); !errors.Is(err, ErrIncompatibleSchema) {
		if r != nil {
			_ = r.Close()
		}
		t.Fatalf("expected incompatible schema, got %v", err)
	}
	check, err := gorm.Open(gsqlite.Open(dbPath), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := check.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	var name string
	if err := check.Raw("SELECT name FROM forward WHERE id=1").Scan(&name).Error; err != nil || name != "legacy-forward" || check.Migrator().HasColumn(&model.Forward{}, "raw_in_flow") {
		t.Fatalf("existing data or schema modified: name=%q err=%v", name, err)
	}
}

func TestOpenCreatesOnlyCoreSQLiteTables(t *testing.T) {
	r, err := Open(filepath.Join(t.TempDir(), "core-tables.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = r.Close() })

	var tables []string
	if err := r.DB().Raw(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC`).Scan(&tables).Error; err != nil {
		t.Fatalf("list sqlite tables: %v", err)
	}

	want := []string{
		"browser_session",
		"chain_tunnel",
		"counter_epoch",
		"counter_stream",
		"forward",
		"forward_port",
		"forward_port_link",
		"forward_target_label",
		"login_event",
		"nft_counter_state",
		"node",
		"node_kernel",
		"node_uninstall",
		"pending_forward_cleanup",
		"pending_kernel_settlement",
		"recovery_code",
		"schema_version",
		"statistics_flow",
		"telegram_settings",
		"totp_factor",
		"traffic_flow",
		"tunnel",
		"user",
		"user_tunnel",
		"vite_config",
	}
	if !slices.Equal(tables, want) {
		t.Fatalf("tables = %v, want %v", tables, want)
	}
}

func TestOpenRestartsCurrentSchemaAndRejectsDifferentVersion(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "restart.db")
	r, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if !r.DB().Migrator().HasColumn(&model.Node{}, "nft_error") {
		t.Fatal("new node table missing nft_error")
	}
	_ = r.Close()

	r, err = Open(dbPath)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer r.Close()
	if !r.DB().Migrator().HasColumn(&model.Node{}, "nft_error") {
		t.Fatal("restart lost node.nft_error")
	}
	if err := r.CreateNode("n1", "secret", "203.0.113.1", "203.0.113.1", nil, "1000-2000", nil, nil, nil, nil, nil,
		0, 1, "[::]", "[::]", 0, nil); err != nil {
		t.Fatalf("create node: %v", err)
	}
	if err := r.DB().Exec("UPDATE schema_version SET version=?", currentSchemaVersion-1).Error; err != nil {
		t.Fatal(err)
	}
	if other, err := Open(dbPath); !errors.Is(err, ErrIncompatibleSchema) {
		if other != nil {
			_ = other.Close()
		}
		t.Fatalf("unsupported schema opened: %v", err)
	}
}

func TestGetUsedPortsOnNodeAsMapIncludesForwardPorts(t *testing.T) {
	r, err := Open(filepath.Join(t.TempDir(), "used-ports.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = r.Close() })

	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(1, 9, 44322)`).Error; err != nil {
		t.Fatalf("seed forward_port: %v", err)
	}
	if err := r.DB().Exec("INSERT INTO forward_port(forward_id, node_id, port) VALUES(2, 9, 44322)").Error; err == nil {
		t.Fatal("two rules claimed the same node and port")
	}
	if err := r.DB().Exec("INSERT INTO forward_port(forward_id, node_id, port) VALUES(2, 10, 44322)").Error; err != nil {
		t.Fatalf("same port on different nodes must be allowed: %v", err)
	}

	used, err := r.GetUsedPortsOnNodeAsMap(9)
	if err != nil {
		t.Fatalf("GetUsedPortsOnNodeAsMap: %v", err)
	}
	if !used[44322] {
		t.Fatalf("expected port 44322 to be marked used, map=%v", used)
	}
}

func TestBackupRestorePreservesForwardNetworkData(t *testing.T) {
	path := filepath.Join(t.TempDir(), "live.db")
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := r.SetUserMustChangePassword(1, false); err != nil {
		t.Fatal(err)
	}
	n := model.Node{
		Name: "restored-node", ServerIP: "203.0.113.10", Secret: "restored-secret",
		Port: "30000-39999", Status: 1, Inx: 0, CreatedTime: 1,
		ProtocolBlock: model.ProtocolBlock{BlockSOCKS: true},
	}
	if err := r.DB().Create(&n).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec("UPDATE node SET country_override = ? WHERE id = ?", "HK", n.ID).Error; err != nil {
		t.Fatal(err)
	}
	f := model.Forward{
		UserID: 1, UserName: "admin_user", Name: "restored-forward", TunnelID: 1,
		RemoteAddr: "198.51.100.8:22001", Strategy: "round", InFlow: 120, OutFlow: 80, CreatedTime: 1, UpdatedTime: 1, Status: 1}
	if err := r.DB().Create(&f).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.UpsertConfigs(map[string]string{
		LatencyAutoEnabledConfigKey:   "false",
		LatencyCheckIntervalConfigKey: "300",
	}, 1000); err != nil {
		t.Fatal(err)
	}
	if err := r.Close(); err != nil {
		t.Fatal(err)
	}

	backup := filepath.Join(t.TempDir(), "backup.db")
	for _, suffix := range []string{"", "-wal", "-shm"} {
		data, readErr := os.ReadFile(path + suffix)
		if readErr != nil {
			if os.IsNotExist(readErr) && suffix != "" {
				continue
			}
			t.Fatal(readErr)
		}
		if err := os.WriteFile(backup+suffix, data, 0o600); err != nil {
			t.Fatal(err)
		}
	}

	for _, reopened := range []string{path, backup, path} {
		r, err := Open(reopened)
		if err != nil {
			t.Fatalf("reopen %s: %v", reopened, err)
		}
		gotNode, err := r.GetNodeByID(n.ID)
		if err != nil || gotNode == nil || gotNode.Name != "restored-node" ||
			!gotNode.CountryOverride.Valid || gotNode.CountryOverride.String != "HK" || !gotNode.BlockSOCKS {
			t.Fatalf("reopen %s lost node fields: %+v err=%v", reopened, gotNode, err)
		}
		var gotForward model.Forward
		if err := r.DB().First(&gotForward, f.ID).Error; err != nil ||
			gotForward.InFlow != 120 || gotForward.OutFlow != 80 {
			t.Fatalf("reopen %s lost forward accounting: %+v err=%v", reopened, gotForward, err)
		}
		auto, interval, err := r.GetLatencySettings()
		if err != nil || auto || interval != 300 {
			t.Fatalf("reopen %s lost latency settings: auto=%v interval=%d err=%v", reopened, auto, interval, err)
		}
		if err := r.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestOpenRejectsV12DatabaseIntactAndFreshSchemaDropsBillingColumns(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v12.db")
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec("UPDATE schema_version SET version = 12").Error; err != nil {
		t.Fatal(err)
	}
	if err := r.Close(); err != nil {
		t.Fatal(err)
	}
	if other, err := Open(path); !errors.Is(err, ErrIncompatibleSchema) {
		if other != nil {
			_ = other.Close()
		}
		t.Fatalf("v12 database opened or migrated: %v", err)
	}
	// Fresh deployment has real traffic columns and none of the removed billing/quota columns.
	fresh, err := Open(filepath.Join(t.TempDir(), "fresh.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer fresh.Close()
	for _, col := range []string{"in_flow", "out_flow"} {
		for _, table := range []any{&model.Forward{}, &model.Tunnel{}, &model.Node{}} {
			if !fresh.DB().Migrator().HasColumn(table, col) {
				t.Fatalf("fresh schema missing %s on %T", col, table)
			}
		}
	}
	for _, check := range []struct {
		table any
		cols  []string
	}{
		{&model.Tunnel{}, []string{"traffic_ratio", "flow"}},
		{&model.User{}, []string{"exp_time", "flow", "flow_mib", "flow_reset_time", "flow_reset_at", "num"}},
		{&model.UserTunnel{}, []string{"num", "flow", "flow_mib", "in_flow", "out_flow", "flow_reset_time", "flow_reset_at", "exp_time"}},
		{&model.Forward{}, []string{"raw_in_flow", "raw_out_flow", "resume_pending"}},
		{&model.PendingForwardCleanup{}, []string{"previous_user_tunnel_id", "previous_traffic_ratio", "previous_tunnel_flow"}},
	} {
		for _, col := range check.cols {
			if fresh.DB().Migrator().HasColumn(check.table, col) {
				t.Fatalf("fresh schema still has removed column %s on %T", col, check.table)
			}
		}
	}
}

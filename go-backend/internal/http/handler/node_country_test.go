package handler

import (
	"path/filepath"
	"testing"
)

func TestNodeCountryOnlyEditDoesNotSyncRealm(t *testing.T) {
	t.Setenv("FLZX_GEO_DB_PATH", filepath.Join("..", "..", "geo", "testdata", "sample.mmdb"))
	a, router, tok := setupForwardReconciliation(t, nil)
	const path = "/api/v1/node/update"

	if res := postJSON(t, router, tok, path, map[string]any{"id": 1, "countryOverride": "us"}); res.Code != 0 {
		t.Fatalf("country edit failed: %+v", res)
	}
	n, err := a.h.repo.GetNodeByID(1)
	if err != nil || n == nil || !n.CountryOverride.Valid || n.CountryOverride.String != "US" {
		t.Fatalf("stored override = %+v err=%v", n, err)
	}
	if cmds := a.commandsOfType("KernelApply"); len(cmds) != 0 {
		t.Fatalf("country-only edit triggered %d realm applies", len(cmds))
	}

	// Omitted field preserves the stored override on unrelated edits.
	if res := postJSON(t, router, tok, path, map[string]any{"id": 1, "remark": "keep region"}); res.Code != 0 {
		t.Fatalf("remark edit failed: %+v", res)
	}
	n, _ = a.h.repo.GetNodeByID(1)
	if n == nil || !n.CountryOverride.Valid || n.CountryOverride.String != "US" {
		t.Fatalf("omitted countryOverride was not preserved: %+v", n)
	}
	if cmds := a.commandsOfType("KernelApply"); len(cmds) != 0 {
		t.Fatalf("metadata edit triggered %d realm applies", len(cmds))
	}

	// Invalid values leave the stored value untouched.
	for _, invalid := range []any{"USA", "ZZ", 12, true} {
		if res := postJSON(t, router, tok, path, map[string]any{"id": 1, "countryOverride": invalid}); res.Code == 0 {
			t.Fatalf("invalid override %v accepted", invalid)
		}
	}
	n, _ = a.h.repo.GetNodeByID(1)
	if n == nil || !n.CountryOverride.Valid || n.CountryOverride.String != "US" {
		t.Fatalf("invalid edit changed override: %+v", n)
	}

	if res := postJSON(t, router, tok, path, map[string]any{"id": 1, "countryOverride": ""}); res.Code != 0 {
		t.Fatalf("restore auto failed: %+v", res)
	}
	n, _ = a.h.repo.GetNodeByID(1)
	if n == nil || n.CountryOverride.Valid {
		t.Fatalf("empty countryOverride did not restore auto: %+v", n)
	}
	if cmds := a.commandsOfType("KernelApply"); len(cmds) != 0 {
		t.Fatalf("restore auto triggered %d realm applies", len(cmds))
	}

	// Stale expected values are rejected instead of overwriting a newer edit.
	if res := postJSON(t, router, tok, path, map[string]any{"id": 1, "countryOverride": "DE"}); res.Code != 0 {
		t.Fatalf("set manual again: %+v", res)
	}
	if res := postJSON(t, router, tok, path, map[string]any{
		"id": 1, "countryOverride": "SG", "expected": map[string]any{"countryOverride": "HK"},
	}); res.Code != -1 {
		t.Fatalf("stale country edit should conflict: %+v", res)
	}
	n, _ = a.h.repo.GetNodeByID(1)
	if n == nil || !n.CountryOverride.Valid || n.CountryOverride.String != "DE" {
		t.Fatalf("stale edit overwritten stored override: %+v", n)
	}
}

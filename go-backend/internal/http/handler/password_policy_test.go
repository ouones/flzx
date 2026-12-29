package handler

import (
	"strings"
	"testing"

	"go-backend/internal/authtest"
	"go-backend/internal/security"
)

func TestPasswordPolicyAppliesToAdminPasswordChange(t *testing.T) {
	router, _, r, secret := setupUsersTestRouter(t)
	admin, err := r.GetUserByID(1)
	if err != nil || admin == nil {
		t.Fatal(err)
	}
	oldHash, err := security.HashPassword("initialPass123")
	if err != nil {
		t.Fatal(err)
	}
	if err := r.UpdateUserNameAndPassword(1, "policy_admin", oldHash, 1000, admin.PasswordChangedAt); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name   string
		pwd    string
		wantOK bool
	}{
		{"spaces_rejected", "      ", false},
		{"unicode_spaces_rejected", "\t\u3000\u00a0\u0085\ufeff ", false},
		{"two_hanzi_6_bytes_rejected", "你好", false},
		{"five_hanzi_rejected", "你好世界啊", false},
		{"six_hanzi_18_bytes_accepted", "你好世界测试", true},
		{"twenty_one_ascii_accepted", strings.Repeat("a", 21), true},
	}
	currentPwd := "initialPass123"
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			token, err := authtest.Session(r, 1, secret)
			if err != nil {
				t.Fatal(err)
			}
			res := postJSON(t, router, token, "/api/v1/user/updatePassword", map[string]any{
				"newUsername":     "policy_admin",
				"currentPassword": currentPwd,
				"newPassword":     tc.pwd,
				"confirmPassword": tc.pwd,
			})
			if tc.wantOK {
				if res.Code != 0 {
					t.Fatalf("%s: expected code=0, got code=%d msg=%q", tc.name, res.Code, res.Msg)
				}
				currentPwd = tc.pwd
			} else if res.Code == 0 {
				t.Fatalf("%s: expected rejection", tc.name)
			}
		})
	}
}

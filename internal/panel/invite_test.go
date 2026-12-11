package panel

import (
	"net/http/httptest"
	"testing"
)

func signUp(t *testing.T, code, name string) int64 {
	t.Helper()
	r := httptest.NewRequest("POST", "/api/auth/register", nil)
	if err := try(func() { register(r, code, name, "correct-horse-9") }); err != nil {
		t.Fatalf("register: %v", err)
	}
	return one(db, "SELECT id FROM users WHERE username = ?", name).Int("id")
}

func TestInviteCarriesQuota(t *testing.T) {
	e := setupEnv(t)
	f := newFakeASF(t)
	cid := e.addConn(t, f, "c1")

	res := createInvite(e.admin, 1, 24, 2, nil)
	if w := res["warnings"].([]string); len(w) != 1 {
		t.Fatalf("expected a warning while no connection allows friend bots, got %v", w)
	}
	uid := signUp(t, res["code"].(string), "newfriend")
	u := &CurrentUser{ID: uid, Username: "newfriend"}
	if got := one(db, "SELECT bot_quota FROM users WHERE id = ?", uid).Int("bot_quota"); got != 2 {
		t.Fatalf("new user should get the invite's quota, got %d", got)
	}
	if info := myBotsInfo(u); info["quota"] != int64(2) || len(info["hosts"].([]M)) != 0 {
		t.Fatalf("quota visible, no hosts yet: %v", info)
	}

	setAllowUserBots(e.admin, cid, true)
	if info := myBotsInfo(u); len(info["hosts"].([]M)) != 1 {
		t.Fatalf("host should appear once allowed: %v", info)
	}
	if w := createInvite(e.admin, 1, 24, 1, nil)["warnings"].([]string); len(w) != 0 {
		t.Fatalf("no warning once a connection allows friend bots: %v", w)
	}
	if w := setUserQuota(e.admin, uid, 3); len(w) != 0 {
		t.Fatalf("no warning once allowed: %v", w)
	}

	plain := createInvite(e.admin, 1, 24, 0, nil)
	if w := plain["warnings"].([]string); len(w) != 0 {
		t.Fatalf("zero quota never warns: %v", w)
	}
	pid := signUp(t, plain["code"].(string), "plainfriend")
	if got := one(db, "SELECT bot_quota FROM users WHERE id = ?", pid).Int("bot_quota"); got != 0 {
		t.Fatalf("default quota stays 0, got %d", got)
	}
	for _, i := range listInvites() {
		if i["id"] == res["id"] && i["bot_quota"] != int64(2) {
			t.Fatalf("invite list shows the quota: %v", i)
		}
	}
	if try(func() { createInvite(e.admin, 1, 24, 51, nil) }) == nil {
		t.Fatal("quota above 50 must be rejected")
	}
}

func TestQuotaWarnsWhileClosed(t *testing.T) {
	e := setupEnv(t)
	if w := setUserQuota(e.admin, e.friend.ID, 1); len(w) != 1 {
		t.Fatalf("expected a warning, got %v", w)
	}
	if w := setUserQuota(e.admin, e.friend.ID, 0); len(w) != 0 {
		t.Fatalf("taking quota away doesn't warn: %v", w)
	}
}

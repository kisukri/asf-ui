package panel

import (
	"errors"
	"net/http/httptest"
	"os"
	"testing"
)

func TestCoverCache(t *testing.T) {
	setupEnv(t)
	cfg.SteamNameLookup = true
	fetchNameFn = func(int64, string) (string, error) { return "Some Game", nil }
	calls := 0
	var result error
	old := fetchCoverFn
	t.Cleanup(func() { fetchCoverFn = old })
	fetchCoverFn = func(int64) (*blob, error) {
		calls++
		if result != nil {
			return nil, result
		}
		return &blob{Type: "image/jpeg", Data: []byte("jpg")}, nil
	}
	c := &ctx{r: httptest.NewRequest("GET", "/", nil), user: &CurrentUser{ID: 1}}
	for range 2 {
		if b := cover(c, 730); b == nil || string(b.Data) != "jpg" || b.Type != "image/jpeg" {
			t.Fatalf("cover: %+v", b)
		}
	}
	if cachedNames(db, []int64{730})[730] != "Some Game" {
		t.Fatal("the name is filled in along with the cover")
	}
	if calls != 1 {
		t.Fatalf("second read must come from the cache, fetched %d times", calls)
	}

	exec(db, "UPDATE app_covers SET expires_at = 0")
	result = errors.New("down")
	if b := cover(c, 730); b == nil || string(b.Data) != "jpg" {
		t.Fatal("an old cover stays when steam is down")
	}

	result = errNoCover
	calls = 0
	for range 2 {
		if cover(c, 999) != nil {
			t.Fatal("no cover expected")
		}
	}
	if calls != 1 {
		t.Fatalf("misses must be cached, fetched %d times", calls)
	}

	cfg.SteamNameLookup = false
	calls = 0
	if cover(c, 440) != nil || calls != 0 {
		t.Fatal("lookups are off")
	}
}

func TestHeaderImageOnlyFromSteam(t *testing.T) {
	ok := `{"10":{"success":true,"data":{"header_image":"https://shared.akamai.steamstatic.com/a/header.jpg?t=1"}}}`
	if u, err := headerImage([]byte(ok), 10); err != nil || u == "" {
		t.Fatal(u, err)
	}
	for _, bad := range []string{
		`{"10":{"success":false}}`, `{"10":{"success":true,"data":[]}}`, `nope`,
		`{"10":{"data":{"header_image":"http://127.0.0.1/a.jpg"}}}`,
		`{"10":{"data":{"header_image":"https://steamstatic.com.evil.test/a.jpg"}}}`,
	} {
		if _, err := headerImage([]byte(bad), 10); !errors.Is(err, errNoCover) {
			t.Fatalf("%s accepted", bad)
		}
	}
}

func TestCoverNeedsLogin(t *testing.T) {
	setupEnv(t)
	w := httptest.NewRecorder()
	newRouter(os.DirFS("../../static")).ServeHTTP(w, httptest.NewRequest("GET", "/api/apps/730/cover", nil))
	if w.Code != 401 {
		t.Fatal(w.Code)
	}
}

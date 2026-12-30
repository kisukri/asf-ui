package panel

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeBot struct {
	Connected  bool
	Paused     bool
	Cards      int
	Idle       []int64
	Status     int
	CustomIdle any
	CustomFarm any
	Login      *fakeLogin
}

type fakeASF struct {
	mu                sync.Mutex
	bots              map[string]*fakeBot
	writes            int
	getDelay          time.Duration
	writeMode         string
	failGetAfterWrite bool
	lostEnabled       bool
	renames           int
	skip              map[string][]string
	refuseSkip        bool
	headless          bool
	onCreate          func() *fakeBot
	intercept         func(http.ResponseWriter, *http.Request) bool
	srv               *httptest.Server
}

const fakePassword = "fake-ipc-pw"

// what asf does between Start and being logged on
type fakeLogin struct {
	guard    int
	code     string
	required int
	inputs   map[int]string
	mails    int
	qr       bool
	account  string
	want     string
	tries    int
}

func (f *fakeASF) start(b *fakeBot) {
	l := b.Login
	if l == nil {
		b.Connected = true
		return
	}
	if code := l.inputs[l.guard]; code != "" {
		delete(l.inputs, l.guard)
		if b.Connected = code == l.code; !b.Connected {
			l.required = l.guard
		}
		return
	}
	if !f.headless {
		answer := l.inputs[inputQrLogin]
		delete(l.inputs, inputQrLogin)
		if answer == "" {
			l.required = inputQrLogin
			return
		}
		if answer == "Y" {
			l.qr = true
			return
		}
	}
	l.tries++
	if l.want != "" && l.account != l.want {
		l.required = 0
		if !f.headless {
			l.required = inputQrLogin
		}
		return
	}
	l.required = l.guard
	l.mails++
}

// just enough of asf's ipc to poke at the edge cases
func newFakeASF(t *testing.T) *fakeASF {
	f := &fakeASF{bots: map[string]*fakeBot{}}
	f.srv = httptest.NewServer(http.HandlerFunc(f.handle))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeASF) bot(name string) *fakeBot {
	f.mu.Lock()
	defer f.mu.Unlock()
	b := *f.bots[name]
	b.Idle = append([]int64(nil), b.Idle...)
	return &b
}

func (f *fakeASF) writeCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.writes
}

func (f *fakeASF) set(fn func(f *fakeASF)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f)
}

func reply(w http.ResponseWriter, code int, ok bool, result any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]any{"Success": ok, "Message": "OK", "Result": result})
}

func (f *fakeASF) botJSON(name string, b *fakeBot) map[string]any {
	idle := b.Idle
	if idle == nil {
		idle = []int64{}
	}
	required := 0
	if b.Login != nil {
		required = b.Login.required
	}
	return map[string]any{
		"BotName": name, "IsConnectedAndLoggedOn": b.Connected, "KeepRunning": b.Connected, "IsPlayingPossible": true,
		"RequiredInput": required,
		"BotConfig": map[string]any{"Enabled": true, "FarmingPreferences": 0, "GamesPlayedWhileIdle": idle,
			"OnlineStatus": b.Status, "CustomGamePlayedWhileIdle": b.CustomIdle, "CustomGamePlayedWhileFarming": b.CustomFarm},
		"CardsFarmer": map[string]any{"NowFarming": !b.Paused && b.Cards > 0, "Paused": b.Paused,
			"CurrentGamesFarming": []any{}, "GamesToFarm": []any{}, "TimeRemaining": "00:00:00"},
	}
}

func (f *fakeASF) handle(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authentication") != fakePassword {
		reply(w, 401, false, nil)
		return
	}
	// a reply sent before the body is read resets the connection on Windows
	body, _ := io.ReadAll(r.Body)
	r.Body = io.NopCloser(bytes.NewReader(body))
	f.mu.Lock()
	intercept := f.intercept
	f.mu.Unlock()
	if intercept != nil && intercept(w, r) {
		return
	}
	path := r.URL.EscapedPath()
	switch {
	case r.Method == "GET" && path == "/Api/ASF":
		reply(w, 200, true, map[string]any{"Version": "6.1.0.0", "GlobalConfig": map[string]any{"Headless": f.headless}})
	case r.Method == "GET" && strings.HasPrefix(path, "/Api/Bot/"):
		f.mu.Lock()
		delay, fail := f.getDelay, f.failGetAfterWrite && f.writes > 0
		if fail {
			f.failGetAfterWrite = false
		}
		f.mu.Unlock()
		time.Sleep(delay)
		if fail {
			w.WriteHeader(500)
			_, _ = io.WriteString(w, "boom")
			return
		}
		f.mu.Lock()
		out := map[string]any{}
		for _, raw := range strings.Split(strings.TrimPrefix(path, "/Api/Bot/"), ",") {
			name, _ := url.PathUnescape(raw)
			if name == "ASF" {
				for n, b := range f.bots {
					out[n] = f.botJSON(n, b)
				}
			} else if b, ok := f.bots[name]; ok {
				out[name] = f.botJSON(name, b)
			}
		}
		f.mu.Unlock()
		reply(w, 200, true, out)
	case r.Method == "POST" && strings.Count(path, "/") == 3:
		name, _ := url.PathUnescape(strings.TrimPrefix(path, "/Api/Bot/"))
		var body struct {
			BotConfig map[string]any `json:"BotConfig"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		mode := f.writeMode
		b := f.bots[name]
		if b == nil && f.onCreate != nil {
			b = f.onCreate()
			f.bots[name] = b
			f.start(b)
			f.mu.Unlock()
			reply(w, 200, true, map[string]bool{name: true})
			return
		}
		if mode == "reject" || b == nil {
			f.mu.Unlock()
			reply(w, 400, false, nil)
			return
		}
		if mode == "hang_before_apply" {
			f.mu.Unlock()
			time.Sleep(3 * time.Second)
			return
		}
		if pw, ok := body.BotConfig["SteamPassword"].(string); ok && b.Login != nil {
			b.Login.account = body.BotConfig["SteamLogin"].(string) + ":" + pw
		}
		b.Idle = nil
		if list, ok := body.BotConfig["GamesPlayedWhileIdle"].([]any); ok {
			for _, g := range list {
				b.Idle = append(b.Idle, int64(g.(float64)))
			}
		}
		if st, ok := body.BotConfig["OnlineStatus"].(float64); ok {
			b.Status = int(st)
		}
		b.CustomIdle = body.BotConfig["CustomGamePlayedWhileIdle"]
		b.CustomFarm = body.BotConfig["CustomGamePlayedWhileFarming"]
		if body.BotConfig["Enabled"] != true {
			f.lostEnabled = true
		}
		f.writes++
		f.mu.Unlock()
		if mode == "hang_after_apply" {
			time.Sleep(3 * time.Second)
		}
		reply(w, 200, true, map[string]bool{name: true})
	case r.Method == "POST" && strings.HasSuffix(path, "/Rename"):
		name, _ := url.PathUnescape(strings.TrimSuffix(strings.TrimPrefix(path, "/Api/Bot/"), "/Rename"))
		var body struct {
			NewName string `json:"NewName"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		b := f.bots[name]
		if b == nil || body.NewName == "" || f.bots[body.NewName] != nil || f.writeMode == "reject" {
			f.mu.Unlock()
			reply(w, 400, false, nil)
			return
		}
		delete(f.bots, name)
		b.Connected = false
		f.bots[body.NewName] = b
		f.renames++
		f.mu.Unlock()
		reply(w, 200, true, true)
	case r.Method == "POST" && strings.HasSuffix(path, "/Start"):
		name, _ := url.PathUnescape(strings.TrimSuffix(strings.TrimPrefix(path, "/Api/Bot/"), "/Start"))
		f.mu.Lock()
		if b := f.bots[name]; b != nil {
			f.start(b)
		}
		f.mu.Unlock()
		reply(w, 200, true, nil)
	case r.Method == "POST" && strings.HasSuffix(path, "/Input"):
		name, _ := url.PathUnescape(strings.TrimSuffix(strings.TrimPrefix(path, "/Api/Bot/"), "/Input"))
		var body struct {
			Type  int
			Value string
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		if b := f.bots[name]; b != nil && b.Login != nil {
			b.Login.inputs[body.Type] = body.Value
			if b.Login.required == body.Type {
				b.Login.required = 0
			}
		}
		f.mu.Unlock()
		reply(w, 200, true, nil)
	case r.Method == "POST" && (strings.HasSuffix(path, "/Pause") || strings.HasSuffix(path, "/Resume")):
		name, _ := url.PathUnescape(strings.Split(path, "/")[3])
		f.set(func(f *fakeASF) {
			if b := f.bots[name]; b != nil {
				b.Paused = strings.HasSuffix(path, "/Pause")
			}
		})
		reply(w, 200, true, nil)
	case r.Method == "POST" && path == "/Api/Command":
		var body struct{ Command string }
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		out := f.command(strings.Fields(body.Command))
		f.mu.Unlock()
		reply(w, 200, true, out)
	case r.Method == "POST":
		reply(w, 200, true, nil)
	default:
		reply(w, 404, false, nil)
	}
}

func (f *fakeASF) command(args []string) string {
	if len(args) < 2 {
		return ""
	}
	if f.skip == nil {
		f.skip = map[string][]string{}
	}
	bot := args[1]
	if args[0] == "fbadd" && !f.refuseSkip {
		f.skip[bot] = append(f.skip[bot], strings.Split(args[2], ",")...)
	}
	if args[0] == "fb" {
		return "<" + bot + "> " + strings.Join(f.skip[bot], ", ")
	}
	return "<" + bot + "> Done!"
}

type testEnv struct {
	admin, friend *CurrentUser
}

func setupEnv(t *testing.T) *testEnv {
	t.Helper()
	dir := t.TempDir()
	cfg = &Settings{
		DatabasePath: filepath.Join(dir, "t.db"), SessionIdleMinutes: 60, SessionAbsoluteHours: 24,
		AllowedPorts: [][2]int{{1, 65535}}, DeniedPorts: map[int]bool{}, RequireHTTPS: true, TimeoutSeconds: 2,
		MaxResponseBytes: 1 << 20, MaxConnectionsPerUser: 10, SchedulerInterval: 10,
	}
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	var err error
	if box, err = newCredentialBox("k1:" + base64.StdEncoding.EncodeToString(key)); err != nil {
		t.Fatal(err)
	}
	// close this very database: db points elsewhere once a test sets up again,
	// and Windows can't delete a file that is still open
	d := openDB(cfg.DatabasePath)
	db = d
	t.Cleanup(func() {
		if err := d.Close(); err != nil {
			t.Errorf("closing the database: %v", err)
		}
		if n := d.Stats().OpenConnections; n != 0 {
			t.Errorf("%d database connections still in use after the test", n)
		}
	})
	migrate(db, os.DirFS("../.."))
	sched = &Scheduler{holder: "test"}
	farmCacheMu.Lock()
	farmCache = map[int64]farmCacheEntry{}
	farmCacheMu.Unlock()
	fetchNameFn = func(int64, string) (string, error) { return "", nil }
	t1 := now()
	exec(db, "INSERT INTO users (id, username, password_hash, is_admin, is_active, created_at, password_changed_at) VALUES (1, 'admin', 'x', 1, 1, ?, ?)", t1, t1)
	exec(db, "INSERT INTO users (id, username, password_hash, is_admin, is_active, created_at, password_changed_at) VALUES (2, 'friend', 'x', 0, 1, ?, ?)", t1, t1)
	return &testEnv{
		admin:  &CurrentUser{ID: 1, Username: "admin", IsAdmin: true, IP: "127.0.0.1"},
		friend: &CurrentUser{ID: 2, Username: "friend", IP: "127.0.0.1"},
	}
}

func (e *testEnv) addConn(t *testing.T, f *fakeASF, name string) int64 {
	t.Helper()
	var res M
	if err := try(func() { res = createConnection(e.admin, name, f.srv.URL, fakePassword) }); err != nil {
		t.Fatalf("createConnection: %v", err)
	}
	if res["status"] != "ok" {
		t.Fatalf("connection status %v: %v", res["status"], res["status_message"])
	}
	exec(db, "DELETE FROM rate_limits")
	return res["id"].(int64)
}

func botID(t *testing.T, cid int64, name string) int64 {
	r := one(db, "SELECT id FROM bots WHERE connection_id = ? AND name = ?", cid, name)
	if r == nil {
		t.Fatalf("bot %s not registered", name)
	}
	return r.Int("id")
}

func taskStatus(id int64) string {
	return one(db, "SELECT status FROM playtime_tasks WHERE id = ?", id).Str("status")
}

func ids(v ...int64) []int64 { return v }

func sameIDs(a, b []int64) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

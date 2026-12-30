package panel

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestLoginChangeKeepsBotWhileASFReloadsIt(t *testing.T) {
	e, f, cid, _ := loginEnv(t, inputSteamGuard)
	loginPoll = 50 * time.Millisecond
	bid := botID(t, cid, "b1")
	assignBot(e.admin, bid, &e.friend.ID)
	exec(db, "UPDATE bots SET created_by = ? WHERE id = ?", e.friend.ID, bid)
	var gone, looked atomic.Bool
	var tick sync.WaitGroup
	f.override(func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method == "POST" && r.URL.Path == "/Api/Bot/b1" {
			gone.Store(true)
			tick.Go(func() {
				sched.syncBot(bid) // what a tick would do right now
				looked.Store(true)
			})
			time.AfterFunc(300*time.Millisecond, func() { gone.Store(false) })
		}
		if r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/Api/Bot/") && gone.Load() {
			if looked.Load() {
				t.Error("the scheduler got in before ASF had the bot back")
			}
			reply(w, 200, true, M{})
			return true
		}
		return false
	})
	botState(bid)
	exec(db, "UPDATE bot_play_state SET managed = 1 WHERE bot_id = ?", bid)
	passwordStart(context.Background(), e.friend, cid, "b1", "someone", "pw-pw-pw")
	tick.Wait()
	sched.syncBot(bid)
	if !friendCanUse(e, cid, "b1") || !one(db, "SELECT missing_since FROM bots WHERE id = ?", bid).Null("missing_since") {
		t.Fatal("changing the login took the bot away")
	}
}

func TestEmptyASFKeepsEverythingAndRecovers(t *testing.T) {
	e, f, cid, _ := adminViewEnv(t)
	b1, b2 := botID(t, cid, "b1"), botID(t, cid, "b2")
	tid := newTask(t, e.friend, cid, "b1", "440", "empty-key-0001")
	saved := f.bots
	f.set(func(f *fakeASF) { f.bots = map[string]*fakeBot{} })
	refreshConn(e, cid)
	for _, id := range []int64{b1, b2} {
		ageMissing(id, missingForgetAfter+60)
	}
	sched.tick() // follows up on its own, tasks or not
	if one(db, "SELECT 1 FROM bots WHERE id = ? AND present = 1", b2) == nil || !friendCanUse(e, cid, "b1") || taskStatus(tid) != "running" {
		t.Fatal("an ASF without any bots gets more time")
	}
	f.set(func(f *fakeASF) { f.bots = saved })
	sched.tick()
	if scalar(db, "SELECT COUNT(*) FROM bots WHERE missing_since IS NOT NULL") != 0 || taskStatus(tid) != "running" {
		t.Fatal("bots that came back are no longer missing")
	}

	f.set(func(f *fakeASF) { f.bots = map[string]*fakeBot{} })
	sched.tick()
	ageMissing(b1, missingEmptyForgetAfter)
	sched.tick()
	assertForgotten(t, b1)
}

func TestMissingClockRestartsAfterAGap(t *testing.T) {
	e, f, cid, _ := adminViewEnv(t)
	bid := botID(t, cid, "b1")
	f.set(func(f *fakeASF) { delete(f.bots, "b1") })
	refreshConn(e, cid)
	exec(db, "UPDATE bots SET missing_since = 1, missing_checked_at = 1 WHERE id = ?", bid)
	refreshConn(e, cid)
	if !friendCanUse(e, cid, "b1") {
		t.Fatal("nobody watched for ages, that is not the same as missing for ages")
	}
}

func TestUnreachableClockResets(t *testing.T) {
	e, f, cid, _ := adminViewEnv(t)
	tid := newTask(t, e.friend, cid, "b1", "440", "unreach-key-001")
	bid := botID(t, cid, "b1")
	var down atomic.Bool
	down.Store(true)
	f.override(func(w http.ResponseWriter, r *http.Request) bool {
		if down.Load() {
			panic(http.ErrAbortHandler)
		}
		return false
	})
	sched.syncBot(bid)
	exec(db, "UPDATE bot_play_state SET failing_since = failing_since - ? WHERE bot_id = ?", unreachableFailAfter+60, bid)
	down.Store(false)
	sched.syncBot(bid)
	down.Store(true)
	sched.syncBot(bid)
	if taskStatus(tid) != "running" {
		t.Fatal("a short outage counted from an earlier one")
	}
	exec(db, "UPDATE bot_play_state SET failing_since = failing_since - ? WHERE bot_id = ?", unreachableFailAfter+60, bid)
	sched.syncBot(bid)
	if taskStatus(tid) != "failed" {
		t.Fatal("a day without ASF ends the task")
	}
}

func TestDemoSurvivesDatabaseErrors(t *testing.T) {
	setupEnv(t)
	cfg.DemoSteamID = "76561198828346029"
	polled := make(chan struct{}, 1)
	t.Cleanup(func() { fetchDemoFn = fetchDemo })
	fetchDemoFn = func(string) (*demoProfile, error) {
		polled <- struct{}{}
		return &demoProfile{State: "online"}, nil
	}
	exec(db, "ALTER TABLE demo_state DROP COLUMN last_error")
	ctx, cancel := context.WithCancel(context.Background())
	done := runDemo(ctx)
	<-polled
	cancel()
	<-done // the insert has failed by now; without a recover the test binary dies
}

func TestMovingToAnotherASF(t *testing.T) {
	for _, same := range []bool{false, true} {
		t.Run(fmt.Sprintf("same=%t", same), func(t *testing.T) {
			e := setupEnv(t)
			f1, f2 := newFakeASF(t), newFakeASF(t)
			f1.bots["main"] = &fakeBot{Connected: true, Paused: true, Status: 1, Idle: ids(10)}
			f2.bots["main"] = &fakeBot{Connected: true, Paused: true, Status: 1, Idle: ids(10, 730)}
			cid := e.addConn(t, f1, "c")
			bid := botID(t, cid, "main")
			assignBot(e.admin, bid, &e.friend.ID)
			tid := newTask(t, e.friend, cid, "main", "730", "move-key-00001")
			addr := f2.srv.URL
			_, warnings := updateConnection(e.admin, cid, connectionPatch{Address: &addr, SameASF: same})
			sched.tick()
			if len(warnings) != 0 || friendCanUse(e, cid, "main") != same || (taskStatus(tid) == "running") != same {
				t.Fatalf("friend=%t task=%s warnings=%v", friendCanUse(e, cid, "main"), taskStatus(tid), warnings)
			}
			if got := f2.bot("main").Idle; !sameIDs(got, ids(10, 730)) {
				t.Fatalf("games on the new ASF must stay: %v", got)
			}
			if got := f1.bot("main").Idle; !same && !sameIDs(got, ids(10)) {
				t.Fatalf("our game must leave the old ASF: %v", got)
			}
		})
	}
}

func TestRefusedTestSavesNothing(t *testing.T) {
	e := setupEnv(t)
	f := newFakeASF(t)
	cid := e.addConn(t, f, "c")
	fill := func() { exec(db, "INSERT OR REPLACE INTO rate_limits VALUES ('conn_test', '1', ?, 99)", now()) }
	fill()
	if err := try(func() { createConnection(e.admin, "x", f.srv.URL, fakePassword) }); err == nil || err.Code != "rate_limited" {
		t.Fatal(err)
	}
	other := "http://127.0.0.1:9"
	if err := try(func() { updateConnection(e.admin, cid, connectionPatch{Address: &other}) }); err == nil || err.Code != "rate_limited" {
		t.Fatal(err)
	}
	if scalar(db, "SELECT COUNT(*) FROM asf_connections") != 1 || clientFor(getOwnedConnection(1, cid)).Target.Port == 9 {
		t.Fatal("a refused request left something behind")
	}
	exec(db, "DELETE FROM rate_limits")
	if err := try(func() { createConnection(e.admin, "x", f.srv.URL, fakePassword) }); err != nil {
		t.Fatalf("the name is still free: %v", err)
	}
}

func loginFrom(addr, xff, user, pw string) string {
	r := httptest.NewRequest("POST", "/api/auth/login", nil)
	r.RemoteAddr = addr + ":1234"
	if strings.Contains(addr, ":") {
		r.RemoteAddr = "[" + addr + "]:1234"
	}
	if xff != "" {
		r.Header.Set("X-Forwarded-For", xff)
	}
	if e := try(func() { login(r, user, pw) }); e != nil {
		return e.Code
	}
	return "ok"
}

func TestLoginLimits(t *testing.T) {
	setupEnv(t)
	exec(db, "UPDATE users SET password_hash = ? WHERE id = 1", hashPassword("correct-horse-9"))
	for range 7 {
		loginFrom("203.0.113.9", "", "admin", "bad")
	}
	if got := loginFrom("203.0.113.9", "", "admin", "correct-horse-9"); got != "rate_limited" {
		t.Fatal(got)
	}
	if got := loginFrom("198.51.100.7", "", "admin", "correct-horse-9"); got != "ok" {
		t.Fatalf("someone else's wrong guesses locked the admin out: %s", got)
	}
	rows := scalar(db, "SELECT COUNT(*) FROM audit_log")
	for range 50 {
		loginFrom("203.0.113.9", "", "admin", "bad")
	}
	if n := scalar(db, "SELECT COUNT(*) FROM audit_log") - rows; n > 1 {
		t.Fatalf("blocked attempts wrote %d lines", n)
	}

	for i := range 30 {
		loginFrom(fmt.Sprintf("2001:db8:1:2::%x", i), "", fmt.Sprintf("u%d", i), "bad")
	}
	if got := loginFrom("2001:db8:1:2::ffff", "", "nobody", "bad"); got != "rate_limited" {
		t.Fatalf("a /64 is one client: %s", got)
	}

	exec(db, "INSERT OR REPLACE INTO rate_limits VALUES ('login_spread', 'admin', ?, 60)", now())
	if got := loginFrom("192.0.2.1", "", "admin", "bad"); got != "rate_limited" {
		t.Fatalf("guessing from many addresses: %s", got)
	}
	if got := loginFrom("198.51.100.7", "", "admin", "correct-horse-9"); got != "ok" {
		t.Fatalf("an address the admin uses is not held up by that: %s", got)
	}
}

func TestClientIPBehindProxy(t *testing.T) {
	setupEnv(t)
	cfg.TrustProxyHeaders, cfg.TrustedProxyHops = true, 1
	ip := func(xff ...string) string {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = "10.0.0.1:1"
		for _, x := range xff {
			r.Header.Add("X-Forwarded-For", x)
		}
		return clientIP(r)
	}
	for _, c := range []struct {
		hops int
		xff  []string
		want string
	}{
		{1, []string{"203.0.113.9"}, "203.0.113.9"},
		{1, []string{"6.6.6.6, 203.0.113.9"}, "203.0.113.9"},
		{1, []string{"6.6.6.6", "203.0.113.9"}, "203.0.113.9"},
		{2, []string{"6.6.6.6, 203.0.113.9, 172.16.0.1"}, "203.0.113.9"},
		{2, []string{"203.0.113.9"}, "203.0.113.9"},
		{1, []string{"garbage"}, "10.0.0.1"},
		{1, nil, "10.0.0.1"},
	} {
		cfg.TrustedProxyHops = c.hops
		if got := ip(c.xff...); got != c.want {
			t.Errorf("hops %d %v: %s, want %s", c.hops, c.xff, got, c.want)
		}
	}
}

func TestNameLookupFailureIsRetriedSoon(t *testing.T) {
	setupEnv(t)
	cfg.SteamNameLookup = true
	calls := 0
	fetchNameFn = func(int64, string) (string, error) {
		if calls++; calls == 1 {
			return "", errors.New("down")
		}
		return "Counter-Strike 2", nil
	}
	if gameNamesOpt(ids(730), 5)[730] != nil || gameNamesOpt(ids(730), 5)[730] != nil || calls != 1 {
		t.Fatal("no answer yet, and no hammering")
	}
	exec(db, "UPDATE app_names SET fetched_at = fetched_at - ?", nameRetryTTL+1)
	if got := gameNamesOpt(ids(730), 5)[730]; got != "Counter-Strike 2" {
		t.Fatalf("steam is back: %v", got)
	}
	for body, want := range map[string]string{`null`: "err", `<html>`: "err", `{"730":{"success":false}}`: "", `{"730":{"success":true,"data":[]}}`: "",
		`{"730":{"success":true,"data":{"name":" CS2 "}}}`: "CS2"} {
		name, err := parseAppName([]byte(body), 730)
		if err != nil {
			name = "err"
		}
		if name != want {
			t.Errorf("%s: %q, want %q", body, name, want)
		}
	}
}

func TestSlowNamesDoNotHoldUpRequests(t *testing.T) {
	setupEnv(t)
	cfg.SteamNameLookup = true
	old := nameWait
	t.Cleanup(func() { nameWait = old })
	nameWait = 50 * time.Millisecond
	release := make(chan struct{})
	fetchNameFn = func(id int64, _ string) (string, error) { <-release; return fmt.Sprint("Game ", id), nil }
	list := make([]int64, 30)
	for i := range list {
		list[i] = int64(i + 1)
	}
	start := time.Now()
	gameNamesOpt(list, 32)
	if d := time.Since(start); d > time.Second {
		t.Fatalf("waited %v", d)
	}
	close(release)
	nameWait = 5 * time.Second
	if got := gameNamesOpt(list, 32)[30]; got != "Game 30" {
		t.Fatalf("the rest arrives later: %v", got)
	}
}

func TestGameNamesFollowTheReader(t *testing.T) {
	setupEnv(t)
	exec(db, "INSERT INTO app_names (app_id, name, fetched_at) VALUES (730, '反恐精英', ?)", now())
	exec(db, "INSERT INTO app_names_i18n (app_id, lang, name, fetched_at) VALUES (730, 'en', 'Counter-Strike', ?)", now())
	for lang, want := range map[string]string{"zh": "反恐精英", "en": "Counter-Strike", "ja": "反恐精英"} {
		v := M{"tasks": []M{{"app_id": int64(730), "app_name": "反恐精英", "note": "反恐精英", "bot": "x"}}}
		localizeGameNames(lang, v)
		if x := v["tasks"].([]M)[0]; x["app_name"] != want || x["note"] != "反恐精英" {
			t.Errorf("%s: %v", lang, x)
		}
	}
}

func TestBatchActionReadsEachConnectionOnce(t *testing.T) {
	e := setupEnv(t)
	f := newFakeASF(t)
	var items []botRef
	for i := range 20 {
		f.bots[fmt.Sprintf("b%02d", i)] = &fakeBot{Connected: true, Paused: true}
	}
	cid := e.addConn(t, f, "c")
	for i := range 20 {
		items = append(items, botRef{cid, fmt.Sprintf("b%02d", i)})
	}
	var reads atomic.Int64
	f.override(func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method == "GET" {
			reads.Add(1)
		}
		return false
	})
	for _, r := range farmingPerform(e.admin, items, "farm_start", nil) {
		if r["ok"] != true {
			t.Fatal(r)
		}
	}
	if reads.Load() != 1 || f.bot("b19").Paused {
		t.Fatalf("%d reads", reads.Load())
	}
}

func TestSchedulerReadsAllBotsAtOnce(t *testing.T) {
	e, f, cid, _ := adminViewEnv(t)
	newTask(t, e.friend, cid, "b1", "440", "batch-key-0001")
	newTask(t, e.admin, cid, "b2", "570", "batch-key-0002")
	exec(db, "UPDATE playtime_tasks SET last_accrued_at = ?", now()-20)
	reads := 0
	f.override(func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method == "GET" {
			reads++
		}
		return false
	})
	sched.tick()
	if reads != 1 || scalar(db, "SELECT COUNT(*) FROM playtime_tasks WHERE elapsed_seconds >= 20") != 2 {
		t.Fatalf("%d reads, %v", reads, all(db, "SELECT app_id, elapsed_seconds FROM playtime_tasks"))
	}
}

func TestBatchedReadNeverOverwritesNewerConfig(t *testing.T) {
	e, f, cid, _ := adminViewEnv(t)
	t1 := newTask(t, e.friend, cid, "b1", "440", "stale-batch-01")
	t2 := newTask(t, e.admin, cid, "b2", "570", "stale-batch-02")
	exec(db, "UPDATE playtime_tasks SET status = 'stopped' WHERE id IN (?, ?)", t1, t2)
	f.override(func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method != "GET" || r.URL.Path != "/Api/Bot/ASF" {
			return false
		}
		f.mu.Lock()
		out := M{}
		for n, b := range f.bots {
			out[n] = f.botJSON(n, b)
		}
		// someone adds a game in ASF right after our read
		for _, b := range f.bots {
			b.Idle = append(append([]int64{}, b.Idle...), 999)
		}
		f.mu.Unlock()
		reply(w, 200, true, out)
		return true
	})
	sched.tick()
	for _, n := range []string{"b1", "b2"} {
		if got := f.bot(n).Idle; !sameIDs(got, ids(999)) {
			t.Fatalf("%s: %v", n, got)
		}
	}
}

func TestBigNumbersSurviveAConfigWrite(t *testing.T) {
	e, f, cid, _ := adminViewEnv(t)
	const clan = "103582791429521412"
	var sent string
	f.override(func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/Api/Bot/b1" {
			return false
		}
		if r.Method == "POST" {
			b, _ := io.ReadAll(r.Body)
			sent = string(b)
			reply(w, 200, true, M{"b1": true})
			return true
		}
		b := f.botJSON("b1", f.bot("b1"))
		b["BotConfig"].(map[string]any)["SteamMasterClanID"] = json.Number(clan)
		reply(w, 200, true, M{"b1": b})
		return true
	})
	newTask(t, e.friend, cid, "b1", "440", "bignum-key-001")
	if !strings.Contains(sent, clan) || !strings.Contains(sent, "440") {
		t.Fatalf("sent back: %s", sent)
	}
}

func TestSkipListReportsRefusalAndCoversEveryBot(t *testing.T) {
	e := setupEnv(t)
	f := newFakeASF(t)
	for i := range 35 {
		f.bots[fmt.Sprintf("b%02d", i)] = &fakeBot{Connected: true}
	}
	cid := e.addConn(t, f, "c")
	res := skipModify(e.admin, cid, "", "add", []string{"730"})["results"].([]M)
	if len(res) != 35 || res[34]["ok"] != true || len(f.skip["b34"]) != 1 {
		t.Fatalf("%d results, last %v", len(res), res[len(res)-1])
	}
	f.set(func(f *fakeASF) { f.refuseSkip = true })
	if r := skipModify(e.admin, cid, "b00", "add", []string{"440"})["results"].([]M)[0]; r["ok"] != false || !strings.Contains(r["message"].(string), "440") {
		t.Fatalf("a refused add looks like a success: %v", r)
	}
}

func TestDeletingADisabledConnectionStillCleansUp(t *testing.T) {
	e, f, cid, _ := adminViewEnv(t)
	newTask(t, e.friend, cid, "b1", "440", "cleanup-key-01")
	f.set(func(f *fakeASF) { f.writeMode = "reject" })
	if w := setConnectionEnabled(e.admin, cid, false)["warnings"].([]string); len(w) != 1 {
		t.Fatalf("the game is still there: %v", w)
	}
	f.set(func(f *fakeASF) { f.writeMode = "" })
	if w := deleteConnection(e.admin, cid); len(w) != 0 || len(f.bot("b1").Idle) != 0 {
		t.Fatalf("warnings %v, idle %v", w, f.bot("b1").Idle)
	}
}

func TestPausedFarmingResumesAfterTheLastTask(t *testing.T) {
	for _, manual := range []bool{false, true} {
		t.Run(fmt.Sprintf("manual=%t", manual), func(t *testing.T) {
			e, f, cid, _ := adminViewEnv(t)
			f.set(func(f *fakeASF) { f.bots["b1"].Paused = false })
			r := createTasks(context.Background(), e.admin, cid, "b1", []string{"440", "570"}, 0, 0, nil, "resume-key-001", true)
			tasks := r["tasks"].([]M)
			if !f.bot("b1").Paused {
				t.Fatal("should be paused for the tasks")
			}
			if manual {
				farmingPerform(e.admin, []botRef{{cid, "b1"}}, "farm_stop", nil)
			}
			stopTasks(e.admin, []int64{tasks[0]["id"].(int64)})
			if !f.bot("b1").Paused {
				t.Fatal("one task is still running")
			}
			stopTasks(e.admin, []int64{tasks[1]["id"].(int64)})
			if f.bot("b1").Paused != manual {
				t.Fatalf("paused=%t", f.bot("b1").Paused)
			}
		})
	}
}

func TestFailedDisableReleasesLocks(t *testing.T) {
	e, _, cid, _ := adminViewEnv(t)
	exec(db, "CREATE TRIGGER broken BEFORE UPDATE OF is_active ON users BEGIN SELECT RAISE(ABORT, 'disk full'); END")
	if safely(func() { setUserActive(e.admin, e.friend.ID, false) }) == nil {
		t.Fatal("expected an error")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := try(func() { lockBot(ctx, botID(t, cid, "b1"))() }); err != nil {
		t.Fatal("the bot is still locked")
	}
}

func TestSettingsSavedInASFAreNotReportedAsFailed(t *testing.T) {
	e, f, cid, _ := adminViewEnv(t)
	botState(botID(t, cid, "b1"))
	exec(db, "CREATE TRIGGER broken BEFORE UPDATE OF applied_appids ON bot_play_state BEGIN SELECT RAISE(ABORT, 'disk full'); END")
	var res M
	if err := safely(func() {
		res = saveBotSettings(context.Background(), e.admin, botSettingsIn{ConnectionID: cid, Bot: "b1", AddGames: []string{"730"}})
	}); err != nil {
		t.Fatal(err)
	}
	if res["saved"] != true || res["message"] == nil || !sameIDs(f.bot("b1").Idle, ids(730)) {
		t.Fatalf("%v", res)
	}
}

func TestFingerprintNeedsTheRealKey(t *testing.T) {
	setupEnv(t)
	a, _ := newCredentialBox("k1:" + strings.Repeat("A", 43) + "=")
	b, _ := newCredentialBox("k1:" + strings.Repeat("B", 42) + "A=")
	if a.Fingerprint("host:1") == b.Fingerprint("host:1") || a.Fingerprint("host:1") != a.Fingerprint("host:1") {
		t.Fatal("the fingerprint only depended on the public key id")
	}
}

func TestOldFingerprintsAreRefreshed(t *testing.T) {
	e := setupEnv(t)
	cid := e.addConn(t, newFakeASF(t), "c")
	want := getOwnedConnection(1, cid).Str("url_fingerprint")
	exec(db, "UPDATE asf_connections SET url_fingerprint = 'old'")
	refreshFingerprints()
	if getOwnedConnection(1, cid).Str("url_fingerprint") != want {
		t.Fatal("not updated")
	}
}

func TestPrune(t *testing.T) {
	e, _, cid, _ := adminViewEnv(t)
	cfg.AuditRetentionDays, cfg.TaskRetentionDays = 30, 30
	old := newTask(t, e.admin, cid, "b1", "440", "prune-key-0001")
	active := newTask(t, e.admin, cid, "b1", "570", "prune-key-0002")
	stopTasks(e.admin, []int64{old})
	exec(db, "UPDATE playtime_tasks SET created_at = 1, updated_at = 1, finished_at = CASE id WHEN ? THEN 1 END", old)
	exec(db, "INSERT INTO audit_log (action, category, outcome, created_at) VALUES ('ancient', 'auth', 'ok', 1)")
	sched.tick()
	if one(db, "SELECT 1 FROM playtime_tasks WHERE id = ?", old) != nil || taskStatus(active) != "running" ||
		one(db, "SELECT 1 FROM audit_log WHERE action = 'ancient'") != nil || scalar(db, "SELECT COUNT(*) FROM audit_log") == 0 {
		t.Fatal("wrong rows pruned")
	}
}

func TestOverviewOnlyCarriesCurrentTasks(t *testing.T) {
	e, _, cid, _ := adminViewEnv(t)
	run := newTask(t, e.admin, cid, "b1", "440", "over-key-00001")
	recent := newTask(t, e.admin, cid, "b1", "570", "over-key-00002")
	old := newTask(t, e.admin, cid, "b1", "730", "over-key-00003")
	stopTasks(e.admin, []int64{recent, old})
	exec(db, "UPDATE playtime_tasks SET updated_at = updated_at - 3600 WHERE id IN (?, ?)", old, run)
	got := currentTasks(1)
	if len(got) != 2 || taskByID(got, run) == nil || taskByID(got, recent) == nil {
		t.Fatalf("%v", got)
	}
}

func get(h http.Handler, path string, header ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", path, nil)
	for i := 0; i+1 < len(header); i += 2 {
		r.Header.Set(header[i], header[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestStaticFiles(t *testing.T) {
	setupEnv(t)
	fsys := os.DirFS("../../static")
	h := newRouter(fsys)
	v := loadAssets(fsys).version
	if !strings.Contains(get(h, "/").Body.String(), "/static/"+v+"/app.js") {
		t.Fatal("the page must ask for this build")
	}
	w := get(h, "/static/"+v+"/app.js", "Accept-Encoding", "br, gzip")
	if w.Code != 200 || w.Header().Get("Content-Encoding") != "gzip" || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Fatal(w.Code, w.Header())
	}
	for _, p := range []string{"/static/app.js", "/static/000000000000/app.js"} {
		w = get(h, p, "Accept-Encoding", "gzip;q=0")
		if w.Code != 200 || w.Header().Get("Content-Encoding") != "" || w.Header().Get("Cache-Control") != "no-cache" {
			t.Fatal(p, w.Code, w.Header())
		}
	}
	if w = get(h, "/static/app.js", "If-None-Match", w.Header().Get("ETag")); w.Code != 304 || w.Body.Len() != 0 {
		t.Fatal(w.Code)
	}
	for _, p := range []string{"/static/nope.js", "/static/", "/static/../go.mod", "/static/" + v + "/"} {
		if w = get(h, p); w.Code == 200 {
			t.Fatal(p, "served")
		}
	}
}

func TestHealthz(t *testing.T) {
	setupEnv(t)
	h := newRouter(os.DirFS("../../static"))
	if w := get(h, "/healthz"); w.Code != 200 {
		t.Fatal(w.Code)
	}
	sched.lastLoop.Store(now() - stuckAfter - 1)
	if w := get(h, "/healthz"); w.Code != 503 || !strings.Contains(w.Body.String(), "scheduler") {
		t.Fatal(w.Code, w.Body)
	}
	sched.lastLoop.Store(now())
	exec(db, "DROP TABLE scheduler_state")
	if w := get(h, "/healthz"); w.Code != 503 || !strings.Contains(w.Body.String(), "database") {
		t.Fatal(w.Code, w.Body)
	}
}

func TestDemoAvatarIsServedSeparately(t *testing.T) {
	setupEnv(t)
	cfg.DemoSteamID = "76561198828346029"
	fetchDemoFn = func(string) (*demoProfile, error) {
		return &demoProfile{Name: "x", State: "online", Avatar: "data:image/png;base64,cG5n"}, nil
	}
	t.Cleanup(func() { fetchDemoFn = fetchDemo })
	h := newRouter(os.DirFS("../../static"))
	if w := get(h, "/api/demo/avatar"); w.Code != 404 {
		t.Fatal(w.Code)
	}
	pollDemo(cfg.DemoSteamID)
	p := demoView()["profile"].(demoProfile)
	w := get(h, p.Avatar)
	if len(p.Avatar) > 60 || w.Code != 200 || w.Body.String() != "png" || w.Header().Get("Content-Type") != "image/png" || !strings.Contains(w.Header().Get("Cache-Control"), "max-age") {
		t.Fatal(p.Avatar, w.Code, w.Header())
	}
}

func TestStrictConfig(t *testing.T) {
	t.Setenv("ENV_FILE", "/nonexistent")
	for k, v := range map[string]string{"COOKIE_SECURE": "ture", "ASF_DENIED_PORTS": "22,ssh", "LOG_LEVEL": "loud", "TRUSTED_PROXY_HOPS": "0"} {
		t.Run(k, func(t *testing.T) {
			t.Setenv(k, v)
			if _, err := loadSettings(); err == nil || !strings.Contains(err.Error(), k) {
				t.Fatalf("%v", err)
			}
		})
	}
	t.Setenv("COOKIE_SECURE", "off")
	if s, err := loadSettings(); err != nil || s.CookieSecure || s.TrustedProxyHops != 1 {
		t.Fatal(s, err)
	}
}

func withStdin(t *testing.T, text string, fn func()) {
	t.Helper()
	r, w, err := os.Pipe()
	check(err)
	_, _ = io.WriteString(w, text)
	w.Close()
	old := os.Stdin
	os.Stdin = r
	defer func() { os.Stdin = old; r.Close() }()
	fn()
}

func TestAccountCommands(t *testing.T) {
	e, f, cid, _ := adminViewEnv(t)
	exec(db, "INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, last_seen_at, expires_at) VALUES ('x', 1, 'x', 0, 0, ?)", now()+99)
	for range 6 {
		loginFrom("203.0.113.9", "", "admin", "bad")
	}
	withStdin(t, "brand-new-pw-1\n", func() { resetPassword("Admin") })
	if scalar(db, "SELECT COUNT(*) FROM sessions") != 0 || loginFrom("203.0.113.9", "", "admin", "brand-new-pw-1") != "ok" {
		t.Fatal("the new password should work right away, and old sessions shouldn't")
	}

	tid := newTask(t, e.friend, cid, "b1", "440", "delete-user-001")
	if err := try(func() { deleteUser("admin") }); err == nil || err.Code != "last_admin" {
		t.Fatal(err)
	}
	exec(db, "UPDATE users SET is_admin = 1 WHERE username = 'other'")
	if err := try(func() { deleteUser("admin") }); err == nil || err.Code != "in_use" {
		t.Fatal(err)
	}
	deleteUser("friend")
	if one(db, "SELECT 1 FROM playtime_tasks WHERE id = ?", tid) != nil {
		t.Fatal("their tasks go with them")
	}
	sched.tick()
	if got := f.bot("b1").Idle; len(got) != 0 {
		t.Fatalf("their games leave ASF: %v", got)
	}
}

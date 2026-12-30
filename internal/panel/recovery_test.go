package panel

import (
	"context"
	"net/http"
	"testing"
	"time"
)

func (f *fakeASF) override(fn func(http.ResponseWriter, *http.Request) bool) {
	f.set(func(f *fakeASF) { f.intercept = fn })
}

func TestDeleteBotRequiresConfirmation(t *testing.T) {
	e, f, cid, _ := adminViewEnv(t)
	tid := newTask(t, e.friend, cid, "b1", "440", "delete-test-key")
	bid := botID(t, cid, "b1")
	for _, mode := range []string{"rejected", "failed result", "still present", "malformed list", "lost reply"} {
		f.override(func(w http.ResponseWriter, r *http.Request) bool {
			if r.Method == "DELETE" {
				if mode == "rejected" {
					reply(w, 400, false, nil)
					return true
				}
				if mode == "failed result" {
					reply(w, 200, true, M{"b1": false})
					return true
				}
				if mode == "lost reply" {
					f.set(func(f *fakeASF) { delete(f.bots, "b1") })
				}
				w.WriteHeader(502)
				return true
			}
			if mode == "malformed list" && r.URL.Path == "/Api/Bot/ASF" {
				reply(w, 200, true, M{"b1": nil})
				return true
			}
			return false
		})
		err := try(func() { deleteBot(e.admin, cid, "b1") })
		if mode == "lost reply" {
			if err != nil || friendCanUse(e, cid, "b1") || scalar(db, "SELECT COUNT(*) FROM playtime_tasks WHERE id = ?", tid) != 0 ||
				scalar(db, "SELECT COUNT(*) FROM bot_play_state WHERE bot_id = ?", bid) != 0 {
				t.Fatalf("confirmed deletion did not clean up local state: %v", err)
			}
		} else if err == nil || taskStatus(tid) != "running" || !friendCanUse(e, cid, "b1") || !sameIDs(f.bot("b1").Idle, ids(440)) {
			t.Fatalf("%s: unconfirmed deletion changed tasks or access: %v", mode, err)
		}
	}
}

func TestCreateBotReservesQuotaBeforeWrite(t *testing.T) {
	e, f, cid, _ := loginEnv(t, inputSteamGuard)
	setAllowUserBots(e.admin, cid, true)
	setUserQuota(e.admin, e.friend.ID, 1)
	started, release := make(chan struct{}), make(chan struct{})
	f.override(func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/Api/Bot/first" {
			return false
		}
		if r.Method == "POST" {
			close(started)
			select {
			case <-r.Context().Done():
				return true
			case <-release:
			}
			f.set(func(f *fakeASF) { f.bots["first"] = &fakeBot{Status: 1} })
			reply(w, 200, true, M{"first": true})
		} else {
			w.WriteHeader(500) // the subsequent login status request fails
		}
		return true
	})
	done := make(chan *AppError, 1)
	var result M
	go func() {
		done <- try(func() { result = createBot(e.friend, cid, "first", "qr", "", "", nil) })
	}()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("failed before create: %v", err)
	case <-time.After(5 * time.Second):
		close(release)
		t.Fatal("creation never started")
	}
	err := try(func() { createBot(e.friend, cid, "second", "qr", "", "", nil) })
	close(release)
	firstErr := <-done
	if err == nil || err.Code != "pending" {
		t.Fatalf("second request should not have a slot: %v", err)
	}
	if firstErr != nil || result["loaded"] != false || result["login_error"] == nil || !friendCanUse(e, cid, "first") || botsCreatedBy(e.friend.ID) != 1 ||
		scalar(db, "SELECT COUNT(*) FROM bot_creations") != 0 {
		t.Fatalf("lost ownership after successful creation: %v, %v", result, firstErr)
	}
}

func TestRefreshSnapshotDoesNotForgetNewCreation(t *testing.T) {
	e, f, cid, _ := loginEnv(t, inputSteamGuard)
	host := getOwnedConnection(e.admin.ID, cid)
	id := reserveCreation(e.admin, host, "new", "qr", &e.friend.ID)
	calls := 0
	f.override(func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path == "/Api/Bot/ASF" {
			calls++
			if calls == 2 {
				// The old list is on its way while another request finishes.
				finishCreation(id, e.admin.IP)
			}
		}
		return false
	})
	refreshConn(e, cid)
	if !friendCanUse(e, cid, "new") {
		t.Fatal("stale list removed a newly committed assignment")
	}
}

func TestCreationReservationRechecksLimits(t *testing.T) {
	e, _, cid, _ := loginEnv(t, inputSteamGuard)
	setAllowUserBots(e.admin, cid, true)
	setUserQuota(e.admin, e.friend.ID, 1)
	host := getOwnedConnection(e.admin.ID, cid)
	start := make(chan struct{})
	results := make(chan *AppError, 2)
	for _, name := range []string{"one", "two"} {
		go func() {
			<-start
			results <- try(func() { reserveCreation(e.friend, host, name, "qr", &e.friend.ID) })
		}()
	}
	close(start)
	a, b := <-results, <-results
	if a == nil {
		a, b = b, a
	}
	if a == nil || a.Code != "pending" || b != nil || botsCreatedBy(e.friend.ID) != 1 {
		t.Fatalf("expected one reservation and one refusal: %v, %v", a, b)
	}
	name := one(db, "SELECT upper(name) AS name FROM bot_creations").Str("name")
	err := try(func() { reserveCreation(e.admin, host, name, "qr", nil) })
	if err == nil || err.Code != "pending" {
		t.Fatalf("case-insensitive name reservation failed: %v", err)
	}
}

func TestCreateBotReconcilesWithoutReplayingWrite(t *testing.T) {
	e, f, cid, _ := loginEnv(t, inputSteamGuard)
	setAllowUserBots(e.admin, cid, true)
	setUserQuota(e.admin, e.friend.ID, 1)
	create := func() *AppError {
		return try(func() { createBot(e.friend, cid, "test", "qr", "", "", nil) })
	}
	if err := create(); err == nil || err.Code != "asf_error" || botsCreatedBy(e.friend.ID) != 0 {
		t.Fatalf("rejection should release the reservation: %v", err)
	}
	f.override(func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method != "POST" {
			return false
		}
		f.set(func(f *fakeASF) { f.writes++ })
		w.WriteHeader(502)
		return true
	})
	for _, applied := range []bool{false, true} {
		if err := create(); err == nil || err.Code != "pending" || botsCreatedBy(e.friend.ID) != 1 {
			t.Fatalf("missing reservation after ambiguous response: %v", err)
		}
		if applied {
			f.set(func(f *fakeASF) { f.bots["test"] = &fakeBot{} })
			refreshConn(e, cid)
			if scalar(db, "SELECT COUNT(*) FROM bots WHERE name = 'test'") != 0 {
				t.Fatal("connection refresh registered an unassigned bot during creation")
			}
		}
		exec(db, "UPDATE bot_creations SET check_after = 0")
		sched.tick()
		sched.tick()
		if friendCanUse(e, cid, "test") != applied || botsCreatedBy(e.friend.ID) != b2i(applied) ||
			scalar(db, "SELECT COUNT(*) FROM bot_creations") != 0 {
			t.Fatalf("wrong recovery state for applied=%t", applied)
		}
	}
	if f.writeCount() != 2 || scalar(db, "SELECT COUNT(*) FROM audit_log WHERE action = 'bot_create' AND outcome = 'ok'") != 1 ||
		scalar(db, "SELECT COUNT(*) FROM audit_log WHERE action = 'bot_create' AND outcome != 'ok'") != 1 {
		t.Fatal("recovery replayed a write or recorded duplicate creation")
	}
}

func TestCreateTasksReportsPauseFailure(t *testing.T) {
	e, f, cid, _ := adminViewEnv(t)
	f.set(func(f *fakeASF) { f.bots["b1"].Paused = false })
	f.override(func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/Api/Bot/b1/Pause" {
			return false
		}
		reply(w, 400, false, nil)
		return true
	})
	result := createTasks(context.Background(), e.admin, cid, "b1", []string{"440"}, 0, 0, nil, "pause-fail-test", true)
	pause := result["pause_farming"].(M)
	if pause["ok"] != false || pause["error"].(M)["code"] != "asf_error" ||
		taskStatus(result["tasks"].([]M)[0]["id"].(int64)) != "running" {
		t.Fatalf("should report partial success: %v", result)
	}
	if one(db, "SELECT outcome FROM audit_log WHERE action = 'farm_stop'").Str("outcome") != "asf_error" {
		t.Fatal("audit did not record the pause failure")
	}
}

func TestSchedulerCancelsInFlightSync(t *testing.T) {
	for _, mode := range []string{"stop", "lease lost"} {
		t.Run(mode, func(t *testing.T) {
			e, f, cid, _ := adminViewEnv(t)
			newTask(t, e.admin, cid, "b1", "440", "scheduler-test")
			cfg.SchedulerInterval = 1
			cfg.TimeoutSeconds = 10
			exec(db, "UPDATE scheduler_state SET lease_until = 0")
			started, canceled := make(chan struct{}), make(chan struct{})
			f.override(func(w http.ResponseWriter, r *http.Request) bool {
				if r.URL.Path != "/Api/Bot/b1" {
					return false
				}
				close(started)
				<-r.Context().Done()
				close(canceled)
				return true
			})
			sched.Start()
			t.Cleanup(sched.Stop)
			select {
			case <-started:
			case <-time.After(3 * time.Second):
				t.Fatal("no scheduler request")
			}
			if mode == "lease lost" {
				lease := scalar(db, "SELECT lease_until FROM scheduler_state")
				deadline := time.Now().Add(2500 * time.Millisecond)
				for scalar(db, "SELECT lease_until FROM scheduler_state") <= lease {
					if time.Now().After(deadline) {
						t.Fatal("lease was not renewed during a slow request")
					}
					time.Sleep(20 * time.Millisecond)
				}
				if (&Scheduler{holder: "other"}).acquireLease() {
					t.Fatal("another scheduler acquired the live lease")
				}
				exec(db, "UPDATE scheduler_state SET holder = 'other', lease_until = ?", now()+60)
			} else {
				sched.Stop()
			}
			select {
			case <-canceled:
			case <-time.After(3 * time.Second):
				t.Fatal("in-flight request was not canceled")
			}
			sched.Stop()
			state := one(db, "SELECT * FROM scheduler_state")
			if state.Int("ticks") != 0 || (state.Int("lease_until") == 0) != (mode == "stop") ||
				one(db, "SELECT status FROM asf_connections WHERE id = ?", cid).Str("status") != "ok" {
				t.Fatalf("canceled sync updated connection status, tick count or another lease: %v", state)
			}
		})
	}
}

func TestRefreshWhileNewBotIsLoading(t *testing.T) {
	e, f, cid, _ := loginEnv(t, inputSteamGuard)
	setAllowUserBots(e.admin, cid, true)
	setUserQuota(e.admin, e.friend.ID, 1)
	polls := 0
	f.override(func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/Api/Bot/new" {
			return false
		}
		if r.Method == "POST" {
			reply(w, 200, true, M{"new": true})
			return true
		}
		if polls++; polls == 1 {
			refreshConn(e, cid) // accepted by ASF, not loaded yet
		} else if polls == 2 {
			f.set(func(f *fakeASF) { f.bots["new"] = &fakeBot{Status: 1} })
		}
		return false
	})
	if err := try(func() { createBot(e.friend, cid, "new", "qr", "", "", nil) }); err != nil {
		t.Fatal(err)
	}
	refreshConn(e, cid)
	if !friendCanUse(e, cid, "new") || botsCreatedBy(e.friend.ID) != 1 {
		t.Fatal("a refresh while the bot was loading took it away from its creator")
	}
}

func TestPendingCreationCanBeAbandoned(t *testing.T) {
	e, _, cid, _ := loginEnv(t, inputSteamGuard)
	reserve := func(name string) {
		reserveCreation(e.friend, getOwnedConnection(e.admin.ID, cid), name, "qr", &e.friend.ID)
	}
	setAllowUserBots(e.admin, cid, true)
	setUserQuota(e.admin, e.friend.ID, 1)
	reserve("first")
	setConnectionEnabled(e.admin, cid, false)
	if botsCreatedBy(e.friend.ID) != 0 {
		t.Fatal("a disconnected ASF still holds the slot")
	}
	setConnectionEnabled(e.admin, cid, true)
	other := newFakeASF(t)
	other.set(func(f *fakeASF) { f.bots["first"] = &fakeBot{Status: 1} })
	addr := other.srv.URL
	if err := try(func() { updateConnection(e.admin, cid, connectionPatch{Address: &addr}) }); err != nil {
		t.Fatalf("address change blocked: %v", err)
	}
	if botsCreatedBy(e.friend.ID) != 0 || friendCanUse(e, cid, "first") {
		t.Fatal("the reservation followed the connection to another ASF")
	}
}

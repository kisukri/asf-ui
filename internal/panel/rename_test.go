package panel

import (
	"context"
	"testing"
	"time"
)

func renameEnv(t *testing.T) (*testEnv, *fakeASF, int64) {
	e := setupEnv(t)
	renamePoll = 10 * time.Millisecond
	t.Cleanup(func() { renamePoll = 1500 * time.Millisecond })
	f := newFakeASF(t)
	f.bots["123"] = &fakeBot{Connected: true, Paused: true, Status: 1}
	f.bots["other"] = &fakeBot{Connected: true, Paused: true, Status: 1}
	cid := e.addConn(t, f, "c1")
	return e, f, cid
}

func TestRenameKeepsEverything(t *testing.T) {
	e, f, cid := renameEnv(t)
	bid := botID(t, cid, "123")
	assignBot(e.admin, bid, &e.friend.ID)
	tid := newTask(t, e.friend, cid, "123", "440", "rename-key-0001")

	res := renameBot(context.Background(), e.admin, cid, "123", "main-acc")
	if res["bot"] != "main-acc" || res["loaded"] != true {
		t.Fatalf("rename result: %v", res)
	}
	if _, old := f.bots["123"]; old {
		t.Fatal("old name should be gone from ASF")
	}
	nb := f.bot("main-acc")
	if !nb.Connected {
		t.Fatal("a running bot should be started again after the rename")
	}
	if !sameIDs(nb.Idle, ids(440)) {
		t.Fatalf("config games travel with the bot: %v", nb.Idle)
	}
	if botID(t, cid, "main-acc") != bid {
		t.Fatal("db row must keep its id")
	}
	if taskStatus(tid) != "running" {
		t.Fatalf("task should keep running, got %s", taskStatus(tid))
	}
	if !friendCanUse(e, cid, "main-acc") || friendCanUse(e, cid, "123") {
		t.Fatal("assignment follows the new name")
	}

	refreshConn(e, cid)
	if !friendCanUse(e, cid, "main-acc") || taskStatus(tid) != "running" {
		t.Fatal("refreshing the connection must not forget the renamed bot")
	}
	sched.syncBot(bid)
	if taskStatus(tid) != "running" || !sameIDs(f.bot("main-acc").Idle, ids(440)) {
		t.Fatal("scheduler keeps working with the new name")
	}
}

func TestRenamePermissionsAndValidation(t *testing.T) {
	e, f, cid := renameEnv(t)
	bid := botID(t, cid, "123")
	assignBot(e.admin, bid, &e.friend.ID)

	if err := try(func() { renameBot(context.Background(), e.friend, cid, "123", "mine") }); err == nil || err.Code != "forbidden" {
		t.Fatalf("an assignee who didn't create the bot can't rename it: %v", err)
	}
	for _, bad := range []string{"other", "ASF", "has space", "a/b", "123"} {
		if err := try(func() { renameBot(context.Background(), e.admin, cid, "123", bad) }); err == nil {
			t.Fatalf("name %q should be refused", bad)
		}
	}
	if f.renames != 0 {
		t.Fatal("nothing may reach ASF for refused names")
	}

	exec(db, "UPDATE bots SET created_by = ? WHERE id = ?", e.friend.ID, bid)
	exec(db, "DELETE FROM rate_limits")
	renameBot(context.Background(), e.friend, cid, "123", "friend-bot")
	if !friendCanUse(e, cid, "friend-bot") {
		t.Fatal("the creator can rename their own bot")
	}
}

func TestRenameStoppedBotStaysStopped(t *testing.T) {
	e, f, cid := renameEnv(t)
	f.set(func(f *fakeASF) { f.bots["123"].Connected = false })
	renameBot(context.Background(), e.admin, cid, "123", "parked")
	if f.bot("parked").Connected {
		t.Fatal("a stopped bot shouldn't be started by a rename")
	}
}

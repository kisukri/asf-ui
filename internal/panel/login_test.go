package panel

import (
	"context"
	"testing"
	"time"
)

func loginEnv(t *testing.T, guard int) (*testEnv, *fakeASF, int64, *fakeLogin) {
	e := setupEnv(t)
	loginPoll = 5 * time.Millisecond
	t.Cleanup(func() { loginPoll = 1500 * time.Millisecond })
	f := newFakeASF(t)
	l := &fakeLogin{guard: guard, code: "AB12C", inputs: map[int]string{}}
	f.bots["b1"] = &fakeBot{Paused: true, Status: 1, Login: l}
	return e, f, e.addConn(t, f, "c1"), l
}

func TestPasswordLoginAnswersQRPrompt(t *testing.T) {
	e, f, cid, l := loginEnv(t, inputSteamGuard)
	f.set(func(f *fakeASF) { f.start(f.bots["b1"]) })
	if l.required != inputQrLogin || l.mails != 0 {
		t.Fatal("without an answer asf stops at the QR question and no mail goes out")
	}
	r := passwordStart(context.Background(), e.admin, cid, "b1", "", "")
	if r["required_input"] != "steam_guard" || l.mails != 1 {
		t.Fatalf("should get past the question and ask for the mail code: %v, mails %d", r, l.mails)
	}
	submitCode(e.admin, cid, "b1", "steam_guard", "WRONG")
	if s := qrStatus(e.admin, cid, "b1"); s["online"] != false || s["required_input"] != "steam_guard" {
		t.Fatalf("a wrong code asks again: %v", s)
	}
	submitCode(e.admin, cid, "b1", "steam_guard", "ab12c")
	if !f.bot("b1").Connected {
		t.Fatal("the right code logs in")
	}
	if r := passwordStart(context.Background(), e.admin, cid, "b1", "", ""); r["online"] != true || l.mails != 1 {
		t.Fatalf("an online bot is left alone: %v", r)
	}
}

func TestLoginSwitchesBetweenQRAndPassword(t *testing.T) {
	e, _, cid, l := loginEnv(t, inputTwoFactor)
	qrStart(e.admin, cid, "b1")
	if !l.qr {
		t.Fatal("QR login should be running")
	}
	if r := passwordStart(context.Background(), e.admin, cid, "b1", "", ""); r["required_input"] != "two_factor" {
		t.Fatalf("switching back to the password: %v", r)
	}
}

func TestPasswordLoginHeadless(t *testing.T) {
	e, f, cid, l := loginEnv(t, inputTwoFactor)
	f.set(func(f *fakeASF) { f.headless = true })
	if r := passwordStart(context.Background(), e.admin, cid, "b1", "", ""); r["required_input"] != "two_factor" {
		t.Fatalf("headless asks for the code directly: %v", r)
	}
	if l.inputs[inputQrLogin] != "" {
		t.Fatal("no leftover QR answer in headless mode")
	}
}

func TestCreateBotWithPasswordReachesCode(t *testing.T) {
	e, f, cid, _ := loginEnv(t, inputSteamGuard)
	l := &fakeLogin{guard: inputSteamGuard, code: "AB12C", inputs: map[int]string{}}
	f.set(func(f *fakeASF) { f.onCreate = func() *fakeBot { return &fakeBot{Status: 1, Login: l} } })
	r := createBot(e.admin, cid, "fresh", "password", "someone", "pw-pw-pw", nil)
	if r["required_input"] != "steam_guard" || l.mails != 1 {
		t.Fatalf("a new bot should be waiting for the mail code: %v, mails %d", r, l.mails)
	}
}

func TestOnlyPermittedUsersCanStartLogin(t *testing.T) {
	e, _, cid, l := loginEnv(t, inputSteamGuard)
	if try(func() { passwordStart(context.Background(), e.friend, cid, "b1", "", "") }) == nil || l.mails != 0 {
		t.Fatal("someone else's bot must be off limits")
	}
}

func TestRejectedPasswordCanBeReentered(t *testing.T) {
	e, f, cid, l := loginEnv(t, inputSteamGuard)
	l.want, l.account = "someone:right-pw", "someone:wrong-pw"
	r := passwordStart(context.Background(), e.admin, cid, "b1", "", "")
	if r["rejected"] != true || r["can_edit"] != true {
		t.Fatalf("a turned down password is reported as such: %v", r)
	}
	if l.tries != 1 {
		t.Fatalf("one click is one attempt, steam counts them: %d", l.tries)
	}
	r = passwordStart(context.Background(), e.admin, cid, "b1", "someone", "right-pw")
	if r["required_input"] != "steam_guard" || l.mails != 1 || f.lostEnabled {
		t.Fatalf("the new password should reach the code step: %v, mails %d", r, l.mails)
	}

	bid := botID(t, cid, "b1")
	assignBot(e.admin, bid, &e.friend.ID)
	if r := passwordStart(context.Background(), e.friend, cid, "b1", "", ""); r["can_edit"] != false {
		t.Fatalf("an assignee can log the bot in but not change its account: %v", r)
	}
	if err := try(func() { passwordStart(context.Background(), e.friend, cid, "b1", "mine", "my-pw-123") }); err == nil || err.Code != "forbidden" || l.account != "someone:right-pw" {
		t.Fatalf("account change must be refused: %v %s", err, l.account)
	}
}

package panel

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	qrcode "github.com/skip2/go-qrcode"
)

const (
	inputSteamGuard = 3
	inputTwoFactor  = 5
	inputQrLogin    = 8
)

var (
	newBotNameRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,32}$`)
	steamLoginRe = regexp.MustCompile(`^[A-Za-z0-9_]{1,64}$`)
	steamCodeRe  = regexp.MustCompile(`^[A-Za-z0-9]{5}$`)
)

func (c *AsfClient) CreateBot(name, login, password string) {
	checkBot(name)
	conf := M{"Enabled": true}
	if login != "" {
		conf["SteamLogin"] = login
	}
	if password != "" {
		conf["SteamPassword"] = password
	}
	checkBotResult(name, c.request("POST", "/Api/Bot/"+url.PathEscape(name), M{"BotConfig": conf}))
}

func (c *AsfClient) Input(bot string, inputType int, value string) {
	checkBot(bot)
	c.request("POST", "/Api/Bot/"+url.PathEscape(bot)+"/Input", M{"Type": inputType, "Value": value})
}

func nowPlaying(u *CurrentUser) []M {
	out := []M{}
	for _, c := range accessibleConnections(u.ID) {
		if !c.Bool("enabled") {
			continue
		}
		names := visibleBotNames(u.ID, c.Int("id"))
		if len(names) == 0 {
			continue
		}
		var live map[string]M
		liveErr := try(func() { live = liveStatus(c, false) })
		admin := adminOwns(u, c)
		assigned := map[string]string{}
		if admin {
			assigned = assignedNames(c.Int("id"))
		}
		for _, name := range names {
			brow := one(db, "SELECT id FROM bots WHERE connection_id = ? AND name = ?", c.Int("id"), name)
			tasks := []M{}
			for _, r := range all(db, taskSelect+" WHERE t.bot_id = ? AND (t.user_id = ? OR ?) AND t.status IN ('running','queued') ORDER BY t.created_at",
				brow.Int("id"), u.ID, admin) {
				tasks = append(tasks, taskDTO(r, u.ID))
			}
			item := M{"connection": M{"id": c.Int("id"), "name": displayName(c, u.ID)}, "bot": name, "playtime": tasks,
				"farming_games": []M{}, "config_games": []M{}, "state": "unknown", "state_text": "无法读取状态", "online": false,
				"assigned_to": nullable(assigned[name], true)}
			if liveErr != nil {
				item["error"] = liveErr.Message
			} else if s, ok := live[name]; ok {
				key, text := farmState(s)
				item["state"], item["state_text"], item["online"] = key, text, s["online"]
				item["needs_input"], item["required_input"] = s["needs_input"], s["required_input"]
				f := s["farming"].(M)
				switch key {
				case "farming":
					item["farming_games"] = f["current_games"]
				case "idling":
					taskApps := map[int64]bool{}
					for _, tk := range tasks {
						taskApps[tk["app_id"].(int64)] = true
					}
					var own []int64
					for _, g := range s["idle_games"].([]int64) {
						if !taskApps[g] {
							own = append(own, g)
						}
					}
					names := namesIn(own, "zh", maxGamesPlayedConcurrently, 0) // polled often, don't wait for steam
					cg := []M{}
					for _, g := range own {
						cg = append(cg, M{"app_id": g, "name": names[g]})
					}
					item["config_games"] = cg
				}
			}
			item["active"] = len(tasks) > 0 || len(item["farming_games"].([]M)) > 0 || len(item["config_games"].([]M)) > 0
			out = append(out, item)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i]["active"].(bool) && !out[j]["active"].(bool) })
	return out
}

func botHosts(u *CurrentUser) []Row {
	if u.IsAdmin {
		return all(db, "SELECT * FROM asf_connections WHERE user_id = ? AND enabled = 1 ORDER BY id", u.ID)
	}
	return all(db, `SELECT c.* FROM asf_connections c JOIN users o ON o.id = c.user_id
		WHERE c.allow_user_bots = 1 AND c.enabled = 1 AND o.is_admin = 1 AND o.is_active = 1 ORDER BY c.id`)
}

func botsCreatedBy(uid int64) int64 {
	return creationSlotsUsed(db, uid)
}

func myBotsInfo(u *CurrentUser) M {
	quota := int64(-1)
	if !u.IsAdmin {
		quota = one(db, "SELECT bot_quota FROM users WHERE id = ?", u.ID).Int("bot_quota")
	}
	hosts := []M{}
	for _, c := range botHosts(u) {
		var headless any
		_ = try(func() { headless = clientFor(c).Headless() })
		hosts = append(hosts, M{"connection_id": c.Int("id"), "name": displayName(c, u.ID), "qr_supported": headless != true})
	}
	return M{"quota": quota, "used": botsCreatedBy(u.ID), "pending": pendingCreations(db, u.ID), "hosts": hosts}
}

func createBot(u *CurrentUser, cid int64, name, method, login, password string, assignTo *int64) M {
	var host Row
	for _, c := range botHosts(u) {
		if c.Int("id") == cid {
			host = c
		}
	}
	if host == nil {
		panic(notFound("ASF 连接"))
	}
	name, login = strings.TrimSpace(name), strings.TrimSpace(login)
	if !newBotNameRe.MatchString(name) || strings.EqualFold(name, "ASF") {
		fail(400, "invalid_bot", "Bot 名称只能用字母、数字、下划线和短横线（1–32 位），且不能叫 ASF。")
	}
	switch method {
	case "password":
		checkSteamLogin(login, password)
	case "qr":
		if login != "" && !steamLoginRe.MatchString(login) {
			fail(400, "invalid_login", "Steam 账号名只能包含字母、数字和下划线。")
		}
		password = ""
	default:
		fail(400, "invalid_request", "请选择登录方式。")
	}
	if u.IsAdmin {
		if assignTo != nil {
			t := one(db, "SELECT is_admin FROM users WHERE id = ?", *assignTo)
			if t == nil {
				panic(notFound("用户"))
			}
			if t.Bool("is_admin") {
				fail(400, "invalid_request", "只能分配给普通用户。")
			}
		}
	} else {
		checkCreationQuota(db, u.ID)
		assignTo = &u.ID
	}
	if !rateHit(db, "bot_create", strconv.FormatInt(u.ID, 10), 10, 3600) {
		fail(429, "rate_limited", "新建 Bot 过于频繁，请稍后再试。")
	}
	client := clientFor(host)
	if method == "qr" && client.Headless() == true {
		fail(409, "qr_unavailable", "这个 ASF 开启了 Headless（无头模式），不支持扫码登录。",
			"请改用密码登录，或请管理员在 ASF.json 中把 Headless 改为 false 后重启 ASF。")
	}
	for existing := range client.ListBots() {
		if strings.EqualFold(existing, name) {
			fail(409, "bot_exists", "ASF 中已经有同名的 Bot，请换一个名称。")
		}
	}
	opID := reserveCreation(u, host, name, method, assignTo)
	if e := try(func() { client.CreateBot(name, login, password) }); e != nil {
		if !isUncertain(e) {
			exec(db, "DELETE FROM bot_creations WHERE id = ?", opID)
			panic(e)
		}
		var bots map[string]map[string]any
		if try(func() { bots = client.ListBots() }) != nil || bots[name] == nil {
			fail(503, "pending", "正在确认这个 Bot 是否已创建，请稍后刷新。")
		}
	}
	res := M{"bot": name, "connection_id": cid, "method": method, "warnings": []string{}}
	var summary M
	for i := 0; i < 10 && summary == nil; i++ {
		time.Sleep(loginPoll)
		if e := try(func() {
			if b, ok := client.GetBots([]string{name})[name]; ok {
				summary = summarizeBot(name, b)
			}
		}); e != nil {
			res["login_error"] = e.toMap()
			break
		}
	}
	// register it only now: until ASF has loaded the bot, a refresh would take it for a deleted one
	botID := finishCreation(opID, u.IP)
	if botID == 0 {
		fail(409, "pending", "正在确认这个 Bot 是否已创建，请稍后刷新。")
	}
	invalidateFarming(cid)
	res["bot_id"], res["loaded"] = botID, summary != nil
	if summary != nil {
		if e := try(func() {
			if method == "qr" {
				startQR(client, name)
			} else if s := passwordLogin(client, name); s != nil {
				summary = s
			}
		}); e != nil {
			res["login_error"] = e.toMap()
			return res
		}
		res["online"], res["needs_input"], res["required_input"] = summary["online"], summary["needs_input"], summary["required_input"]
		res["rejected"] = method == "password" && summary["online"] == false && summary["keep_running"] == false && summary["required_input"] == "qr_code"
	}
	return res
}

func loginTarget(u *CurrentUser, cid int64, bot string) Row {
	var crow Row
	if e := try(func() { crow, _ = ownedBot(u.ID, cid, bot) }); e != nil {
		if !u.IsAdmin {
			panic(e)
		}
		crow = getOwnedConnection(u.ID, cid)
		if !crow.Bool("enabled") || !isSafeBotName(bot) ||
			one(db, "SELECT 1 FROM bots WHERE connection_id = ? AND name = ? AND present = 1", cid, bot) == nil {
			panic(e)
		}
	}
	return crow
}

func submitCode(u *CurrentUser, cid int64, bot, kind, code string) string {
	crow := loginTarget(u, cid, bot)
	typ := map[string]int{"steam_guard": inputSteamGuard, "two_factor": inputTwoFactor}[kind]
	if typ == 0 {
		fail(400, "invalid_request", "请选择验证码类型。")
	}
	code = strings.ToUpper(strings.TrimSpace(code))
	if !steamCodeRe.MatchString(code) {
		fail(400, "invalid_code", "验证码应为 5 位字母或数字。")
	}
	if !rateHit(db, "bot_input", strconv.FormatInt(u.ID, 10), 10, 600) {
		fail(429, "rate_limited", "提交过于频繁，请稍后再试。")
	}
	client := clientFor(crow)
	stopAndWait(client, bot)
	client.Input(bot, typ, code)
	_ = try(func() { client.StartBot(bot) })
	record(db, "bot_input", "farming", auditOpt{UserID: u.ID, IP: u.IP, Target: fmt.Sprintf("connection:%d/%s", cid, bot),
		Detail: M{"kind": kind}})
	invalidateFarming(cid)
	return "已提交验证码，ASF 正在重新登录，几秒后刷新即可看到结果。"
}

var loginPoll = 1500 * time.Millisecond

func botSummary(client *AsfClient, bot string) (s M) {
	_ = try(func() {
		if b, ok := client.GetBots([]string{bot})[bot]; ok {
			s = summarizeBot(bot, b)
		}
	})
	return s
}

func stopAndWait(client *AsfClient, bot string) {
	if s := botSummary(client, bot); s == nil || !s["keep_running"].(bool) {
		return
	}
	_ = try(func() { client.StopBot(bot) })
	for i := 0; i < 6; i++ {
		if s := botSummary(client, bot); s != nil && !s["keep_running"].(bool) {
			return
		}
		time.Sleep(loginPoll)
	}
}

// non-headless asf asks "QR? Y/N" before any password login and gives up without an answer, so say N for them.
// comes back once the bot is online or has stopped. no second try: if it's asking about QR again, steam said no
func passwordLogin(client *AsfClient, bot string) M {
	stopAndWait(client, bot)
	if client.Headless() != true {
		client.Input(bot, inputQrLogin, "N")
	}
	_ = try(func() { client.StartBot(bot) })
	var last M
	for i := 0; i < 24; i++ {
		time.Sleep(loginPoll)
		s := botSummary(client, bot)
		if s == nil {
			continue
		}
		last = s
		if s["online"].(bool) || !s["keep_running"].(bool) {
			break
		}
	}
	return last
}

func checkSteamLogin(login, password string) {
	if !steamLoginRe.MatchString(login) {
		fail(400, "invalid_login", "Steam 账号名只能包含字母、数字和下划线。", "这里填登录用的账号名，不是昵称或邮箱。")
	}
	if password == "" || runeLen(password) > 256 || ctrlRe.MatchString(password) {
		fail(400, "invalid_password", "请填写 Steam 密码。")
	}
}

func changeSteamLogin(ctx context.Context, u *CurrentUser, client *AsfClient, cid int64, bot, login, password string) {
	brow := one(db, "SELECT id FROM bots WHERE connection_id = ? AND name = ? AND present = 1", cid, bot)
	if brow == nil {
		panic(notFound("Bot"))
	}
	unlock := lockBot(ctx, brow.Int("id"))
	defer unlock()
	crow := recheckAccess(u, cid, bot)
	if !canDeleteBot(u, crow, one(db, "SELECT created_by FROM bots WHERE id = ?", brow.Int("id"))) {
		fail(403, "forbidden", "只有创建这个 Bot 的人或管理员可以修改它的 Steam 账号。")
	}
	raw, ok := client.GetBots([]string{bot})[bot]
	conf, _ := raw["BotConfig"].(map[string]any)
	if !ok || conf == nil {
		fail(502, "asf_error", "读不到这个 Bot 的 ASF 配置。")
	}
	client.SetConfig(bot, conf, map[string]any{"SteamLogin": login, "SteamPassword": password, "PasswordFormat": 0})
	// ASF drops the bot and loads it again. Keep the lock until it's back, or others take it for deleted.
	time.Sleep(3 * loginPoll)
	for i := 0; i < 8 && botSummary(client, bot) == nil; i++ {
		time.Sleep(loginPoll)
	}
}

func passwordStart(ctx context.Context, u *CurrentUser, cid int64, bot, login, password string) M {
	crow := loginTarget(u, cid, bot)
	login = strings.TrimSpace(login)
	change := login != "" || password != ""
	if change {
		checkSteamLogin(login, password)
	}
	if !rateHit(db, "bot_login", strconv.FormatInt(u.ID, 10), 10, 600) {
		fail(429, "rate_limited", "操作过于频繁，请稍后再试。")
	}
	client := clientFor(crow)
	s := botSummary(client, bot)
	if s == nil {
		panic(notFound("Bot"))
	}
	if !s["online"].(bool) {
		if change {
			changeSteamLogin(ctx, u, client, cid, bot, login, password)
		}
		if r := passwordLogin(client, bot); r != nil {
			s = r
		}
		record(db, "bot_password_start", "farming", auditOpt{UserID: u.ID, IP: u.IP, Target: fmt.Sprintf("connection:%d/%s", cid, bot),
			Detail: M{"changed_login": change}})
		invalidateFarming(cid)
	}
	req := s["required_input"]
	meta := one(db, "SELECT created_by FROM bots WHERE connection_id = ? AND name = ?", cid, bot)
	return M{"online": s["online"], "keep_running": s["keep_running"], "required_input": req,
		"rejected": !s["online"].(bool) && !s["keep_running"].(bool) && req == "qr_code", "can_edit": canDeleteBot(u, crow, meta)}
}

func startQR(client *AsfClient, bot string) {
	for i := 0; i < 6; i++ {
		if s := botSummary(client, bot); s != nil && (!s["keep_running"].(bool) || s["needs_input"].(bool)) {
			break
		}
		time.Sleep(loginPoll)
	}
	client.Input(bot, inputQrLogin, "Y")
	_ = try(func() { client.StartBot(bot) })
}

func qrStart(u *CurrentUser, cid int64, bot string) string {
	crow := loginTarget(u, cid, bot)
	if !rateHit(db, "bot_login", strconv.FormatInt(u.ID, 10), 10, 600) {
		fail(429, "rate_limited", "操作过于频繁，请稍后再试。")
	}
	client := clientFor(crow)
	if client.Headless() == true {
		fail(409, "qr_unavailable", "这个 ASF 开启了 Headless（无头模式），不支持扫码登录。",
			"请改用验证码，或请管理员在 ASF.json 中把 Headless 改为 false 后重启 ASF。")
	}
	_ = try(func() { client.StopBot(bot) })
	startQR(client, bot)
	record(db, "bot_qr_start", "farming", auditOpt{UserID: u.ID, IP: u.IP, Target: fmt.Sprintf("connection:%d/%s", cid, bot)})
	invalidateFarming(cid)
	return "正在生成二维码…"
}

func qrStatus(u *CurrentUser, cid int64, bot string) M {
	crow := loginTarget(u, cid, bot)
	raw, ok := clientFor(crow).GetBots([]string{bot})[bot]
	if !ok {
		panic(notFound("Bot"))
	}
	s := summarizeBot(bot, raw)
	res := M{"online": s["online"], "keep_running": s["keep_running"], "needs_input": s["needs_input"], "required_input": s["required_input"], "qr": nil}
	if link, _ := raw["QrChallengeURL"].(string); link != "" {
		if png, err := qrcode.Encode(link, qrcode.Medium, 280); err == nil {
			res["qr"] = "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
		}
	}
	return res
}

func canDeleteBot(u *CurrentUser, crow, meta Row) bool {
	return crow.Int("user_id") == u.ID || (meta != nil && !meta.Null("created_by") && meta.Int("created_by") == u.ID)
}

func deleteBot(u *CurrentUser, cid int64, bot string) {
	_, brow := ownedBot(u.ID, cid, bot)
	id := brow.Int("id")
	ctx, cancel := adminLockCtx()
	defer cancel()
	unlock := lockBot(ctx, id)
	defer unlock()
	crow := recheckAccess(u, cid, bot)
	brow = one(db, "SELECT created_by FROM bots WHERE id = ? AND connection_id = ? AND name = ? AND present = 1", id, cid, bot)
	if brow == nil {
		panic(notFound("Bot"))
	}
	if !canDeleteBot(u, crow, brow) {
		fail(403, "forbidden", "只有创建这个 Bot 的人或管理员可以删除它。")
	}
	client := clientFor(crow)
	audit := auditOpt{UserID: u.ID, IP: u.IP, Target: fmt.Sprintf("connection:%d/%s", cid, bot)}
	if e := try(func() { client.DeleteBot(bot) }); e != nil {
		// A lost response can mean the remote deletion already succeeded.
		var remaining map[string]map[string]any
		if !isUncertain(e) || try(func() { remaining = client.ListBots() }) != nil || remaining[bot] != nil {
			audit.Outcome = e.Code
			record(db, "bot_delete", "farming", audit)
			panic(e)
		}
	}
	db.tx(func(tx Q) {
		// SQLite cascades to the bot's tasks, assignments and play state.
		exec(tx, "DELETE FROM bots WHERE id = ? AND connection_id = ? AND name = ?", id, cid, bot)
		record(tx, "bot_delete", "farming", audit)
	})
	invalidateFarming(cid)
}

func (c *AsfClient) RenameBot(bot, newName string) {
	checkBot(bot)
	checkBot(newName)
	c.request("POST", "/Api/Bot/"+url.PathEscape(bot)+"/Rename", M{"NewName": newName})
}

var renamePoll = 1500 * time.Millisecond

func renameTarget(u *CurrentUser, cid int64, bot string) (Row, Row) {
	crow := loginTarget(u, cid, bot)
	brow := one(db, "SELECT * FROM bots WHERE connection_id = ? AND name = ? AND present = 1", cid, bot)
	if brow == nil {
		panic(notFound("Bot"))
	}
	if !canDeleteBot(u, crow, brow) {
		fail(403, "forbidden", "只有创建这个 Bot 的人或管理员可以改名。")
	}
	return crow, brow
}

// asf moves the bot's files and reloads it under the new name; the db row keeps its id so tasks/assignment stay
func renameBot(ctx context.Context, u *CurrentUser, cid int64, bot, newName string) M {
	newName = strings.TrimSpace(newName)
	if !newBotNameRe.MatchString(newName) || !isSafeBotName(newName) {
		fail(400, "invalid_bot", "Bot 名称只能用字母、数字、下划线和短横线（1–32 位），且不能叫 ASF。")
	}
	if newName == bot {
		fail(400, "invalid_request", "新名字和现在的一样。")
	}
	_, brow := renameTarget(u, cid, bot)
	if !rateHit(db, "bot_rename", strconv.FormatInt(u.ID, 10), 10, 3600) {
		fail(429, "rate_limited", "操作过于频繁，请稍后再试。")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	botID := brow.Int("id")
	unlock := lockBot(ctx, botID)
	defer func() {
		if unlock != nil {
			unlock()
		}
	}()
	crow, brow := renameTarget(u, cid, bot)
	if brow.Int("id") != botID {
		panic(notFound("Bot"))
	}
	client := clientFor(crow)
	client.Ctx = ctx
	botState(botID)
	if e := resolvePending(client, crow, brow); e != nil {
		fail(503, "pending", "上一次保存还没有确认完成，ASF 暂时连不上。请稍后再试。")
	}
	if one(db, "SELECT 1 FROM bot_play_state WHERE bot_id = ? AND pending_ops IS NOT NULL", botID) != nil {
		fail(409, "pending", "上一次保存还没有确认完成，请等它完成后再改名。")
	}
	if one(db, "SELECT 1 FROM bot_creations WHERE connection_id = ? AND name = ?", cid, newName) != nil {
		fail(409, "pending", "正在确认这个 Bot 是否已创建，请稍后刷新。")
	}
	live := client.ListBots()
	for existing := range live {
		if strings.EqualFold(existing, newName) {
			fail(409, "bot_exists", "ASF 中已经有同名的 Bot，请换一个名称。")
		}
	}
	raw, ok := live[bot]
	if !ok {
		panic(notFound("Bot"))
	}
	wasRunning := summarizeBot(bot, raw)["keep_running"].(bool)

	if e := try(func() { client.RenameBot(bot, newName) }); e != nil {
		// the answer may have been lost after asf already renamed it
		var after map[string]map[string]any
		if e2 := try(func() { after = client.ListBots() }); e2 != nil {
			panic(e)
		}
		if _, gone := after[bot]; gone {
			panic(e)
		}
		if _, there := after[newName]; !there {
			panic(e)
		}
	}
	db.tx(func(tx Q) {
		// ASF had no bot of that name a moment ago, so any row for it is a leftover
		exec(tx, "DELETE FROM bots WHERE connection_id = ? AND name = ? AND id != ?", cid, newName, botID)
		exec(tx, "UPDATE bots SET name = ?, last_seen_at = ? WHERE id = ?", newName, now(), botID)
		record(tx, "bot_rename", "farming", auditOpt{UserID: u.ID, IP: u.IP, Target: fmt.Sprintf("connection:%d/%s", cid, newName),
			Detail: M{"from": bot, "to": newName}})
	})

	loaded := false
	for i := 0; i < 10 && !loaded; i++ {
		_ = try(func() {
			if b, ok := client.GetBots([]string{newName})[newName]; ok {
				loaded = true
				if wasRunning && !summarizeBot(newName, b)["keep_running"].(bool) {
					client.StartBot(newName)
				}
			}
		})
		if !loaded {
			time.Sleep(renamePoll)
		}
	}
	unlock()
	unlock = nil
	invalidateFarming(cid)
	sched.syncBot(botID)
	res := M{"bot": newName, "loaded": loaded}
	if !loaded {
		res["message"] = "ASF 已改名，但还没有用新名字加载这个 Bot。如果 ASF 关闭了配置监视，请重启 ASF。"
	}
	return res
}

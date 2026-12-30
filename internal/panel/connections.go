package panel

import (
	"fmt"
	"log/slog"
	"sort"
	"strconv"
	"strings"
)

var testLimit = [2]int64{12, 600}

func aad(userID int64, field string) string {
	return "asf_connection:" + strconv.FormatInt(userID, 10) + ":" + field
}

func ownerIsAdmin(userID int64) bool {
	r := one(db, "SELECT is_admin, is_active FROM users WHERE id = ?", userID)
	return r != nil && r.Bool("is_admin") && r.Bool("is_active")
}

func clientFor(crow Row) *AsfClient {
	uid := crow.Int("user_id")
	u := box.Decrypt(crow.Str("url_enc"), aad(uid, "url"))
	pw := ""
	if !crow.Null("password_enc") {
		pw = box.Decrypt(crow.Str("password_enc"), aad(uid, "password"))
	}
	return &AsfClient{Target: parseTarget(u, ownerIsAdmin(uid)), Password: pw}
}

func maskTarget(t Target) string {
	h := t.Host
	var masked string
	if len(h) <= 6 {
		masked = h[:1] + "***"
	} else {
		masked = h[:3] + "***" + h[len(h)-5:]
	}
	suffix := ""
	if t.Path != "" {
		suffix = "/…"
	}
	return fmt.Sprintf("%s://%s:%d%s", t.Scheme, masked, t.Port, suffix)
}

func validateConnName(name string) string {
	name = strings.TrimSpace(stripCtrl(name, ""))
	if n := runeLen(name); n < 1 || n > 40 {
		fail(400, "invalid_name", "连接名称需为 1–40 个字符。")
	}
	return name
}

func validateIPCPassword(pw string) {
	if runeLen(pw) > 256 || ctrlRe.MatchString(pw) {
		fail(400, "invalid_password", "IPC 密码不能超过 256 个字符，且不能包含控制字符。")
	}
}

func getOwnedConnection(uid, cid int64) Row {
	r := one(db, "SELECT * FROM asf_connections WHERE id = ? AND user_id = ?", cid, uid)
	if r == nil {
		panic(notFound("ASF 连接"))
	}
	return r
}

func connectionDTO(c Row) M {
	bots := []string{}
	for _, r := range all(db, "SELECT name FROM bots WHERE connection_id = ? AND present = 1 ORDER BY name", c.Int("id")) {
		bots = append(bots, r.Str("name"))
	}
	assigned := M{}
	for _, r := range all(db, `SELECT b.name, u.username FROM bot_assignments a JOIN bots b ON b.id = a.bot_id
		JOIN users u ON u.id = a.user_id WHERE b.connection_id = ? AND a.user_id != ?`, c.Int("id"), c.Int("user_id")) {
		assigned[r.Str("name")] = r.Str("username")
	}
	active := scalar(db, "SELECT COUNT(*) FROM playtime_tasks WHERE connection_id = ? AND status IN ('running','queued')", c.Int("id"))
	status := c.Str("status")
	if !c.Bool("enabled") {
		status = "disabled"
	}
	return M{
		"id": c.Int("id"), "name": c.Str("name"), "address_hint": c.Str("url_hint"), "has_password": !c.Null("password_enc"),
		"enabled": c.Bool("enabled"), "status": status, "status_text": statusLabel(status),
		"status_message": c["status_message"], "asf_version": c["asf_version"], "last_tested_at": c["last_tested_at"],
		"last_ok_at": c["last_ok_at"], "allow_user_bots": c.Bool("allow_user_bots"), "bots": bots, "assigned": assigned, "active_tasks": active, "created_at": c["created_at"],
	}
}

func listConnections(uid int64) []M {
	out := []M{}
	for _, r := range all(db, "SELECT * FROM asf_connections WHERE user_id = ? ORDER BY id", uid) {
		out = append(out, connectionDTO(r))
	}
	return out
}

func createConnection(u *CurrentUser, name, address, password string) M {
	if !u.IsAdmin && !cfg.AllowUserConnections {
		fail(403, "forbidden", "本站未开放自行添加 ASF 连接。", "请联系管理员为你分配 Bot。")
	}
	name = validateConnName(name)
	validateIPCPassword(password)
	t := parseTarget(address, u.IsAdmin)
	if scalar(db, "SELECT COUNT(*) FROM asf_connections WHERE user_id = ?", u.ID) >= int64(cfg.MaxConnectionsPerUser) {
		fail(409, "too_many", fmt.Sprintf("每个账户最多添加 %d 个 ASF 连接。", cfg.MaxConnectionsPerUser))
	}
	if one(db, "SELECT 1 FROM asf_connections WHERE user_id = ? AND name = ?", u.ID, name) != nil {
		fail(409, "name_taken", "你已经有同名的连接了，请换一个名称。")
	}
	hitTestLimit(u)
	var pwEnc any
	if password != "" {
		pwEnc = box.Encrypt(password, aad(u.ID, "password"))
	}
	var cid int64
	db.tx(func(tx Q) {
		ts := now()
		cid = lastID(exec(tx, `INSERT INTO asf_connections (user_id, name, url_enc, url_hint, url_fingerprint, password_enc,
			enabled, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, 'untested', ?, ?)`,
			u.ID, name, box.Encrypt(t.Display(), aad(u.ID, "url")), maskTarget(t),
			fingerprint(t), pwEnc, ts, ts))
		record(tx, "connection_create", "connection", auditOpt{UserID: u.ID, IP: u.IP,
			Target: fmt.Sprintf("connection:%d", cid), Detail: M{"name": name}})
	})
	return probeConnection(u, getOwnedConnection(u.ID, cid))
}

type connectionPatch struct {
	Name          *string `json:"name"`
	Address       *string `json:"address"`
	Password      *string `json:"ipc_password"`
	ClearPassword bool    `json:"clear_password"`
	// the new address leads to the same ASF, so its bots are still the ones we know
	SameASF bool `json:"same_asf"`
}

func fingerprint(t Target) string { return box.Fingerprint(fmt.Sprintf("%s:%d", t.Host, t.Port)) }

func updateConnection(u *CurrentUser, cid int64, in connectionPatch) (M, []string) {
	name, address, password := in.Name, in.Address, in.Password
	row := getOwnedConnection(u.ID, cid)
	sets := []string{}
	args := []any{}
	fields := []string{}
	changedTarget, moved := false, false
	if name != nil && strings.TrimSpace(*name) != "" && strings.TrimSpace(*name) != row.Str("name") {
		n := validateConnName(*name)
		if one(db, "SELECT 1 FROM asf_connections WHERE user_id = ? AND name = ? AND id != ?", u.ID, n, cid) != nil {
			fail(409, "name_taken", "你已经有同名的连接了，请换一个名称。")
		}
		sets, args, fields = append(sets, "name = ?"), append(args, n), append(fields, "name")
	}
	if address != nil && strings.TrimSpace(*address) != "" {
		t := parseTarget(*address, u.IsAdmin)
		sets = append(sets, "url_enc = ?", "url_hint = ?", "url_fingerprint = ?")
		args = append(args, box.Encrypt(t.Display(), aad(u.ID, "url")), maskTarget(t), fingerprint(t))
		fields = append(fields, "url_hint")
		changedTarget = true
		old := Target{}
		if try(func() { old = clientFor(row).Target }) != nil && fingerprint(t) == row.Str("url_fingerprint") {
			old = t // the stored address can't be decrypted any more, but it was this host
		}
		moved = !in.SameASF && (t.Host != old.Host || t.Port != old.Port || t.Path != old.Path)
	}
	if in.ClearPassword {
		sets, args = append(sets, "password_enc = ?"), append(args, nil)
		changedTarget = true
	} else if password != nil && *password != "" {
		validateIPCPassword(*password)
		sets, args = append(sets, "password_enc = ?"), append(args, box.Encrypt(*password, aad(u.ID, "password")))
		changedTarget = true
	}
	if len(sets) == 0 {
		return connectionDTO(row), nil
	}
	retest := changedTarget && row.Bool("enabled")
	if retest {
		hitTestLimit(u)
	}
	sets, args = append(sets, "updated_at = ?"), append(args, now())
	if changedTarget {
		sets = append(sets, "status = 'untested'", "status_message = NULL")
		fields = append(fields, "credentials")
	}
	save := func(tx Q) {
		exec(tx, "UPDATE asf_connections SET "+strings.Join(sets, ", ")+" WHERE id = ? AND user_id = ?", append(args, cid, u.ID)...)
	}
	var warnings []string
	if moved {
		// Last chance to reach the old ASF, take our games out of it first.
		if failed := releaseConnection(cid, "connection_moved"); len(failed) > 0 {
			warnings = append(warnings, fmt.Sprintf("未能从旧 ASF 的这些 Bot 里删掉面板加的游戏：%s。请在旧 ASF 中自行删除。", strings.Join(failed, ", ")))
		}
		func() {
			defer lockConnectionBots(cid)()
			db.tx(func(tx Q) {
				save(tx)
				// Whatever we know belongs to the old ASF, a same-named bot on the new one is someone else's.
				exec(tx, "DELETE FROM bot_creations WHERE connection_id = ?", cid)
				for _, b := range all(tx, "SELECT id FROM bots WHERE connection_id = ?", cid) {
					forgetBotTx(tx, b.Int("id"), "connection_moved")
				}
			})
		}()
		invalidateFarming(cid)
	} else {
		db.tx(save)
	}
	record(db, "connection_update", "connection", auditOpt{UserID: u.ID, IP: u.IP, Target: fmt.Sprintf("connection:%d", cid),
		Detail: M{"fields": fields}})
	row = getOwnedConnection(u.ID, cid)
	if retest {
		return probeConnection(u, row), warnings
	}
	return connectionDTO(row), warnings
}

// Checked before anything is saved: a refused test must not leave a half-done change behind.
func hitTestLimit(u *CurrentUser) {
	if !rateHit(db, "conn_test", strconv.FormatInt(u.ID, 10), testLimit[0], testLimit[1]) {
		fail(429, "rate_limited", "测试过于频繁，请几分钟后再试。")
	}
}

func testConnection(u *CurrentUser, row Row) M {
	hitTestLimit(u)
	return probeConnection(u, row)
}

func probeConnection(u *CurrentUser, row Row) M {
	if !row.Bool("enabled") {
		fail(409, "connection_disabled", "这个连接已断开，请先重新启用。")
	}
	cid := row.Int("id")
	t := now()
	var version string
	var bots map[string]map[string]any
	var client *AsfClient
	if e := try(func() {
		client = clientFor(row)
		version = client.Version()
		bots = client.ListBots()
	}); e != nil {
		status := e.Code
		if _, ok := statusText[status]; !ok {
			status = "asf_error"
		}
		exec(db, "UPDATE asf_connections SET status = ?, status_message = ?, last_tested_at = ? WHERE id = ?",
			status, truncate(errHint(e), 300), t, cid)
		record(db, "connection_test", "connection", auditOpt{UserID: u.ID, IP: u.IP, Target: fmt.Sprintf("connection:%d", cid), Outcome: status})
		return connectionDTO(getOwnedConnection(u.ID, cid))
	}

	var ids []int64
	locked := map[int64]bool{}
	for _, r := range all(db, "SELECT id FROM bots WHERE connection_id = ? AND present = 1", cid) {
		ids = append(ids, r.Int("id"))
		locked[r.Int("id")] = true
	}
	ctx, cancel := adminLockCtx()
	defer cancel()
	unlock := lockBots(ctx, ids)
	defer unlock()
	// a rename may have finished while we waited for the locks
	if e := try(func() { bots = client.ListBots() }); e != nil {
		panic(e)
	}

	var safe []string
	for n := range bots {
		if isSafeBotName(n) {
			safe = append(safe, n)
		}
	}
	waiting := 0
	var note any
	if len(bots) == 0 {
		note = "连接成功，但 ASF 中还没有 Bot。"
	} else if skipped := len(bots) - len(safe); skipped > 0 {
		note = fmt.Sprintf("有 %d 个 Bot 的名称包含空格、逗号等字符，本网站无法安全地操作它们，已忽略。", skipped)
	}
	if len(safe) > 200 {
		sort.Strings(safe)
		safe = safe[:200]
	}
	var ver any
	if version != "" {
		ver = version
	}
	db.tx(func(tx Q) {
		// Check only the bots covered by our locks against the full snapshot.
		// A new creation may have committed while ListBots was in flight.
		for _, r := range all(tx, "SELECT id, name FROM bots WHERE connection_id = ? AND present = 1", cid) {
			if locked[r.Int("id")] && bots[r.Str("name")] == nil {
				if !botMissingTx(tx, r.Int("id"), len(bots) == 0) {
					waiting++
				}
			}
		}
		for _, n := range safe {
			exec(tx, `INSERT INTO bots (connection_id, name, present, last_seen_at)
				SELECT ?, ?, 1, ? WHERE NOT EXISTS (SELECT 1 FROM bot_creations WHERE connection_id = ? AND name = ?)
				ON CONFLICT(connection_id, name) DO UPDATE SET present = 1, last_seen_at = excluded.last_seen_at,
					missing_since = NULL, missing_checked_at = NULL`, cid, n, t, cid, n)
		}
		if waiting > 0 && note == nil {
			note = fmt.Sprintf("有 %d 个 Bot 暂时找不到。如果几分钟后还没出现，面板会收回它们的分配并停止任务。", waiting)
		} else if waiting > 0 && len(bots) == 0 {
			note = "ASF 现在没有返回任何 Bot，可能刚启动。原有的分配和任务会先保留。"
		}
		exec(tx, `UPDATE asf_connections SET status = 'ok', status_message = ?, asf_version = ?, last_tested_at = ?,
			last_ok_at = ? WHERE id = ?`, note, ver, t, t, cid)
		record(tx, "connection_test", "connection", auditOpt{UserID: u.ID, IP: u.IP, Target: fmt.Sprintf("connection:%d", cid),
			Detail: M{"bots": len(safe), "version": version}})
	})
	invalidateFarming(cid)
	return connectionDTO(getOwnedConnection(u.ID, cid))
}

func setAllowUserBots(u *CurrentUser, cid int64, allow bool) M {
	if !u.IsAdmin {
		fail(403, "forbidden", "只有管理员可以修改这个设置。")
	}
	getOwnedConnection(u.ID, cid)
	exec(db, "UPDATE asf_connections SET allow_user_bots = ? WHERE id = ? AND user_id = ?", b2i(allow), cid, u.ID)
	record(db, "connection_user_bots", "admin", auditOpt{UserID: u.ID, IP: u.IP, Target: fmt.Sprintf("connection:%d", cid), Detail: M{"allow": allow}})
	return connectionDTO(getOwnedConnection(u.ID, cid))
}

func lockConnectionBots(cid int64) func() {
	var ids []int64
	for _, r := range all(db, "SELECT id FROM bots WHERE connection_id = ?", cid) {
		ids = append(ids, r.Int("id"))
	}
	ctx, cancel := adminLockCtx()
	defer cancel()
	return lockBots(ctx, ids)
}

func disableUnderLocks(cid int64) {
	defer lockConnectionBots(cid)()
	exec(db, "UPDATE asf_connections SET enabled = 0, status = 'disabled', updated_at = ? WHERE id = ?", now(), cid)
}

func releaseConnection(cid int64, reason string) []string {
	stopTasksWhere("connection_id = ?", []any{cid}, reason)
	return sched.releaseConnection(cid)
}

func setConnectionEnabled(u *CurrentUser, cid int64, enabled bool) M {
	row := getOwnedConnection(u.ID, cid)
	warnings := []string{}
	if enabled && !row.Bool("enabled") {
		hitTestLimit(u)
		exec(db, "UPDATE asf_connections SET enabled = 1, status = 'untested', updated_at = ? WHERE id = ?", now(), cid)
		record(db, "connection_enable", "connection", auditOpt{UserID: u.ID, IP: u.IP, Target: fmt.Sprintf("connection:%d", cid)})
		return M{"connection": probeConnection(u, getOwnedConnection(u.ID, cid)), "warnings": warnings}
	}
	if !enabled && row.Bool("enabled") {
		disableUnderLocks(cid)
		if failed := releaseConnection(cid, "connection_disabled"); len(failed) > 0 {
			warnings = append(warnings, fmt.Sprintf("未能从这些 Bot 的 ASF 配置中删掉面板加的游戏：%s。可以稍后重新启用连接，或在 ASF 中自行删除。", strings.Join(failed, ", ")))
		}
		record(db, "connection_disable", "connection", auditOpt{UserID: u.ID, IP: u.IP, Target: fmt.Sprintf("connection:%d", cid)})
	}
	return M{"connection": connectionDTO(getOwnedConnection(u.ID, cid)), "warnings": warnings}
}

func deleteConnection(u *CurrentUser, cid int64) []string {
	row := getOwnedConnection(u.ID, cid)
	warnings := []string{}
	if row.Bool("enabled") {
		disableUnderLocks(cid)
	}
	// also when it was disabled before: an earlier cleanup may have failed
	if failed := releaseConnection(cid, "connection_deleted"); len(failed) > 0 {
		warnings = append(warnings, fmt.Sprintf("连接已删除，但未能从这些 Bot 的 ASF 配置中删掉面板加的游戏：%s。请在 ASF 中自行删除。", strings.Join(failed, ", ")))
	}
	exec(db, "DELETE FROM asf_connections WHERE id = ? AND user_id = ?", cid, u.ID)
	record(db, "connection_delete", "connection", auditOpt{UserID: u.ID, IP: u.IP, Target: fmt.Sprintf("connection:%d", cid),
		Detail: M{"name": row.Str("name")}})
	invalidateFarming(cid)
	return warnings
}

// Fingerprints depend on the primary key, bring stored ones in line with it.
func refreshFingerprints() {
	for _, r := range all(db, "SELECT id, user_id, url_enc, url_fingerprint FROM asf_connections") {
		if e := try(func() {
			fp := fingerprint(parseTarget(box.Decrypt(r.Str("url_enc"), aad(r.Int("user_id"), "url")), true))
			if fp != r.Str("url_fingerprint") {
				exec(db, "UPDATE asf_connections SET url_fingerprint = ? WHERE id = ?", fp, r.Int("id"))
			}
		}); e != nil {
			slog.Warn("connection address unreadable", "connection_id", r.Int("id"), "code", e.Code)
		}
	}
}

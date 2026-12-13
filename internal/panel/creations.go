package panel

import (
	"context"
	"fmt"
)

func creationSlotsUsed(q Q, uid int64) int64 {
	return scalar(q, `SELECT (SELECT COUNT(*) FROM bots WHERE created_by = ? AND present = 1)
		+ (SELECT COUNT(*) FROM bot_creations o JOIN asf_connections c ON c.id = o.connection_id
			WHERE o.creator_id = ? AND c.enabled = 1)`, uid, uid)
}

func pendingCreations(q Q, uid int64) []string {
	names := []string{}
	for _, r := range all(q, `SELECT o.name FROM bot_creations o JOIN asf_connections c ON c.id = o.connection_id
		WHERE o.creator_id = ? AND c.enabled = 1 ORDER BY o.id`, uid) {
		names = append(names, r.Str("name"))
	}
	return names
}

func checkCreationQuota(q Q, uid int64) {
	quota := scalar(q, "SELECT bot_quota FROM users WHERE id = ? AND is_active = 1", uid)
	if creationSlotsUsed(q, uid) >= quota {
		if len(pendingCreations(q, uid)) > 0 {
			fail(409, "pending", "上一个 Bot 还在确认是否创建成功，请过一两分钟再试。")
		}
		fail(403, "quota_exceeded", fmt.Sprintf("你最多可以新建 %d 个 Bot，已经用完。", quota), "可以先删除不用的 Bot，或请管理员提高额度。")
	}
}

// SQLite's immediate transaction serializes reservations across connections
// and panel instances. No Steam login information is stored here.
func reserveCreation(u *CurrentUser, host Row, name, method string, assignTo *int64) int64 {
	var id int64
	cid := host.Int("id")
	db.tx(func(tx Q) {
		current := one(tx, "SELECT * FROM asf_connections WHERE id = ? AND enabled = 1", cid)
		if current == nil || current.Str("url_enc") != host.Str("url_enc") || (!u.IsAdmin && !current.Bool("allow_user_bots")) {
			panic(notFound("ASF 连接"))
		}
		if !u.IsAdmin {
			checkCreationQuota(tx, u.ID)
		}
		if one(tx, "SELECT 1 FROM bots WHERE connection_id = ? AND name = ? COLLATE NOCASE AND present = 1", cid, name) != nil {
			fail(409, "bot_exists", "ASF 中已经有同名的 Bot，请换一个名称。")
		}
		// Allow both the POST and an immediate read-back to finish before recovery.
		checkAfter := now() + int64(4*cfg.TimeoutSeconds+30)
		res := exec(tx, `INSERT INTO bot_creations (connection_id, name, creator_id, assign_to, method, check_after)
			VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(connection_id, name) DO NOTHING`, cid, name, u.ID, assignTo, method, checkAfter)
		if affected(res) == 0 {
			fail(409, "pending", "正在确认这个 Bot 是否已创建，请稍后刷新。")
		}
		id = lastID(res)
	})
	return id
}

// Exchange the reservation for a bot and its assignment in a single commit.
func finishCreation(id int64, ip string) int64 {
	var botID int64
	db.tx(func(tx Q) {
		op := one(tx, "SELECT * FROM bot_creations WHERE id = ?", id)
		if op == nil {
			return
		}
		cid, name, uid := op.Int("connection_id"), op.Str("name"), op.Int("creator_id")
		t := now()
		// Never transfer an existing bot's ownership on a late response.
		res := exec(tx, `INSERT INTO bots (connection_id, name, present, last_seen_at, created_by) VALUES (?, ?, 1, ?, ?)
			ON CONFLICT(connection_id, name) DO UPDATE SET present = 1, last_seen_at = excluded.last_seen_at, created_by = excluded.created_by
			WHERE bots.present = 0`,
			cid, name, t, uid)
		exec(tx, "DELETE FROM bot_creations WHERE id = ?", id)
		if affected(res) == 0 {
			record(tx, "bot_create", "farming", auditOpt{UserID: uid, IP: ip, Target: fmt.Sprintf("connection:%d/%s", cid, name), Outcome: "bot_exists"})
			return
		}
		botID = scalar(tx, "SELECT id FROM bots WHERE connection_id = ? AND name = ?", cid, name)
		if !op.Null("assign_to") {
			exec(tx, "INSERT OR REPLACE INTO bot_assignments (bot_id, user_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?)", botID, op.Int("assign_to"), uid, t)
			record(tx, "bot_assign", "admin", auditOpt{UserID: uid, IP: ip, Target: fmt.Sprintf("bot:%d", botID),
				Detail: M{"bot": name, "to_user": op.Int("assign_to")}})
		}
		record(tx, "bot_create", "farming", auditOpt{UserID: uid, IP: ip, Target: fmt.Sprintf("connection:%d/%s", cid, name),
			Detail: M{"bot": name, "method": op.Str("method")}})
	})
	return botID
}

// On a lost reply or restart only read ASF. Replaying the POST could overwrite a bot.
func reconcileCreations(ctx context.Context, host Row) {
	ops := all(db, "SELECT id, name, creator_id FROM bot_creations WHERE connection_id = ? AND check_after <= ?", host.Int("id"), now())
	if len(ops) == 0 {
		return
	}
	client := clientFor(host)
	client.Ctx = ctx
	bots := client.ListBots()
	for _, op := range ops {
		if ctx.Err() != nil {
			return
		}
		if bots[op.Str("name")] != nil {
			finishCreation(op.Int("id"), "")
			invalidateFarming(host.Int("id"))
		} else {
			exec(db, "DELETE FROM bot_creations WHERE id = ?", op.Int("id"))
			record(db, "bot_create", "farming", auditOpt{UserID: op.Int("creator_id"),
				Target: fmt.Sprintf("connection:%d/%s", host.Int("id"), op.Str("name")), Outcome: "not_created"})
		}
	}
}

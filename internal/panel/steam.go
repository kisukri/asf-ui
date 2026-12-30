package panel

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var appLinkRes = []*regexp.Regexp{
	regexp.MustCompile(`(?i)store\.steampowered\.com/(?:agecheck/)?app/(\d+)`),
	regexp.MustCompile(`(?i)steamcommunity\.com/app/(\d+)`),
	regexp.MustCompile(`(?i)steamdb\.info/app/(\d+)`),
	regexp.MustCompile(`(?i)s\.team/a/(\d+)`),
	regexp.MustCompile(`(?i)steam://(?:run|rungameid|store)/(\d+)`),
}

var digitsOnlyRe = regexp.MustCompile(`^\d{1,10}$`)

const (
	namePositiveTTL = 30 * 86400
	nameNegativeTTL = 86400
	nameRetryTTL    = 300 // steam didn't answer, that says nothing about the game
	maxNameFetches  = 128
)

// how long a request waits for names it doesn't have yet, the rest shows up on the next refresh
var nameWait = 2 * time.Second

func parseAppID(text string) int64 {
	text = strings.TrimSpace(text)
	var s string
	if digitsOnlyRe.MatchString(text) {
		s = text
	} else {
		for _, re := range appLinkRes {
			if m := re.FindStringSubmatch(text); m != nil {
				s = m[1]
				break
			}
		}
	}
	if s == "" {
		fail(400, "invalid_app_id", "无法识别 App ID。请输入数字 App ID，或粘贴 Steam 商店链接。")
	}
	v, err := strconv.ParseInt(s, 10, 64)
	if err != nil || v <= 0 || v > maxAppID {
		fail(400, "invalid_app_id", "App ID 超出有效范围。")
	}
	return v
}

func nameFresh(r Row) bool {
	ttl := int64(nameNegativeTTL)
	if !r.Null("name") {
		ttl = namePositiveTTL
	}
	return now()-r.Int("fetched_at") < ttl
}

func nameRows(ids []int64, lang string) map[int64]Row {
	out := map[int64]Row{}
	for len(ids) > 0 {
		part := ids[:min(len(ids), 500)]
		ids = ids[len(part):]
		args := make([]any, 0, len(part)+1)
		q := "SELECT app_id, name, fetched_at FROM app_names WHERE "
		if lang != "zh" {
			q = "SELECT app_id, name, fetched_at FROM app_names_i18n WHERE lang = ? AND "
			args = append(args, lang)
		}
		for _, id := range part {
			args = append(args, id)
		}
		for _, r := range all(db, q+"app_id IN ("+placeholders(len(part))+")", args...) {
			out[r.Int("app_id")] = r
		}
	}
	return out
}

// gameNamesOpt looks up at most budget unknown names, all at once, and doesn't wait long for them.
func gameNamesOpt(ids []int64, budget int) map[int64]any {
	return namesIn(ids, "zh", budget, nameWait)
}

func namesIn(ids []int64, lang string, budget int, wait time.Duration) map[int64]any {
	rows := nameRows(ids, lang)
	var pending []<-chan struct{}
	for _, id := range ids {
		if budget <= 0 || !cfg.SteamNameLookup {
			break
		}
		if r := rows[id]; r != nil && nameFresh(r) {
			continue
		}
		budget--
		if done := startNameFetch(id, lang); done != nil {
			pending = append(pending, done)
		}
	}
	if len(pending) > 0 && wait > 0 {
		ctx, cancel := context.WithTimeout(context.Background(), wait)
		defer cancel()
		for _, done := range pending {
			select {
			case <-done:
			case <-ctx.Done():
			}
		}
		rows = nameRows(ids, lang)
	}
	out := map[int64]any{}
	for _, id := range ids {
		out[id] = nil
		if r := rows[id]; r != nil {
			out[id] = r["name"]
		}
	}
	return out
}

var (
	nameSlots    = make(chan struct{}, 4)
	nameMu       sync.Mutex
	nameInFlight = map[string]chan struct{}{}
)

// startNameFetch returns nil when too many lookups are already waiting
func startNameFetch(appID int64, lang string) <-chan struct{} {
	key := fmt.Sprintf("%d/%s", appID, lang)
	nameMu.Lock()
	defer nameMu.Unlock()
	if done, ok := nameInFlight[key]; ok {
		return done
	}
	if len(nameInFlight) >= maxNameFetches {
		return nil
	}
	done := make(chan struct{})
	nameInFlight[key] = done
	go func() {
		defer func() {
			nameMu.Lock()
			delete(nameInFlight, key)
			nameMu.Unlock()
			close(done)
		}()
		nameSlots <- struct{}{}
		defer func() { <-nameSlots }()
		if err := safely(func() { fetchAndStoreName(appID, lang) }); err != nil {
			slog.Error("storing an app name failed", "app_id", appID, "error", err)
		}
	}()
	return done
}

func fetchAndStoreName(appID int64, lang string) {
	name, err := fetchNameFn(appID, lang)
	t := now()
	var stored any
	if name != "" {
		stored = name
	}
	if err != nil {
		slog.Info("app name lookup failed", "app_id", appID)
		// keep whatever we have and look again soon
		ttl := int64(nameNegativeTTL)
		if r := nameRows([]int64{appID}, lang)[appID]; r != nil && !r.Null("name") {
			ttl = namePositiveTTL
		}
		stored, t = nil, t-ttl+nameRetryTTL
	}
	if lang == "zh" {
		exec(db, `INSERT INTO app_names (app_id, name, fetched_at) VALUES (?, ?, ?)
			ON CONFLICT(app_id) DO UPDATE SET name = COALESCE(excluded.name, app_names.name), fetched_at = excluded.fetched_at`,
			appID, stored, t)
		return
	}
	exec(db, `INSERT INTO app_names_i18n (app_id, lang, name, fetched_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(app_id, lang) DO UPDATE SET name = COALESCE(excluded.name, app_names_i18n.name), fetched_at = excluded.fetched_at`,
		appID, lang, stored, t)
}

func cachedNames(q Q, ids []int64) map[int64]string {
	out := map[int64]string{}
	if len(ids) == 0 {
		return out
	}
	args := make([]any, len(ids))
	for i, v := range ids {
		args[i] = v
	}
	for _, r := range all(q, "SELECT app_id, name FROM app_names WHERE app_id IN ("+placeholders(len(ids))+") AND name IS NOT NULL", args...) {
		out[r.Int("app_id")] = r.Str("name")
	}
	return out
}

// localizeGameNames swaps the stored chinese names for the reader's language. Names we don't have yet
// are fetched in the background and are there on the next refresh.
func localizeGameNames(lang string, v any) {
	if lang != "ja" && lang != "en" {
		return
	}
	nodes := map[int64][]M{}
	var walk func(any)
	walk = func(v any) {
		switch x := v.(type) {
		case M:
			if id, ok := x["app_id"].(int64); ok {
				nodes[id] = append(nodes[id], x)
			}
			for _, e := range x {
				walk(e)
			}
		case []M:
			for _, e := range x {
				walk(e)
			}
		case []any:
			for _, e := range x {
				walk(e)
			}
		}
	}
	walk(v)
	if len(nodes) == 0 {
		return
	}
	ids := make([]int64, 0, len(nodes))
	for id := range nodes {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	for id, name := range namesIn(ids, lang, maxNameFetches, 0) {
		if name == nil {
			continue
		}
		for _, m := range nodes[id] {
			for _, field := range []string{"name", "app_name"} {
				if _, ok := m[field]; ok {
					m[field] = name
				}
			}
		}
	}
}

var steamHTTP = &http.Client{Timeout: 4 * time.Second}

var fetchNameFn = fetchName

var steamLang = map[string]string{"zh": "schinese", "ja": "japanese", "en": "english"}

// fetchName returns "" without an error when steam doesn't know the game
func fetchName(appID int64, lang string) (string, error) {
	u := fmt.Sprintf("https://store.steampowered.com/api/appdetails?appids=%d&filters=basic&l=%s", appID, steamLang[lang])
	req, _ := http.NewRequest("GET", u, nil)
	req.Header.Set("User-Agent", "asf-panel/2.0")
	resp, err := steamHTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("status %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return "", err
	}
	return parseAppName(raw, appID)
}

func parseAppName(raw []byte, appID int64) (string, error) {
	var data map[string]struct {
		Success bool            `json:"success"`
		Data    json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		return "", err
	}
	e, ok := data[strconv.FormatInt(appID, 10)]
	if !ok {
		return "", errors.New("no answer for this app") // a bare null when steam throttles us
	}
	var app struct {
		Name string `json:"name"`
	}
	if !e.Success || json.Unmarshal(e.Data, &app) != nil {
		return "", nil
	}
	return truncate(strings.TrimSpace(stripCtrl(app.Name, "")), 120), nil
}

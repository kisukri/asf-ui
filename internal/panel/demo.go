package panel

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// a public steam profile shown on the login page; data comes from steam's public profile xml, not from asf

var steamID64Re = regexp.MustCompile(`^7656119\d{10}$`)

const demoInterval = 2 * time.Minute

type demoGame struct {
	Name       string  `json:"name"`
	Link       string  `json:"link,omitempty"`
	Hours2Wk   float64 `json:"hours_2wk"`
	HoursTotal float64 `json:"hours_total"`
}

type demoProfile struct {
	Name    string     `json:"name"`
	State   string     `json:"state"`
	Game    string     `json:"game,omitempty"`
	Public  bool       `json:"public"`
	Avatar  string     `json:"avatar,omitempty"`
	Games   []demoGame `json:"games"`
	avatarU string
}

type steamProfileXML struct {
	Name         string `xml:"steamID"`
	OnlineState  string `xml:"onlineState"`
	StateMessage string `xml:"stateMessage"`
	PrivacyState string `xml:"privacyState"`
	AvatarMedium string `xml:"avatarMedium"`
	AvatarFull   string `xml:"avatarFull"`
	InGame       struct {
		GameName string `xml:"gameName"`
	} `xml:"inGameInfo"`
	Games []struct {
		Name          string `xml:"gameName"`
		Link          string `xml:"gameLink"`
		HoursPlayed   string `xml:"hoursPlayed"`
		HoursOnRecord string `xml:"hoursOnRecord"`
	} `xml:"mostPlayedGames>mostPlayedGame"`
}

var tagRe = regexp.MustCompile(`<[^>]*>`)

func cleanText(s string, n int) string {
	return truncate(strings.TrimSpace(stripCtrl(tagRe.ReplaceAllString(s, " "), " ")), n)
}

func hours(s string) float64 {
	v, _ := strconv.ParseFloat(strings.ReplaceAll(strings.TrimSpace(s), ",", ""), 64)
	return v
}

func parseSteamProfile(raw []byte) (*demoProfile, error) {
	var x steamProfileXML
	if err := xml.Unmarshal(raw, &x); err != nil {
		return nil, err
	}
	if strings.TrimSpace(x.OnlineState) == "" && strings.TrimSpace(x.Name) == "" {
		return nil, errors.New("not a profile")
	}
	p := &demoProfile{Name: cleanText(x.Name, 64), Public: x.PrivacyState == "public", Games: []demoGame{}, avatarU: strings.TrimSpace(x.AvatarMedium)}
	if u := strings.TrimSpace(x.AvatarFull); avatarAllowed(u) {
		p.avatarU = u
	}
	switch strings.TrimSpace(x.OnlineState) {
	case "in-game":
		p.State = "in_game"
	case "online":
		p.State = "online"
	default:
		p.State = "offline"
	}
	if p.State == "in_game" {
		if g := cleanText(x.InGame.GameName, 120); g != "" {
			p.Game = g
		} else if strings.Contains(strings.ToLower(x.StateMessage), "non-steam") {
			p.Game = "非 Steam 游戏"
		}
	}
	for _, g := range x.Games {
		if len(p.Games) >= 5 {
			break
		}
		dg := demoGame{Name: cleanText(g.Name, 120), Hours2Wk: hours(g.HoursPlayed), HoursTotal: hours(g.HoursOnRecord)}
		if u, err := url.Parse(strings.TrimSpace(g.Link)); err == nil && u.Scheme == "https" && u.Host == "steamcommunity.com" {
			dg.Link = u.String()
		}
		if dg.Name != "" {
			p.Games = append(p.Games, dg)
		}
	}
	return p, nil
}

var demoHTTP = &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func steamGet(u string, limit int64) ([]byte, string, error) {
	req, _ := http.NewRequest("GET", u, nil)
	req.Header.Set("User-Agent", "asf-panel/2.0")
	resp, err := demoHTTP.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, "", fmt.Errorf("status %d", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit))
	return b, resp.Header.Get("Content-Type"), err
}

func avatarAllowed(u string) bool {
	p, err := url.Parse(u)
	return err == nil && p.Scheme == "https" && (strings.HasSuffix(p.Host, ".steamstatic.com") || p.Host == "steamcdn-a.akamaihd.net")
}

var fetchDemoFn = fetchDemo

func fetchDemo(steamID string) (*demoProfile, error) {
	raw, _, err := steamGet("https://steamcommunity.com/profiles/"+steamID+"/?xml=1", 256*1024)
	if err != nil {
		return nil, err
	}
	p, err := parseSteamProfile(raw)
	if err != nil {
		return nil, err
	}
	if avatarAllowed(p.avatarU) {
		if img, ct, err := steamGet(p.avatarU, 200*1024); err == nil && (strings.HasPrefix(ct, "image/jpeg") || strings.HasPrefix(ct, "image/png")) {
			p.Avatar = "data:" + strings.Split(ct, ";")[0] + ";base64," + base64.StdEncoding.EncodeToString(img)
		}
	}
	return p, nil
}

func pollDemo(steamID string) {
	t := now()
	prev := one(db, "SELECT data, last_state, in_game_since, since_exact, checked_at FROM demo_state WHERE steam_id = ?", steamID)
	p, err := fetchDemoFn(steamID)
	if err != nil {
		slog.Info("demo profile fetch failed", "error", err.Error())
		if prev != nil {
			exec(db, "UPDATE demo_state SET last_error = ?, checked_at = ? WHERE steam_id = ?", truncate(err.Error(), 200), t, steamID)
		} else {
			exec(db, "INSERT INTO demo_state (steam_id, data, last_error, checked_at) VALUES (?, '{}', ?, ?)", steamID, truncate(err.Error(), 200), t)
		}
		return
	}
	if p.Avatar == "" && prev != nil {
		var old demoProfile
		if json.Unmarshal([]byte(prev.Str("data")), &old) == nil {
			p.Avatar = old.Avatar
		}
	}
	var since any
	exact := 0
	// after a long gap (panel was down) we can't tell whether it stopped in between
	watched := prev != nil && t-prev.Int("checked_at") <= int64(3*demoInterval/time.Second)
	if p.State == "in_game" {
		switch {
		case !watched:
			since = t
		case prev.Str("last_state") == "in_game" && !prev.Null("in_game_since"):
			since, exact = prev.Int("in_game_since"), int(prev.Int("since_exact"))
		case !prev.Null("last_state"):
			since, exact = t, 1 // we saw it start
		default:
			since = t
		}
	}
	data, _ := json.Marshal(p)
	exec(db, `INSERT INTO demo_state (steam_id, data, last_state, in_game_since, since_exact, last_error, checked_at) VALUES (?, ?, ?, ?, ?, NULL, ?)
		ON CONFLICT(steam_id) DO UPDATE SET data = excluded.data, last_state = excluded.last_state, in_game_since = excluded.in_game_since,
		since_exact = excluded.since_exact, last_error = NULL, checked_at = excluded.checked_at`, steamID, string(data), p.State, since, exact, t)
}

// runDemo polls until ctx ends, then closes the returned channel.
func runDemo(ctx context.Context) <-chan struct{} {
	done := make(chan struct{})
	if cfg.DemoSteamID == "" {
		close(done)
		return done
	}
	go func() {
		defer close(done)
		for {
			if err := safely(func() { pollDemo(cfg.DemoSteamID) }); err != nil {
				slog.Error("demo poll failed", "error", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(demoInterval):
			}
		}
	}()
	return done
}

func demoView() M {
	if cfg.DemoSteamID == "" {
		return M{"enabled": false}
	}
	out := M{"enabled": true, "profile_url": "https://steamcommunity.com/profiles/" + cfg.DemoSteamID}
	r := one(db, "SELECT * FROM demo_state WHERE steam_id = ?", cfg.DemoSteamID)
	if r == nil {
		out["loading"] = true
		return out
	}
	var p demoProfile
	if json.Unmarshal([]byte(r.Str("data")), &p) != nil || p.State == "" {
		out["loading"] = r.Null("last_error")
		out["error"] = !r.Null("last_error")
		return out
	}
	if p.Avatar != "" {
		p.Avatar = "/api/demo/avatar?v=" + sha256Hex(p.Avatar)[:12]
	}
	out["profile"] = p
	out["checked_at"] = r.Int("checked_at")
	out["stale"] = !r.Null("last_error")
	if p.State == "in_game" && !r.Null("in_game_since") {
		out["since"] = r.Int("in_game_since")
		out["since_exact"] = r.Bool("since_exact")
	}
	return out
}

// Served on its own so the browser can keep it, the profile is polled every minute.
func demoAvatar() *blob {
	r := one(db, "SELECT data FROM demo_state WHERE steam_id = ?", cfg.DemoSteamID)
	var p demoProfile
	if r != nil && json.Unmarshal([]byte(r.Str("data")), &p) == nil {
		ct, b64, _ := strings.Cut(strings.TrimPrefix(p.Avatar, "data:"), ";base64,")
		if data, err := base64.StdEncoding.DecodeString(b64); err == nil && len(data) > 0 {
			return &blob{Type: ct, Data: data}
		}
	}
	panic(notFound("头像"))
}

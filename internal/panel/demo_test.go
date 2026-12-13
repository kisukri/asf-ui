package panel

import (
	"errors"
	"strings"
	"testing"
)

const sampleProfile = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<profile>
	<steamID64>76561198828346029</steamID64>
	<steamID><![CDATA[human]]></steamID>
	<onlineState>in-game</onlineState>
	<stateMessage><![CDATA[In non-Steam game<br/>]]></stateMessage>
	<privacyState>public</privacyState>
	<avatarMedium><![CDATA[https://avatars.fastly.steamstatic.com/x_medium.jpg]]></avatarMedium>
	<avatarFull><![CDATA[https://avatars.fastly.steamstatic.com/x_full.jpg]]></avatarFull>
	<mostPlayedGames>
		<mostPlayedGame>
			<gameName><![CDATA[OBS Studio]]></gameName>
			<gameLink><![CDATA[https://steamcommunity.com/app/1905180]]></gameLink>
			<hoursPlayed>335.4</hoursPlayed>
			<hoursOnRecord>1,581</hoursOnRecord>
		</mostPlayedGame>
		<mostPlayedGame>
			<gameName><![CDATA[<b>Evil</b>]]></gameName>
			<gameLink><![CDATA[javascript:alert(1)]]></gameLink>
			<hoursPlayed>1</hoursPlayed>
			<hoursOnRecord>2</hoursOnRecord>
		</mostPlayedGame>
	</mostPlayedGames>
</profile>`

func TestParseSteamProfile(t *testing.T) {
	p, err := parseSteamProfile([]byte(sampleProfile))
	if err != nil {
		t.Fatal(err)
	}
	if p.Name != "human" || p.State != "in_game" || p.Game != "非 Steam 游戏" || !p.Public {
		t.Fatalf("profile: %+v", p)
	}
	if p.avatarU != "https://avatars.fastly.steamstatic.com/x_full.jpg" {
		t.Fatalf("large avatar: %q", p.avatarU)
	}
	other, err := parseSteamProfile([]byte(strings.Replace(sampleProfile, "https://avatars.fastly.steamstatic.com/x_full.jpg", "https://evil.example/x.jpg", 1)))
	if err != nil || other.avatarU != "https://avatars.fastly.steamstatic.com/x_medium.jpg" {
		t.Fatalf("fall back to the medium avatar: %+v %v", other, err)
	}
	if len(p.Games) != 2 || p.Games[0].Hours2Wk != 335.4 || p.Games[0].HoursTotal != 1581 || p.Games[0].Link == "" {
		t.Fatalf("games: %+v", p.Games)
	}
	if p.Games[1].Name != "Evil" || p.Games[1].Link != "" {
		t.Fatalf("tags stripped and unsafe links dropped: %+v", p.Games[1])
	}
	if _, err := parseSteamProfile([]byte("<html>sign in</html>")); err == nil {
		t.Fatal("non-profile pages must be rejected")
	}
}

func TestDemoTracksIdleStart(t *testing.T) {
	setupEnv(t)
	cfg.DemoSteamID = "76561198828346029"
	state := "online"
	fail := false
	fetchDemoFn = func(string) (*demoProfile, error) {
		if fail {
			return nil, errors.New("down")
		}
		return &demoProfile{Name: "human", State: state, Public: true, Games: []demoGame{}}, nil
	}
	t.Cleanup(func() { fetchDemoFn = fetchDemo; cfg.DemoSteamID = "" })

	if v := demoView(); v["loading"] != true {
		t.Fatalf("nothing fetched yet: %v", v)
	}
	pollDemo(cfg.DemoSteamID)
	if v := demoView(); v["since"] != nil {
		t.Fatalf("online but not idling has no start time: %v", v)
	}
	state = "in_game"
	pollDemo(cfg.DemoSteamID)
	v := demoView()
	if v["since"] == nil || v["since_exact"] != true {
		t.Fatalf("seen to start idling, so the start is exact: %v", v)
	}
	start := v["since"]
	exec(db, "UPDATE demo_state SET in_game_since = in_game_since - 100, checked_at = checked_at - 60")
	pollDemo(cfg.DemoSteamID)
	if v := demoView(); v["since"] == start || v["since_exact"] != true {
		t.Fatalf("keeps the original start while still idling: %v", v)
	}

	fail = true
	pollDemo(cfg.DemoSteamID)
	if v := demoView(); v["profile"] == nil || v["stale"] != true {
		t.Fatalf("keeps last good data when steam is down: %v", v)
	}
	fail = false

	exec(db, "UPDATE demo_state SET checked_at = checked_at - 3600")
	pollDemo(cfg.DemoSteamID)
	if v := demoView(); v["since_exact"] != false {
		t.Fatalf("after a long gap the start is only a lower bound: %v", v)
	}

	state = "offline"
	pollDemo(cfg.DemoSteamID)
	if v := demoView(); v["since"] != nil {
		t.Fatalf("no start time once it stops: %v", v)
	}
}

func TestDemoDisabledByDefault(t *testing.T) {
	setupEnv(t)
	if v := demoView(); v["enabled"] != false {
		t.Fatalf("off unless DEMO_STEAM_ID is set: %v", v)
	}
}

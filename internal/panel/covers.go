package panel

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
)

const (
	coverTTL      = 90 * 86400
	coverMissTTL  = 86400
	coverRetryTTL = 600
	maxCoverBytes = 400 * 1024
	maxCovers     = 3000
)

var errNoCover = errors.New("no cover")

var coverSlots = make(chan struct{}, 4)

var fetchCoverFn = fetchCover

// cover returns nil when the game has none
func cover(c *ctx, appID int64) *blob {
	r := one(db, "SELECT type, image, expires_at FROM app_covers WHERE app_id = ?", appID)
	if r != nil && r.Int("expires_at") > now() || !cfg.SteamNameLookup {
		return coverBlob(r)
	}
	if !rateHit(db, "cover", strconv.FormatInt(c.user.ID, 10), 300, 3600) {
		return coverBlob(r)
	}
	select {
	case coverSlots <- struct{}{}:
		defer func() { <-coverSlots }()
	case <-c.r.Context().Done():
		return nil
	}
	// someone else may have fetched it while we waited
	if again := one(db, "SELECT type, image, expires_at FROM app_covers WHERE app_id = ?", appID); again != nil && again.Int("expires_at") > now() {
		return coverBlob(again)
	}
	// adding many games at once only names the first few
	lookupName(db, appID)
	img, err := fetchCoverFn(appID)
	if err != nil {
		ttl := int64(coverRetryTTL)
		if errors.Is(err, errNoCover) {
			ttl = coverMissTTL
		}
		exec(db, `INSERT INTO app_covers (app_id, expires_at) VALUES (?, ?)
			ON CONFLICT(app_id) DO UPDATE SET expires_at = excluded.expires_at`, appID, now()+ttl)
		return coverBlob(r)
	}
	exec(db, `INSERT INTO app_covers (app_id, type, image, expires_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(app_id) DO UPDATE SET type = excluded.type, image = excluded.image, expires_at = excluded.expires_at`,
		appID, img.Type, img.Data, now()+coverTTL)
	exec(db, "DELETE FROM app_covers WHERE app_id IN (SELECT app_id FROM app_covers ORDER BY expires_at DESC LIMIT -1 OFFSET ?)", maxCovers)
	return img
}

func coverBlob(r Row) *blob {
	if r == nil || r.Null("image") {
		return nil
	}
	return &blob{Type: r.Str("type"), Data: []byte(r.Str("image"))}
}

func fetchCover(appID int64) (*blob, error) {
	img, err := getCover(fmt.Sprintf("https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/%d/header.jpg", appID))
	if err == nil {
		return img, nil
	}
	// newer games keep their images under a hashed path
	raw, _, err := steamGet(fmt.Sprintf("https://store.steampowered.com/api/appdetails?appids=%d&filters=basic", appID), 512*1024)
	if err != nil {
		return nil, err
	}
	u, err := headerImage(raw, appID)
	if err != nil {
		return nil, err
	}
	return getCover(u)
}

func headerImage(raw []byte, appID int64) (string, error) {
	var data map[string]struct {
		Data struct {
			Header string `json:"header_image"`
		} `json:"data"`
	}
	// a missing game comes back with an empty list as data
	_ = json.Unmarshal(raw, &data)
	u := data[strconv.FormatInt(appID, 10)].Data.Header
	if u == "" || !avatarAllowed(u) {
		return "", errNoCover
	}
	return u, nil
}

func getCover(u string) (*blob, error) {
	data, _, err := steamGet(u, maxCoverBytes+1)
	if err != nil {
		return nil, err
	}
	ct := http.DetectContentType(data)
	if len(data) > maxCoverBytes || ct != "image/jpeg" && ct != "image/png" {
		return nil, errNoCover
	}
	return &blob{Type: ct, Data: data}, nil
}

type blob struct {
	Type string
	Data []byte
}

func (b *blob) write(w http.ResponseWriter) {
	w.Header().Set("Content-Type", b.Type)
	w.Header().Set("Cache-Control", "private, max-age=604800")
	_, _ = w.Write(b.Data)
}

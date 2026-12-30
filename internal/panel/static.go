package panel

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strings"
)

type asset struct {
	ctype, etag string
	body, gz    []byte
}

type assetSet struct {
	files   map[string]*asset
	version string
}

var assetTypes = map[string]string{
	".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json",
	".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2",
}

var assetVersionRe = regexp.MustCompile(`^[0-9a-f]{12}$`)

// loadAssets compresses everything once at startup. The version covers all files,
// so modules importing each other by relative path always come from the same build.
func loadAssets(static fs.FS) *assetSet {
	s := &assetSet{files: map[string]*asset{}}
	var names []string
	check(fs.WalkDir(static, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || name == "index.html" {
			return err
		}
		body, err := fs.ReadFile(static, name)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(body)
		a := &asset{ctype: assetTypes[path.Ext(name)], body: body, etag: `W/"` + hex.EncodeToString(sum[:8]) + `"`}
		if a.ctype == "" {
			a.ctype = "application/octet-stream"
		}
		var buf bytes.Buffer
		zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
		_, _ = zw.Write(body)
		check(zw.Close())
		if buf.Len() < len(body)*9/10 {
			a.gz = buf.Bytes()
		}
		s.files[name] = a
		names = append(names, name)
		return nil
	}))
	sort.Strings(names)
	all := sha256.New()
	for _, n := range names {
		fmt.Fprintln(all, n, s.files[n].etag)
	}
	s.version = hex.EncodeToString(all.Sum(nil))[:12]
	return s
}

func (s *assetSet) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("path")
	cache := "no-cache"
	if v, rest, ok := strings.Cut(name, "/"); ok && assetVersionRe.MatchString(v) {
		name = rest
		// a tab left open over an upgrade still asks for the old version
		if v == s.version {
			cache = "public, max-age=31536000, immutable"
		}
	}
	a := s.files[name]
	if a == nil {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	h.Set("Cache-Control", cache)
	h.Set("ETag", a.etag)
	h.Set("Vary", "Accept-Encoding")
	if strings.Contains(r.Header.Get("If-None-Match"), a.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	h.Set("Content-Type", a.ctype)
	body := a.body
	if a.gz != nil && acceptsGzip(r) {
		h.Set("Content-Encoding", "gzip")
		body = a.gz
	}
	h.Set("Content-Length", fmt.Sprint(len(body)))
	_, _ = w.Write(body)
}

func acceptsGzip(r *http.Request) bool {
	for _, part := range strings.Split(r.Header.Get("Accept-Encoding"), ",") {
		enc, q, _ := strings.Cut(strings.ReplaceAll(part, " ", ""), ";")
		if strings.EqualFold(enc, "gzip") {
			return q == "" || strings.Trim(strings.TrimPrefix(q, "q="), "0.") != ""
		}
	}
	return false
}

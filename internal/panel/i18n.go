package panel

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

type msgPattern struct {
	source string
	re     *regexp.Regexp
	tr     [2]string
}

var (
	catalog   = map[string][2]string{}
	patterns  []msgPattern
	verbRe    = regexp.MustCompile(`%[sd]`)
	outVerbRe = regexp.MustCompile(`%(?:\[([1-9])\])?[sd]`)
)

func loadCatalog(assets fs.FS) {
	b, err := fs.ReadFile(assets, "static/i18n.json")
	if err != nil {
		return
	}
	var raw map[string][]string
	if json.Unmarshal(b, &raw) == nil {
		setCatalog(raw)
	}
}

func setCatalog(raw map[string][]string) {
	catalog = map[string][2]string{}
	patterns = nil
	for k, v := range raw {
		if len(v) < 2 {
			continue
		}
		catalog[k] = [2]string{v[0], v[1]}
		verbs := verbRe.FindAllString(k, -1)
		if len(verbs) == 0 {
			continue
		}
		var sb strings.Builder
		sb.WriteString("^")
		for i, part := range verbRe.Split(k, -1) {
			sb.WriteString(regexp.QuoteMeta(part))
			if i < len(verbs) {
				if verbs[i] == "%d" {
					sb.WriteString(`(-?\d+)`)
				} else {
					sb.WriteString(`(.+?)`)
				}
			}
		}
		sb.WriteString("$")
		patterns = append(patterns, msgPattern{k, regexp.MustCompile(sb.String()), catalog[k]})
	}
	sort.Slice(patterns, func(i, j int) bool { return len(patterns[i].re.String()) > len(patterns[j].re.String()) })
}

func requestLang(r *http.Request) string {
	switch l := r.Header.Get("X-Lang"); l {
	case "zh", "ja", "en":
		return l
	}
	for _, part := range strings.Split(r.Header.Get("Accept-Language"), ",") {
		p := strings.ToLower(strings.TrimSpace(part))
		switch {
		case strings.HasPrefix(p, "zh"):
			return "zh"
		case strings.HasPrefix(p, "ja"):
			return "ja"
		case strings.HasPrefix(p, "en"):
			return "en"
		}
	}
	return "zh"
}

func hasHan(s string) bool {
	for _, r := range s {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

func tr(lang, s string) string {
	if lang != "ja" && lang != "en" || !hasHan(s) {
		return s
	}
	if strings.Contains(s, "\n") {
		lines := strings.Split(s, "\n")
		for i := range lines {
			lines[i] = tr(lang, lines[i])
		}
		return strings.Join(lines, "\n")
	}
	idx := 0
	if lang == "en" {
		idx = 1
	}
	if v, ok := catalog[s]; ok && v[idx] != "" {
		return v[idx]
	}
	for _, p := range patterns {
		m := p.re.FindStringSubmatch(s)
		if m == nil || p.tr[idx] == "" {
			continue
		}
		args, i := m[1:], 0
		return outVerbRe.ReplaceAllStringFunc(p.tr[idx], func(v string) string {
			n := i
			if sm := outVerbRe.FindStringSubmatch(v); sm[1] != "" {
				n = int(sm[1][0]-'0') - 1
			} else {
				i++
			}
			if n < 0 || n >= len(args) {
				return ""
			}
			switch p.source {
			case "%s不存在，或你无权访问。", "任务已是“%s”状态", "无法连接 ASF：%s", "写入 ASF 配置失败：%s":
				return tr(lang, args[n])
			case "这些设置刚被别人改过：%s。已为你显示最新内容，请确认后再保存。":
				return trList(lang, args[n])
			}
			return args[n]
		})
	}
	return s
}

func trList(lang, s string) string {
	if v := tr(lang, s); v != s || !strings.Contains(s, "、") {
		return v
	}
	parts := strings.Split(s, "、")
	for i := range parts {
		parts[i] = tr(lang, parts[i])
	}
	if lang == "en" {
		return strings.Join(parts, ", ")
	}
	return strings.Join(parts, "、")
}

// displayText distinguishes generated labels from user data in fields such as "name".
type displayText string

func localize(lang string, v any) any {
	if lang != "ja" && lang != "en" {
		return v
	}
	return localizeField(lang, "", v)
}

func localizeField(lang, field string, v any) any {
	switch x := v.(type) {
	case displayText:
		return tr(lang, string(x))
	case string:
		switch field {
		case "message", "hint", "error", "refresh_error", "last_error", "status_message",
			"status_text", "state_text", "timing_text", "stop_reason_text", "text", "warnings":
			return tr(lang, x)
		}
	case M:
		if x == nil || field == "assigned" {
			return x // assignment keys are arbitrary bot names
		}
		out := make(M, len(x))
		for k, e := range x {
			out[k] = localizeField(lang, k, e)
		}
		return out
	case []M:
		if x == nil {
			return x
		}
		out := make([]M, len(x))
		for i, e := range x {
			out[i] = localizeField(lang, "", e).(M)
		}
		return out
	case []any:
		if x == nil {
			return x
		}
		out := make([]any, len(x))
		for i, e := range x {
			out[i] = localizeField(lang, field, e)
		}
		return out
	case []string:
		if field == "warnings" && x != nil {
			out := make([]string, len(x))
			for i, message := range x {
				out[i] = tr(lang, message)
			}
			return out
		}
	}
	return v
}

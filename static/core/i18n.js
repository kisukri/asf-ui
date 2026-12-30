const LANGS = [['zh', '中文', 'zh-CN'], ['ja', '日本語', 'ja'], ['en', 'English', 'en']];
export let LANG = 'zh';
let DICT = null;

export function t(s, ...a) {
  let out = s;
  if (LANG !== 'zh') {
    const e = DICT?.[s]?.[LANG === 'ja' ? 0 : 1];
    if (e) out = e;
  }
  if (!a.length) return out;
  let i = 0;
  return out.replace(/%(?:\[(\d+)\])?[sd]/g, (_, n) => String((n ? a[n - 1] : a[i++]) ?? ''));
}

export const sep = () => (LANG === 'en' ? ', ' : '、');
export const locale = () => LANGS.find((l) => l[0] === LANG)[2];

// relative to this file, so it comes from the same build
export async function loadDict(l) {
  if (l === 'zh' || DICT) return;
  const r = await fetch(new URL('../i18n.json', import.meta.url), { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`i18n ${r.status}`);
  DICT = await r.json();
}

export function useLang(l) { LANG = l; }

export function pickLang() {
  try { const v = localStorage.getItem('lang'); if (LANGS.some((l) => l[0] === v)) return v; } catch (e) { /* ignore */ }
  for (const l of navigator.languages || [navigator.language || '']) {
    const p = String(l).toLowerCase().slice(0, 2);
    if (p === 'ja' || p === 'zh' || p === 'en') return p;
  }
  return 'en';
}

export function applyLang() {
  document.documentElement.lang = locale();
  document.title = t('ASF 挂机面板');
}

export const langSwitch = () => `<div class="lang" role="group" aria-label="Language">${LANGS.map(([k, n]) =>
  `<button type="button" data-lang="${k}" class="${k === LANG ? 'on' : ''}">${n}</button>`).join('')}</div>`;

import { esc } from './dom.js';
import { t, locale } from './i18n.js';

export function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  if (d) return t('%d 天 %d 小时', d, h);
  if (h && !m) return t('%d 小时', h);
  if (h) return t('%d 小时 %d 分', h, m);
  if (m) return t('%d 分钟', m);
  return sec ? t('不到 1 分钟') : t('%d 分钟', 0);
}

export function fmtTime(ts) {
  if (!ts) return '—';
  const diff = Date.now() / 1000 - ts;
  if (diff < 60) return t('刚刚');
  if (diff < 3600) return t('%d 分钟前', Math.floor(diff / 60));
  if (diff < 86400) return t('%d 小时前', Math.floor(diff / 3600));
  return fmtDate(ts);
}

export function fmtDate(ts) {
  return ts ? new Date(ts * 1000).toLocaleString(locale(), { hour12: false }) : '—';
}

export function gameHtml(appId, name) {
  return name ? `${esc(name)} <span class="muted small">App ${esc(appId)}</span>` : `App ID ${esc(appId)}`;
}

export const gameName = (appId, name) => esc(name || `App ${appId}`);

export function newKey() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

export const fmtHours = (n) => Number(n || 0).toLocaleString(locale(), { maximumFractionDigits: 1 });
export const targetText = (sec) => (sec ? fmtDur(sec) : t('一直挂（手动停止）'));

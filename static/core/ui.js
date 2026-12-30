import { openLists } from './state.js';
import { $, esc } from './dom.js';
import { t, sep } from './i18n.js';
import { gameName } from './format.js';

export const copyright = () => `<div class="copy">© ${new Date().getFullYear()} kisukri</div>`;
export const tickerName = (appId, name) => `<span class="ticker" title="${gameName(appId, name)}"><span>${gameName(appId, name)}</span></span>`;

// long names stay on one line and scroll; timed off the animation clock so a refresh doesn't jump back
function runTickers() {
  const boxes = [...document.querySelectorAll('.ticker')].filter((el) => el.clientWidth);
  const over = boxes.map((el) => Math.ceil(el.firstChild.offsetWidth - el.clientWidth + 10));
  boxes.forEach((el, i) => {
    const on = over[i] > 0;
    const key = on ? String(over[i]) : '';
    if ((el.dataset.over || '') === key) return;
    el.dataset.over = key;
    el.classList.toggle('run', on);
    if (!on) return;
    const shift = over[i] + 24;
    const secs = 3 + shift / 18;
    el.style.setProperty('--shift', `${-shift}px`);
    el.style.setProperty('--secs', `${secs}s`);
    el.style.setProperty('--at', `${-((document.timeline.currentTime / 1000) % (secs * 2))}s`);
  });
}

let tickerFrame = 0;
export const queueTickers = () => { tickerFrame ||= requestAnimationFrame(() => { tickerFrame = 0; runTickers(); }); };
export const noCover = new Set();

export const cover = (appId, name) => `<span class="cover" aria-hidden="true"><b>${esc([...(name || '#')][0])}</b>${noCover.has(String(appId)) ? ''
  : `<img src="/api/apps/${Number(appId)}/cover" data-cover="${Number(appId)}" alt="" loading="lazy">`}</span>`;

// a bot can idle 32 games, so long lists stay folded
export function gameList(games, key, style = 'list') {
  if (games.length <= 3) return games.map((g) => gameName(g.app_id, g.name)).join(sep());
  return `<details class="games" data-key="${esc(key)}" ${openLists.has(key) ? 'open' : ''}><summary>${t('%d 个游戏', games.length)}</summary>
    <div class="tiles ${style}">${games.map((g) => `<div class="game">${cover(g.app_id, g.name)}<div class="game-info"><div class="game-name">${tickerName(g.app_id, g.name)}</div></div></div>`).join('')}</div></details>`;
}

export const TASK_KIND = { running: 'ok', queued: 'info', completed: 'done', stopped: 'muted', failed: 'err' };

export const FARM_KIND = { idling: 'ok', farming: 'ok', stopped: 'muted', idle: 'done', waiting: 'info', offline: 'err',
  needs_input: 'warn', occupied: 'warn', playtime: 'info' };

export const CONN_KIND = { ok: 'ok', untested: 'muted', disabled: 'muted' };

export function noTargetsHtml() {
  return `<section class="panel empty"><h2>${t('还没有可用的 Bot')}</h2>
    <p>${t('一个 Bot 对应一个 Steam 账号。回到首页，按提示完成设置。')}</p>
    <a class="btn primary" href="#/">${t('查看下一步')}</a></section>`;
}

export const meta = (...parts) => `<div class="meta">${parts.filter(Boolean).map((x) => `<span>${x}</span>`).join('')}</div>`;
export const drops = (n) => (n > 0 ? `<span class="drops" aria-hidden="true">${'<i></i>'.repeat(Math.min(n, 15))}</span>` : '');
export const badge = (kind, text) => `<span class="badge b-${esc(kind)}">${esc(text)}</span>`;
export const assignedTag = (name) => (name ? ` <span class="tag owner">${esc(t('已分配给 %s', name))}</span>` : '');

export function toast(msg, kind = 'info', ms = 4500) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

export const errText = (e) => `${e.message || t('操作失败')}${e.hint ? ' ' + e.hint : ''}`;
export const showError = (e) => toast(errText(e), 'error', 7000);

export async function busy(btn, fn) {
  if (!btn || btn.disabled) return;
  const old = btn.textContent;
  const restoreFocus = btn === document.activeElement && btn.closest('.modal');
  btn.disabled = true;
  btn.classList.add('busy');
  btn.textContent = t('处理中…');
  try { return await fn(); } finally {
    if (btn.isConnected) {
      btn.disabled = false;
      btn.classList.remove('busy');
      btn.textContent = old;
      if (restoreFocus && document.activeElement === document.body) btn.focus({ preventScroll: true });
    }
  }
}

export function resultsHtml(results) {
  return `<ul class="plain">${results.map((r) => `<li>${r.ok ? badge('ok', t('成功')) : badge('err', t('失败'))}
    <strong>${r.connection ? `${esc(r.connection)} / ` : ''}${esc(r.label || r.bot || r.id)}</strong> ${esc(r.message || '')}${r.hint ? ` <span class="muted">${esc(r.hint)}</span>` : ''}</li>`).join('')}</ul>`;
}

export const head = (title, lead = '', extra = '') => `<div class="page-head"><div><h1>${title}</h1>${lead ? `<p class="lead">${lead}</p>` : ''}</div>${extra}</div>`;

export function matches(q, ...fields) {
  if (!q) return true;
  return fields.some((f) => String(f ?? '').toLowerCase().includes(q));
}

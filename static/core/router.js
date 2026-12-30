import { S, PAGES } from './state.js';
import { $, esc } from './dom.js';
import { t, langSwitch } from './i18n.js';
import { api } from './api.js';
import { modals, openModal } from './modal.js';
import { copyright, errText } from './ui.js';
import { ICONS, brand } from './icons.js';
import { loadDemo } from '../demo.js';

const PRIMARY = [['', '首页', '首页', 'overview'], ['playtime', '游戏时长', '时长', 'playtime'], ['farming', '卡牌挂机', '挂卡', 'farming']];

const navLink = (path, compact = false) => ([p, full, short, icon]) =>
  `<a href="#/${p}"${p === path ? ' class="active" aria-current="page"' : ''}>${ICONS[icon]}${compact ? `<span>${t(short)}</span>` : `<span class="l-full">${t(full)}</span><span class="l-short">${t(short)}</span>`}</a>`;

function renderShell(path) {
  const tools = [];
  if (S.features.user_connections) tools.push(['connections', 'ASF 连接', '连接', 'connections']);
  if (S.me.is_admin) tools.push(['admin', '后台管理', '管理员', 'admin']);
  tools.push(['settings', '设置', '设置', 'settings']);
  const mobileTools = tools.length === 1 ? navLink(path, true)(tools[0])
    : `<button type="button" id="more" aria-haspopup="dialog" class="${tools.some(([p]) => p === path) ? 'active' : ''}">${ICONS.more}<span>${t('更多')}</span></button>`;
  $('#app').innerHTML = `<header class="topbar"><div class="topbar-in">
      <a class="brand" href="#/">${brand}</a>
      <nav class="nav" aria-label="${t('导航')}">${PRIMARY.map(navLink(path)).join('')}<span class="nav-gap"></span>${tools.map(navLink(path)).join('')}</nav>
      <div class="userbox">${langSwitch()}<span class="name" title="${S.me.is_admin ? t('管理员') : ''}">${esc(S.me.username)}</span>
        <button class="btn ghost sm" data-logout>${t('退出登录')}</button></div>
    </div></header>
    <main class="main"><div id="main"></div><footer class="foot">${copyright()}</footer></main>
    <nav class="tabbar" aria-label="${t('导航')}">${PRIMARY.map(navLink(path, true)).join('')}${mobileTools}</nav>`;
  $('#more')?.addEventListener('click', () => {
    const m = openModal({ title: t('管理与设置'), body: `<nav class="nav more-links">${tools.map(navLink(path)).join('')}</nav>` });
    m.body.addEventListener('click', (e) => { if (e.target.closest('a')) m.close(null); });
    $('a', m.body).focus();
  });
  return $('#main');
}

export async function logout() {
  try { await api('POST', '/api/auth/logout'); } catch (e) { /* ignore */ }
  S.me = null; S.csrf = null;
  location.hash = '#/login';
}

let demoTimer = null;

export async function route() {
  clearInterval(demoTimer);
  const [name, search] = location.hash.replace(/^#\/?/, '').split('?');
  const path = name === 'overview' || !Object.hasOwn(PAGES, name) ? '' : name;
  const pub = path === 'login' || path === 'register';
  if (!S.me && !pub) { location.hash = '#/login'; return; }
  if (S.me && pub) { location.hash = '#/'; return; }
  const page = PAGES[path] || PAGES[''];
  if (page.admin && !S.me.is_admin) { location.hash = '#/'; return; }
  if (page.needs && !S.features[page.needs]) { location.hash = '#/'; return; }
  while (modals.length) modals.at(-1).close(null);
  // Isolate asynchronous renders, even when navigating back to the same page.
  const view = Object.create(page);
  view.params = new URLSearchParams(search);
  if (S.page && Object.getPrototypeOf(S.page) === page) {
    if ('tab' in page) view.tab = S.page.tab;
    if ('filter' in page) view.filter = S.page.filter;
  }
  if (page.sel) view.sel = new Set();
  S.page = view;
  const root = pub ? $('#app') : renderShell(path);
  window.scrollTo(0, 0);
  try {
    await view.render(root);
    if (view !== S.page) return;
    view.ready = true;
    if (pub) {
      const slot = $('#demo-slot', root);
      loadDemo(slot);
      demoTimer = setInterval(() => { if (document.visibilityState === 'visible') loadDemo(slot); }, 60000);
    }
  } catch (e) {
    if (view === S.page) showRetry(root, e, route);
  }
}

function showRetry(target, error, retry) {
  target.innerHTML = `<div class="note err" role="alert">${esc(errText(error))} <button class="btn sm" data-retry>${t('重试')}</button></div>`;
  $('[data-retry]', target).addEventListener('click', retry);
}

function showStale(target, error, retry) {
  $(':scope > .stale', target)?.remove();
  const el = document.createElement('div');
  el.className = 'note warn stale';
  el.setAttribute('role', 'status');
  el.innerHTML = `${t('没能更新，下面是上次的内容。')} ${esc(errText(error))} <button class="btn sm" data-retry>${t('重试')}</button>`;
  target.prepend(el);
  $('[data-retry]', el).addEventListener('click', retry);
}

// what each element shows, so a failed refresh only replaces content that answers another question
const shown = new WeakMap();

export async function refreshView(view, target, load, render, key = '') {
  if (view !== S.page) return;
  const request = Symbol();
  view.pending = request;
  const current = () => view === S.page && request === view.pending;
  try {
    const data = await load();
    if (!current()) return;
    render(data);
    shown.set(target, key);
  } catch (e) {
    if (!current()) return;
    const retry = () => (view.show ? view.show() : view.refresh());
    if (shown.get(target) === key) showStale(target, e, retry);
    else {
      shown.delete(target);
      showRetry(target, e, retry);
    }
  } finally {
    if (current()) view.pending = null;
  }
}

export function autoRefresh() {
  const p = S.page;
  if (!p?.ready || !p.refresh || p.pending || modals.length || document.visibilityState !== 'visible') return;
  const a = document.activeElement;
  if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return;
  if (a?.matches('summary:focus-visible, button:focus-visible, a:focus-visible')) return;
  p.refresh(true).catch(() => {});
}

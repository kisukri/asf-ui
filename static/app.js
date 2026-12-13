'use strict';
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
  const S = { manyConns: false, me: null, csrf: null, prefs: null, features: {}, page: null };
  const modals = [];

  const LANGS = [['zh', '中文', 'zh-CN'], ['ja', '日本語', 'ja'], ['en', 'English', 'en']];
  let LANG = 'zh';
  let DICT = {};
  function t(s, ...a) {
    let out = s;
    if (LANG !== 'zh') {
      const e = DICT[s];
      if (e && e[LANG === 'ja' ? 0 : 1]) out = e[LANG === 'ja' ? 0 : 1];
    }
    if (!a.length) return out;
    let i = 0;
    return out.replace(/%(?:\[(\d+)\])?[sd]/g, (_, n) => String((n ? a[n - 1] : a[i++]) ?? ''));
  }
  const sep = () => (LANG === 'en' ? ', ' : '、');
  const locale = () => LANGS.find((l) => l[0] === LANG)[2];
  function pickLang() {
    try { const v = localStorage.getItem('lang'); if (LANGS.some((l) => l[0] === v)) return v; } catch (e) { /* ignore */ }
    for (const l of navigator.languages || [navigator.language || '']) {
      const p = String(l).toLowerCase().slice(0, 2);
      if (p === 'ja' || p === 'zh' || p === 'en') return p;
    }
    return 'en';
  }
  function applyLang() {
    document.documentElement.lang = locale();
    document.title = t('ASF 挂机面板');
  }
  function setLang(l) {
    LANG = l;
    try { localStorage.setItem('lang', l); } catch (e) { /* ignore */ }
    applyLang();
    route();
  }
  const langSwitch = () => `<div class="lang" role="group" aria-label="Language">${LANGS.map(([k, n]) =>
    `<button type="button" data-lang="${k}" class="${k === LANG ? 'on' : ''}">${n}</button>`).join('')}</div>`;
  const copyright = () => `<div class="copy">© ${new Date().getFullYear()} kisukri</div>`;

  async function api(method, path, body) {
    const opt = { method, credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Lang': LANG } };
    if (body !== undefined) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body);
    }
    if (method !== 'GET' && S.csrf) opt.headers['X-CSRF-Token'] = S.csrf;
    let res;
    try {
      res = await fetch(path, opt);
    } catch (e) {
      throw { message: t('网络连接失败，请检查网络后重试。') };
    }
    let data = null;
    try { data = await res.json(); } catch (e) { /* not json */ }
    if (!res.ok) {
      const err = (data && data.error) || { message: t('请求失败（%d）', res.status) };
      err.status = res.status;
      if (res.status === 401 && !path.startsWith('/api/auth/')) {
        S.me = null;
        S.csrf = null;
        location.hash = '#/login';
      }
      throw err;
    }
    return data;
  }

  function fmtDur(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d) return t('%d 天 %d 小时', d, h);
    if (h && !m) return t('%d 小时', h);
    if (h) return t('%d 小时 %d 分', h, m);
    if (m) return t('%d 分钟', m);
    return sec ? t('不到 1 分钟') : t('%d 分钟', 0);
  }
  function fmtTime(ts) {
    if (!ts) return '—';
    const diff = Date.now() / 1000 - ts;
    if (diff < 60) return t('刚刚');
    if (diff < 3600) return t('%d 分钟前', Math.floor(diff / 60));
    if (diff < 86400) return t('%d 小时前', Math.floor(diff / 3600));
    return fmtDate(ts);
  }
  function fmtDate(ts) {
    return ts ? new Date(ts * 1000).toLocaleString(locale(), { hour12: false }) : '—';
  }
  function gameHtml(appId, name) {
    return name ? `${esc(name)} <span class="muted small">App ${esc(appId)}</span>` : `App ID ${esc(appId)}`;
  }
  const gameName = (appId, name) => esc(name || `App ${appId}`);
  const tickerName = (appId, name) => `<span class="ticker" title="${gameName(appId, name)}"><span>${gameName(appId, name)}</span></span>`;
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
  const queueTickers = () => { tickerFrame ||= requestAnimationFrame(() => { tickerFrame = 0; runTickers(); }); };
  const openLists = new Set();
  const noCover = new Set();
  const cover = (appId, name) => `<span class="cover" aria-hidden="true"><b>${esc([...(name || '#')][0])}</b>${noCover.has(String(appId)) ? ''
    : `<img src="/api/apps/${Number(appId)}/cover" data-cover="${Number(appId)}" alt="" loading="lazy">`}</span>`;
  // a bot can idle 32 games, so long lists stay folded
  function gameList(games, key, style = 'list') {
    if (games.length <= 3) return games.map((g) => gameName(g.app_id, g.name)).join(sep());
    return `<details class="games" data-key="${esc(key)}" ${openLists.has(key) ? 'open' : ''}><summary>${t('%d 个游戏', games.length)}</summary>
      <div class="tiles ${style}">${games.map((g) => `<div class="game">${cover(g.app_id, g.name)}<div class="game-info"><div class="game-name">${tickerName(g.app_id, g.name)}</div></div></div>`).join('')}</div></details>`;
  }
  function newKey() {
    const a = new Uint8Array(16);
    crypto.getRandomValues(a);
    return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  const LINK_RES = [
    /store\.steampowered\.com\/(?:agecheck\/)?app\/(\d+)/i,
    /steamcommunity\.com\/app\/(\d+)/i,
    /steamdb\.info\/app\/(\d+)/i,
    /s\.team\/a\/(\d+)/i,
    /steam:\/\/(?:run|rungameid|store)\/(\d+)/i,
  ];
  function parseAppId(text) {
    text = String(text || '').trim();
    let v = null;
    if (/^\d{1,10}$/.test(text)) v = Number(text);
    else for (const re of LINK_RES) { const m = text.match(re); if (m) { v = Number(m[1]); break; } }
    return v && v > 0 && v <= 4294967295 ? v : null;
  }
  function parseMany(text) {
    const ids = [], bad = [];
    for (const part of String(text || '').split(/[\s,，;；、]+/)) {
      if (!part) continue;
      const id = parseAppId(part);
      if (id) { if (!ids.includes(id)) ids.push(id); } else bad.push(part);
    }
    return { ids, bad };
  }

  const TASK_KIND = { running: 'ok', queued: 'info', completed: 'done', stopped: 'muted', failed: 'err' };
  const FARM_KIND = { idling: 'ok', farming: 'ok', stopped: 'muted', idle: 'done', waiting: 'info', offline: 'err',
    needs_input: 'warn', occupied: 'warn', playtime: 'info' };
  const CONN_KIND = { ok: 'ok', untested: 'muted', disabled: 'muted' };
  function noTargetsHtml() {
    return `<section class="panel empty"><h2>${t('还没有可用的 Bot')}</h2>
      <p>${t('一个 Bot 对应一个 Steam 账号。回到首页，按提示完成设置。')}</p>
      <a class="btn primary" href="#/">${t('查看下一步')}</a></section>`;
  }
  const meta = (...parts) => `<div class="meta">${parts.filter(Boolean).map((x) => `<span>${x}</span>`).join('')}</div>`;
  const drops = (n) => (n > 0 ? `<span class="drops" aria-hidden="true">${'<i></i>'.repeat(Math.min(n, 15))}</span>` : '');
  const badge = (kind, text) => `<span class="badge b-${esc(kind)}">${esc(text)}</span>`;
  const assignedTag = (name) => (name ? ` <span class="tag owner">${esc(t('已分配给 %s', name))}</span>` : '');

  function toast(msg, kind = 'info', ms = 4500) {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), ms);
  }
  const errText = (e) => `${e.message || t('操作失败')}${e.hint ? ' ' + e.hint : ''}`;
  const showError = (e) => toast(errText(e), 'error', 7000);

  function openModal({ title, body = '', wide = false, actions = [{ label: t('关闭'), value: null }] }) {
    const opener = document.activeElement;
    const parent = modals.at(-1)?.el || $('#app');
    const titleId = `modal-title-${modals.length}`;
    const back = document.createElement('div');
    back.className = 'backdrop';
    back.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
      <div class="modal-head"><h2 id="${titleId}">${esc(title)}</h2><button class="btn ghost icon" data-close aria-label="${t('关闭')}">✕</button></div>
      <div class="modal-body">${body}</div>
      <div class="modal-foot">${actions.map((a, i) =>
        `<button class="btn ${a.kind || ''}" data-idx="${i}">${esc(a.label)}</button>`).join('')}</div></div>`;
    document.body.appendChild(back);
    let resolve;
    const done = new Promise((r) => { resolve = r; });
    const close = (v) => {
      if (!back.isConnected) return;
      while (modals.at(-1).el !== back) modals.at(-1).close(null);
      modals.pop();
      back.remove();
      parent.inert = false;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      resolve(v);
    };
    modals.push({ el: back, close });
    parent.inert = true;
    back.addEventListener('click', (e) => {
      if (e.target === back || e.target.closest('[data-close]')) return close(null);
      const b = e.target.closest('.modal-foot [data-idx]');
      if (b) {
        const a = actions[Number(b.dataset.idx)];
        if (a.onClick) a.onClick(b, close); else close(a.value);
      }
    });
    const sheet = $('.modal', back);
    let y0 = null, dy = 0;
    sheet.addEventListener('touchstart', (e) => {
      const top = sheet.getBoundingClientRect().top;
      y0 = window.innerWidth < 700 && (e.target.closest('.modal-head') || e.touches[0].clientY - top < 28) ? e.touches[0].clientY : null;
      dy = 0;
    }, { passive: true });
    sheet.addEventListener('touchmove', (e) => {
      if (y0 == null) return;
      dy = Math.max(0, e.touches[0].clientY - y0);
      sheet.style.transform = dy ? `translateY(${dy}px)` : '';
    }, { passive: true });
    sheet.addEventListener('touchend', () => {
      if (y0 == null) return;
      y0 = null;
      if (dy > 110) close(null); else sheet.style.transform = '';
    });
    const first = $('.modal-foot .primary', back) || $('.modal-foot .btn', back);
    (first || $('[data-close]', back)).focus({ preventScroll: true });
    return { el: back, body: $('.modal-body', back), close, done };
  }

  function modalKeydown(e) {
    const top = modals.at(-1);
    if (!top || e.defaultPrevented) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      top.close(null);
    } else if (e.key === 'Tab') {
      const items = $$('button, input, select, textarea, a[href], [tabindex]', top.el)
        .filter((el) => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length);
      const index = items.indexOf(document.activeElement);
      if (index < 0 || index === (e.shiftKey ? 0 : items.length - 1)) {
        e.preventDefault();
        items.at(e.shiftKey ? -1 : 0)?.focus();
      }
    }
  }

  async function confirmBox(title, html, { confirm = t('确认'), danger = false, onConfirm = null } = {}) {
    const m = openModal({
      title, body: html,
      actions: [{ label: t('取消'), value: false }, {
        label: confirm, kind: danger ? 'danger solid' : 'primary',
        onClick: (_, close) => { if (onConfirm) onConfirm(m.el); close(true); },
      }],
    });
    return (await m.done) === true;
  }

  async function busy(btn, fn) {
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

  function resultsHtml(results) {
    return `<ul class="plain">${results.map((r) => `<li>${r.ok ? badge('ok', t('成功')) : badge('err', t('失败'))}
      <strong>${r.connection ? `${esc(r.connection)} / ` : ''}${esc(r.label || r.bot || r.id)}</strong> ${esc(r.message || '')}${r.hint ? ` <span class="muted">${esc(r.hint)}</span>` : ''}</li>`).join('')}</ul>`;
  }

  const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICONS = {
    check: svg('<path d="m5 12 4 4 10-10"/>'),
    plus: svg('<path d="M5 12h14M12 5v14"/>'),
    more: svg('<path stroke-width="3" d="M5 12h.01M12 12h.01M19 12h.01"/>'),
    playtime: svg('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9.5 2.5h5"/>'),
    overview: svg('<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>'),
    farming: svg('<rect x="6" y="3.5" width="12" height="16" rx="2"/><path d="M3.5 7v11a3 3 0 0 0 3 3h9"/><path d="M10 9.5l2 2 3-3.5"/>'),
    connections: svg('<path d="M9.5 14.5l5-5"/><path d="M11 6.5l1.6-1.6a4 4 0 0 1 5.6 5.6L16.6 12M13 17.5l-1.6 1.6a4 4 0 0 1-5.6-5.6L7.4 12"/>'),
    settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
    admin: svg('<path d="M12 3l7.5 3v5.5c0 4.5-3.2 8.3-7.5 9.5-4.3-1.2-7.5-5-7.5-9.5V6z"/><path d="M9 12l2 2 4-4"/>'),
  };
  const PRIMARY = [['', '首页', '首页', 'overview'], ['playtime', '游戏时长', '时长', 'playtime'], ['farming', '卡牌挂机', '挂卡', 'farming']];
  const brand = '<span class="mark">ASF</span><span class="word">Panel</span>';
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

  async function logout() {
    try { await api('POST', '/api/auth/logout'); } catch (e) { /* ignore */ }
    S.me = null; S.csrf = null;
    location.hash = '#/login';
  }

  let demoTimer = null;
  const fmtHours = (n) => Number(n || 0).toLocaleString(locale(), { maximumFractionDigits: 1 });
  function demoHtml(d) {
    if (!d || !d.enabled) return '';
    const p = d.profile;
    const label = `<div class="demo-label">${t('Demo 账号')}</div>`;
    if (!p) return `<div class="demo">${label}<div class="muted">${d.error ? t('暂时连不上 Steam。') : t('正在读取 Steam 资料…')}</div></div>`;
    const avatar = /^data:image\/(jpeg|png);base64,/.test(p.avatar || '') ? `<img src="${p.avatar}" alt="">` : '';
    const text = p.state === 'in_game' ? t('挂卡/挂机 正常运行中~') : p.state === 'online' ? t('在线，但现在没在挂机') : t('现在没有在挂机');
    const item = (g) => `<li>${g.link ? `<a href="${esc(g.link)}" target="_blank" rel="noopener noreferrer">${esc(g.name)}</a>` : esc(g.name)}
      <span class="muted">${t('%s 小时', fmtHours(g.hours_2wk))}</span></li>`;
    const [first, ...rest] = p.games || [];
    const games = first ? `<div class="demo-games"><h3>${t('近两周在玩')}</h3><ul class="plain">${item(first)}</ul>
      ${rest.length ? `<details data-key="demo" ${openLists.has('demo') ? 'open' : ''}><summary>${t('还有 %d 个', rest.length)}</summary><ul class="plain">${rest.map(item).join('')}</ul></details>` : ''}</div>` : '';
    return `<div class="demo has-profile">
      <div class="demo-who">${avatar}<div><b>${esc(p.name)}</b>
        <a href="${esc(d.profile_url)}" target="_blank" rel="noopener noreferrer">${t('Steam 主页')}</a></div></div>
      <div class="demo-main"><div class="demo-label">${t('Demo 账号当前状态：')}</div>
        <div class="demo-state ${esc(p.state)}">${text}</div>
        ${games}<div class="muted small">${d.stale ? `${t('暂时连不上 Steam，显示的是上次的数据。')} ` : ''}${t('来自 Steam 公开资料，上次更新于 %s', fmtTime(d.checked_at))}</div></div></div>`;
  }
  async function loadDemo(el) {
    let d;
    try { d = await api('GET', '/api/demo'); } catch (e) { return; }
    if (el.isConnected) el.innerHTML = demoHtml(d);
  }

  async function route() {
    clearInterval(demoTimer);
    const [name, search] = location.hash.replace(/^#\/?/, '').split('?');
    const path = name === 'overview' || !Object.hasOwn(PAGES, name) ? '' : name;
    const pub = path === 'login' || path === 'register';
    if (!S.me && !pub) { location.hash = '#/login'; return; }
    if (S.me && pub) { location.hash = '#/'; return; }
    const page = PAGES[path] || PAGES[''];
    if (page.admin && !S.me.is_admin) { location.hash = '#/'; return; }
    if (page === Connections && !S.features.user_connections) { location.hash = '#/'; return; }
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

  async function refreshView(view, target, load, render) {
    if (view !== S.page) return;
    const request = Symbol();
    view.pending = request;
    const current = () => view === S.page && request === view.pending;
    try {
      const data = await load();
      if (current()) render(data);
    } catch (e) {
      if (current()) showRetry(target, e, () => view.show ? view.show() : view.refresh());
    } finally {
      if (current()) view.pending = null;
    }
  }

  function autoRefresh() {
    const p = S.page;
    if (!p?.ready || !p.refresh || p.pending || modals.length || document.visibilityState !== 'visible') return;
    const a = document.activeElement;
    if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return;
    if (a?.matches('summary:focus-visible, button:focus-visible, a:focus-visible')) return;
    p.refresh(true).catch(() => {});
  }

  const head = (title, lead = '', extra = '') => `<div class="page-head"><div><h1>${title}</h1>${lead ? `<p class="lead">${lead}</p>` : ''}</div>${extra}</div>`;

  function authShell(inner) {
    return `<div class="auth"><div class="auth-top"><span class="brand">${brand}</span>${langSwitch()}</div>
      <div class="auth-body">${inner}<div id="demo-slot"></div></div><div class="auth-foot">${copyright()}</div></div>`;
  }

  const Login = {
    async render(root) {
      root.innerHTML = authShell(`<form class="card form" id="f" novalidate>
        <div><h1>${t('登录')}</h1><p class="sub">${t('请用面板账号登录。进入后再连接 Steam。')}</p></div>
        <div class="field"><label for="u">${t('用户名')}</label><input id="u" type="text" autocomplete="username" required maxlength="64"></div>
        <div class="field"><label for="p">${t('密码')}</label><input id="p" type="password" autocomplete="current-password" required maxlength="128"></div>
        <div id="msg" role="alert"></div>
        <button class="btn primary block" type="submit">${t('登录')}</button>
        <div class="alt">${t('有邀请码？')} <a href="#/register">${t('注册账户')}</a></div></form>`);
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('button[type=submit]', e.target);
        await busy(btn, async () => {
          try {
            await api('POST', '/api/auth/login', { username: $('#u').value.trim(), password: $('#p').value });
            await loadMe();
            location.hash = '#/';
          } catch (err) {
            if (this === S.page) $('#msg').innerHTML = `<div class="note err">${esc(errText(err))}</div>`;
          }
        });
      });
      $('#u').focus();
    },
  };

  const Register = {
    async render(root) {
      root.innerHTML = authShell(`<form class="card form" id="f" novalidate>
        <div><h1>${t('注册账户')}</h1><p class="sub">${t('需要管理员发放的邀请码')}</p></div>
        <div class="field"><label for="c">${t('邀请码')}</label><input id="c" type="text" autocomplete="off" maxlength="64" required>
          <div class="help">${t('邀请码只用于获得注册资格，不是登录密码，也不会关联你的 Steam 账号。')}</div></div>
        <div class="field"><label for="u">${t('用户名')}</label><input id="u" type="text" autocomplete="username" maxlength="32" required>
          <div class="help">${t('3–32 位，可用字母、数字、下划线、短横线或中文。')}</div></div>
        <div class="field"><label for="p">${t('密码')}</label><input id="p" type="password" autocomplete="new-password" maxlength="128" required>
          <div class="help">${t('至少 10 个字符。不要使用你的 Steam 密码。')}</div></div>
        <div class="field"><label for="p2">${t('确认密码')}</label><input id="p2" type="password" autocomplete="new-password" maxlength="128" required></div>
        <div id="msg" role="alert"></div>
        <button class="btn primary block" type="submit">${t('注册并登录')}</button>
        <div class="alt">${t('已有账户？')} <a href="#/login">${t('登录')}</a></div></form>`);
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = $('#msg');
        if ($('#p').value !== $('#p2').value) { msg.innerHTML = `<div class="note err">${t('两次输入的密码不一致。')}</div>`; return; }
        await busy($('button[type=submit]', e.target), async () => {
          try {
            await api('POST', '/api/auth/register', { invite_code: $('#c').value, username: $('#u').value.trim(), password: $('#p').value });
            await loadMe();
            toast(t('注册成功，欢迎！'), 'ok');
            location.hash = '#/';
          } catch (err) {
            msg.innerHTML = `<div class="note err">${esc(errText(err))}</div>`;
          }
        });
      });
    },
  };

  const STATUS_TABS = [['running', '运行中'], ['queued', '排队中'], ['completed', '已完成'], ['stopped', '已停止'], ['failed', '失败']];

  // the admin's own accounts; friends' are kept apart
  const isMine = (b) => !b.assigned_to || b.assigned_to === S.me.username;
  function friendsFold(key, count, html, open) {
    return count ? `<details class="friends-fold" data-key="${key}" ${open || openLists.has(key) ? 'open' : ''}><summary>${t('别的账号')} <span class="muted">${count}</span></summary>${html}</details>` : '';
  }
  const hasBot = (x) => x.enabled && x.bots.length > 0;
  const canCreate = (info) => info?.hosts.length && (info.quota < 0 || info.used < info.quota);
  const newBotButton = (kind = 'sm') => `<button class="btn ${kind}" data-act="newbot">${ICONS.plus}${t('新建 Bot')}</button>`;
  async function renderNewBotButton(view) {
    const slot = $('#newbotbtn', view.root);
    if (!slot) return;
    try {
      const info = await api('GET', '/api/bots/mine');
      if (view === S.page) slot.innerHTML = canCreate(info) ? newBotButton() : '';
    } catch (err) { /* Creating another bot is optional. */ }
  }

  const loginButton = (cid, bot, required) => `<button class="btn primary sm" data-act="signin" data-cid="${cid}" data-bot="${esc(bot)}" data-input="${esc(required)}">${t('登录 Steam')}</button>`;
  const startLink = (cid, bot) => `#/playtime?new=1&cid=${cid}&bot=${encodeURIComponent(bot)}`;
  const activity = (task) => task.status === 'running' || task.status === 'queued';

  function setupGuide(targets, info) {
    const own = targets.filter((x) => x.owned);
    const connected = own.some((x) => x.enabled && x.status === 'ok');
    const create = canCreate(info) && (!S.me.is_admin || connected);
    const editConnection = S.features.user_connections && (S.me.is_admin || own.length > 0);
    const connect = `<a class="btn ${editConnection ? 'primary' : ''}" href="#/connections">${own.length ? t('检查 ASF 连接') : t('添加 ASF 连接')}</a>`;
    let title, copy, action;
    if (info?.pending?.length) {
      title = t('正在确认「%s」是否创建成功', esc(info.pending.join(sep())));
      copy = t('ASF 没有及时回应。面板会自动核对，通常一两分钟就有结果，不用重新创建。');
      action = `<button class="btn primary" data-act="refresh">${t('刷新')}</button>`;
    } else if (create) {
      title = t('添加你的 Steam 账号');
      copy = t('一个 Bot 对应一个 Steam 账号。先给它取名，再按提示登录 Steam。');
      action = newBotButton('primary');
    } else if (connected) {
      title = t('还没有可用的 Bot');
      copy = t('请先在 ASF 中添加 Bot，再重新测试连接以更新列表。');
      action = connect;
    } else if (editConnection) {
      title = own.length ? t('检查 ASF 连接') : t('先连接你的 ASF');
      copy = own.length ? t('请重新启用或测试连接。连接成功后，就能选择已有 Bot 或新建一个。')
        : t('ASF 是负责运行游戏的程序。请先启动 ASF，再填入它的连接地址和 IPC 密码。');
      action = connect;
    } else {
      title = t('请管理员为你分配 Bot');
      copy = t('一个 Bot 对应一个 Steam 账号。把你的面板用户名 %s 告诉管理员，分配完成后刷新这里。', `<strong>${esc(S.me.username)}</strong>`);
      if (info?.quota > info?.used && !info.hosts.length) {
        title = t('请管理员开放新建 Bot');
        copy = t('你还有 %d 个新建额度，但管理员还没有开放可以新建 Bot 的 ASF。', info.quota - info.used);
      }
      action = `<button class="btn primary" data-act="refresh">${t('刷新')}</button>`;
    }
    const steps = [
      [t('登录面板'), true],
      ...(S.me.is_admin ? [[t('连接 ASF'), connected]] : []),
      [t('准备 Steam 账号'), false],
      [t('挂时长或挂卡'), false],
    ];
    const current = steps.findIndex(([, done]) => !done);
    const body = `<h2>${title}</h2><p>${copy}</p><div class="btn-row">${action}
      ${create && connected && !info.pending?.length ? `<a class="btn" href="#/connections">${t('已有 Bot？重新测试连接')}</a>` : ''}
      ${!create && !editConnection && S.features.user_connections ? connect : ''}</div>`;
    return `<ol class="panel setup-steps">${steps.map(([label, done], i) => `<li class="${done ? 'complete' : ''}" ${i === current ? 'aria-current="step"' : ''}>
      <span>${done ? ICONS.check : i + 1}</span><div>${i === current ? body : label}</div></li>`).join('')}</ol>`;
  }

  // what is running right now: playtime tasks, card farming, and games set in asf itself
  function runningGames(tasks, bots) {
    const key = (cid, bot, id) => `${cid}|${bot}|${id}`;
    const items = [], own = [];
    const taskItems = tasks.filter(activity).map((x) => ({ app_id: x.app_id, name: x.app_name, bot: x.bot, cid: x.connection.id, task: x }));
    // a stopped game stays in the asf config for a moment
    const seen = new Set(tasks.filter((x) => activity(x) || Date.now() / 1000 - x.updated_at < 180).map((x) => key(x.connection.id, x.bot, x.app_id)));
    for (const { connection, b } of bots) {
      for (const g of b.state === 'farming' ? b.farming.current_games : []) items.push({ ...g, bot: b.name, cid: connection.id, cards: g.cards_remaining });
      for (const g of b.state === 'idling' ? b.idle_games : []) if (!seen.has(key(connection.id, b.name, g.app_id))) own.push({ ...g, bot: b.name, cid: connection.id });
    }
    return [...items, ...taskItems, ...own];
  }

  function gameTile(g) {
    const x = g.task;
    let main, sub;
    if (!x) {
      main = g.cards != null ? `<div class="time">${drops(Math.min(g.cards, 8))}${t('剩 %d 张卡', g.cards)}</div>` : '';
      sub = g.cards != null ? '' : t('ASF 里设置的游戏');
    } else if (x.status === 'queued') {
      main = `<div class="time wait">${t('排队中')}</div>`;
    } else if (x.timing !== 'accruing') {
      main = `<div class="time wait" title="${esc(x.timing_text)}">${t('等待计时')}</div>`;
    } else {
      main = `<div class="time">${fmtDur(x.elapsed_seconds)}</div>${x.unlimited ? '' : `<progress aria-label="${gameName(g.app_id, g.name)}" max="1" value="${Math.min(1, x.progress || 0)}"></progress>`}`;
      sub = x.unlimited ? '' : `<span class="goal">${t('目标 %s', fmtDur(x.target_seconds))}</span>`;
    }
    return `<article class="game">${cover(g.app_id, g.name)}
      <div class="game-info"><div class="game-name">${tickerName(g.app_id, g.name)}</div>${main}<div class="sub">${meta(sub)}</div></div>
      ${x ? `<button class="stop" aria-label="${esc(t('停止任务'))} ${gameName(g.app_id, g.name)}" data-act="stop" data-id="${x.id}">${t('停止')}</button>` : ''}</article>`;
  }

  // where to split a list in two so both columns end at about the same height
  function splitAt(heights, rest = 0) {
    const sum = (list) => list.reduce((a, b) => a + b, 0);
    const gap = (n) => Math.abs(sum(heights.slice(0, n)) - sum(heights.slice(n)) - rest);
    let cut = 1;
    for (let k = 2; k <= heights.length; k++) if (gap(k) < gap(cut)) cut = k;
    return cut;
  }

  function botButtons(conn, b) {
    return `<div class="btn-row">${b.needs_input || !b.online ? loginButton(conn.id, b.name, b.required_input) : `<a class="btn sm" href="${startLink(conn.id, b.name)}">${t('挂时长')}</a>`}
      <button class="btn sm" data-act="idleedit" data-cid="${conn.id}" data-bot="${esc(b.name)}">${t('管理')}</button></div>`;
  }

  function botState(b, count) {
    const f = b.farming;
    const left = [count && t('%d 个游戏', count),
      f.games_to_farm_count && t('待挂 %d 个游戏', f.games_to_farm_count) + (f.cards_remaining_total != null ? t('，剩余 %d 张卡', f.cards_remaining_total) : '')];
    return `<div class="account-state">${badge(FARM_KIND[b.state] || 'muted', b.state_text)}${left.filter(Boolean).map((x) => `<span class="muted">${x}</span>`).join('')}</div>`;
  }

  const Overview = {
    async render(root) {
      this.root = root;
      this.open = new Set();
      root.innerHTML = `<div id="home"><div class="boot">${t('正在读取…')}</div></div>`;
      root.addEventListener('click', async (e) => {
        const action = e.target.closest('[data-act]')?.dataset.act;
        if (action === 'refresh') {
          const button = e.target.closest('button');
          await busy(button, () => this.refresh());
        }
        if (action === 'newbot' && await openNewBotDialog(null)) await this.refresh();
        if (action === 'more') {
          const key = e.target.closest('[data-more]').dataset.more;
          if (!this.open.delete(key)) this.open.add(key);
          $('#home', root).innerHTML = this.view(this.last);
          $(`[data-more="${key}"]`, root)?.focus({ preventScroll: true });
        }
        if (action === 'stop') {
          const id = Number(e.target.closest('[data-id]').dataset.id);
          if (await stopTasks(e.target.closest('button'), this.tasks.filter((x) => x.id === id))) await this.refresh();
        }
      });
      await this.refresh();
    },
    async refresh() {
      const home = $('#home', this.root);
      await refreshView(this, home, async () => {
        const [d, demo] = await Promise.all([api('GET', '/api/overview'), api('GET', '/api/demo').catch(() => null)]);
        d.demo = demo;
        if (!d.targets.some(hasBot) && (!S.me.is_admin || d.targets.some((x) => x.enabled && x.status === 'ok'))) {
          d.info = await api('GET', '/api/bots/mine');
        }
        return d;
      }, (d) => { this.last = d; this.tasks = d.tasks; S.manyConns = d.targets.length > 1; home.innerHTML = this.view(d); });
    },
    fold(key, list, limit) {
      const open = this.open.has(key) || list.length <= limit;
      return [open ? list : list.slice(0, limit), list.length <= limit ? ''
        : `<button class="more" data-act="more" data-more="${key}" aria-expanded="${open}">${open ? t('收起') : t('显示全部 %d 个', list.length)}</button>`];
    },
    view(d) {
      const ready = d.targets.some(hasBot);
      if (!ready) return head(t('开始使用'), t('做完这几步就能开始挂。')) + `<div class="cols">${setupGuide(d.targets, d.info)}<div>${demoHtml(d.demo)}</div></div>`;
      const bots = d.farming.flatMap(({ connection, bots }) => bots.map((b) => ({ connection, b })));
      const online = bots.filter(({ b }) => b.online).length;
      const alerts = d.farming.map(({ connection, error, missing_bots }) => {
        if (!error && !missing_bots?.length) return '';
        const why = error ? esc(errText(error)) : t('ASF 未返回这些 Bot：%s。', esc(missing_bots.join(sep())));
        return `<div class="note warn"><strong>${esc(connection.name)}</strong> ${why}
          ${connection.owned && S.features.user_connections ? `<a href="#/connections">${t('检查 ASF 连接')}</a>` : t('请联系管理员。')}</div>`;
      }).join('');
      const all = runningGames(d.tasks, bots);
      const gamesOf = ({ connection, b }) => all.filter((g) => g.cid === connection.id && g.bot === b.name);
      const rank = (x) => (!x.b.online || x.b.needs_input ? 0 : gamesOf(x).length ? 1 : 2);
      const sorted = [...bots].sort((a, b) => rank(a) - rank(b));
      const own = sorted.filter(({ b }) => isMine(b));
      const friends = sorted.filter(({ b }) => !isMine(b));
      const busyOwn = own.filter((x) => gamesOf(x).length);
      const title = head(t('首页'), busyOwn.length ? t('%d 个账号在挂，共 %d 个游戏', busyOwn.length, busyOwn.reduce((n, x) => n + gamesOf(x).length, 0)) : t('现在没有在挂。'),
        `<div class="btn-row">${online ? `<a class="btn primary" href="#/playtime?new=1">${t('新建时长任务')}</a>` : ''}<button class="btn" data-act="refresh">${t('刷新')}</button></div>`);
      const [shown, moreOwn] = this.fold('own', own, 8);
      const limit = own.length === 1 ? 12 : 4;
      // rough heights, so both columns end at about the same place
      const heights = shown.map((x) => 1 + 2.4 * Math.ceil(Math.min(gamesOf(x).length, limit) / 4));
      const mine = shown.map((x) => {
        const { connection, b } = x;
        const games = gamesOf(x);
        const key = `${connection.id}|${b.name}`;
        const [list, more] = this.fold(key, games, limit);
        return `<section class="card ${b.needs_input ? 'alert' : ''}"><div class="card-head"><h2>${esc(b.name)}</h2>
          <span class="muted small">${[S.manyConns && connection.name, b.nickname].filter(Boolean).map(esc).join(sep())}</span>
          ${botState(b, games.length)}${botButtons(connection, b)}</div>
          ${games.length ? `<div class="tiles">${list.map((g) => gameTile(g)).join('')}</div>${more}` : ''}</section>`;
      });
      if (!mine.length) mine.push(`<p class="muted">${t('你自己名下还没有账号。')}</p>`);
      const people = [...new Set(friends.map(({ b }) => b.assigned_to))].sort();
      const [shownPeople, morePeople] = this.fold('people', people, 8);
      const tall = shownPeople.map((name) => .7 + 1.7 * friends.filter(({ b }) => b.assigned_to === name).length);
      const cards = shownPeople.map((name) => `<section class="card"><h3 class="card-head">${esc(name)}</h3><div class="accounts">${friends.filter(({ b }) => b.assigned_to === name).map((x) => {
        const games = gamesOf(x);
        return `<div class="account"><div><strong>${esc(x.b.name)}</strong></div>${botState(x.b, games.length > 3 ? 0 : games.length)}${botButtons(x.connection, x.b)}
          ${games.length ? `<div class="account-games">${gameList(games, `home|${x.connection.id}|${x.b.name}`, '')}</div>` : ''}</div>`;
      }).join('')}</div></section>`);
      const aside = friends.length ? `<section class="panel friends"><div class="panel-head"><h2>${t('别的账号')} <span class="muted small">${t('%d / %d 在线', friends.filter(({ b }) => b.online).length, friends.length)}</span></h2>
          <a class="text-link" href="#/admin">${t('管理分配')}</a></div>
        ${cards.length > 1 ? `<div class="pair">${cards.join('')}</div>` : cards.join('')}${morePeople}</section>` : '';
      const rows = tall.reduce((sum, h, i) => sum + (i % 2 ? 0 : Math.max(h, tall[i + 1] || 0)), 0);
      const cut = splitAt(heights, (d.demo?.enabled ? 3 : 0) + (friends.length ? 1 + rows : 0));
      return `${title}${alerts}<div class="cols even"><div>${mine.slice(0, cut).join('')}${cut === mine.length ? moreOwn : ''}</div>
        <div>${demoHtml(d.demo)}${mine.slice(cut).join('')}${cut < mine.length ? moreOwn : ''}${aside}</div></div>`;
    },
  };

  const targetText = (sec) => (sec ? fmtDur(sec) : t('一直挂（手动停止）'));

  function matches(q, ...fields) {
    if (!q) return true;
    return fields.some((f) => String(f ?? '').toLowerCase().includes(q));
  }

  function nowPlayingHtml(list, q) {
    const shown = list.filter((b) => matches(q, b.bot, b.connection.name,
      ...b.playtime.flatMap((x) => [x.app_name, x.app_id, x.note]), ...b.farming_games.flatMap((g) => [g.name, g.app_id]),
      ...(b.config_games || []).flatMap((g) => [g.name, g.app_id])));
    if (!shown.length) return `<p class="muted">${q ? t('没有匹配的结果。') : t('还没有可用的 Bot。')}</p>`;
    const card = (b) => {
      const key = `${b.connection.id}|${b.bot}`;
      const games = b.playtime.map((x) => ({ name: x.app_name, id: x.app_id,
        extra: `${x.status === 'queued' ? t('排队中') : `${t('已挂 %s', fmtDur(x.elapsed_seconds))}${x.target_seconds ? ` / ${fmtDur(x.target_seconds)}` : ''}`}${x.timing !== 'accruing' && x.timing_text ? `${LANG === 'en' ? ', ' : '，'}${x.timing_text}` : ''}${x.owner ? `（${t('%s 的任务', x.owner)}）` : ''}` }))
        .concat((b.config_games || []).map((g) => ({ name: g.name, id: g.app_id, extra: '' })));
      const open = games.length <= 4 || openLists.has(key);
      const list = `<div class="tiles list">${games.map((g) => `<div class="game">${cover(g.id, g.name)}<div class="game-info"><div class="game-name">${tickerName(g.id, g.name)}</div>${g.extra ? `<div class="sub">${esc(g.extra)}</div>` : ''}</div></div>`).join('')}</div>`;
      const body = !games.length ? `<p class="muted small">${esc(b.error || t('没有挂时长的游戏'))}</p>`
        : games.length <= 4 ? list
          : `<details class="games" data-key="${esc(key)}" ${open ? 'open' : ''}><summary>${t('%d 个游戏', games.length)}</summary>${list}</details>`;
      const farm = b.farming_games.length
        ? `<div>${t('挂卡')}${LANG === 'en' ? ': ' : '：'}${b.farming_games.map((g) => `${gameName(g.app_id, g.name)} ${drops(g.cards_remaining)}${g.cards_remaining != null ? ` <span class="muted">${t('剩 %d 张卡', g.cards_remaining)}</span>` : ''}`).join(sep())}</div>` : '';
      return `<article class="bot"><header><span><span class="name">${esc(b.bot)}${assignedTag(b.assigned_to)}</span>${S.manyConns ? `<span class="muted small conn">${esc(b.connection.name)}</span>` : ''}</span></header><div class="bot-info">${badge(FARM_KIND[b.state] || 'muted', b.state_text)}${body}${farm}</div>
        <footer>${b.needs_input || b.state === 'offline' ? loginButton(b.connection.id, b.bot, b.required_input) : ''}
          <button class="btn sm" data-act="idleedit" data-cid="${b.connection.id}" data-bot="${esc(b.bot)}">${t('管理')}</button></footer></article>`;
    };
    const own = shown.filter(isMine), friends = shown.filter((b) => !isMine(b));
    const grid = (list) => (list.length ? `<div class="bot-grid">${list.map(card).join('')}</div>` : '');
    return grid(own) + friendsFold('friends|now', friends.length, grid(friends), q || !own.length);
  }

  const ONLINE_STATUS = ['离线', '在线', '忙碌', '离开', '打盹', '想交易', '想玩游戏', '隐身'];
  const TASK_HINT = '删掉带“任务”标记的游戏，会同时停止它的时长任务。';

  async function openBotSettings(connectionId, botName) {
    const view = S.page;
    let d;
    try { d = await api('GET', `/api/bots/settings?connection_id=${connectionId}&bot=${encodeURIComponent(botName)}`); } catch (err) { showError(err); return false; }
    if (view !== S.page) return false;
    let games = d.games.map((g) => ({ ...g }));
    const m = openModal({
      title: t('管理：%s', botName),
      wide: true,
      body: `<div class="form">
        <div id="spn"></div>
        <div class="field"><label>${t('挂时长的游戏')} <span class="muted small" id="sgc"></span></label><div class="chips" id="sg"></div>
          <div class="inline"><input id="sa" type="text" autocomplete="off" placeholder="${t('App ID 或商店链接，可以一次填多个')}"><button class="btn sm" data-add>${t('添加')}</button></div>
          <div class="help" id="sah">${t(TASK_HINT)}</div></div>
        <details class="advanced"><summary>${t('在线状态、显示文字与改名')}</summary><div class="form">
        <div class="form-grid">
          <div class="field"><label for="so">${t('在线状态')}</label><select id="so">${ONLINE_STATUS.map((x, i) => `<option value="${i}">${t(x)}</option>`).join('')}</select>
            <div class="help">${t('“离线”时游戏时长照样计算，但 ASF 收不到 Steam 聊天命令。“隐身”适合小号。')}</div></div>
          <div class="field"><label for="si">${t('挂时长时显示的文字')}</label><input id="si" type="text" maxlength="64" placeholder="${t('留空则不显示')}">
            <div class="help">${t('好友会看到“正在玩 非 Steam 游戏：这段文字”。设置后最多挂 31 个游戏。')}</div></div>
          <div class="field"><label for="sf">${t('挂卡时显示的文字')}</label><input id="sf" type="text" maxlength="64" placeholder="${t('留空则不显示')}">
            <div class="help">${t('可以用 {0} 表示 App ID，{1} 表示游戏名。')}</div></div>
        </div>
        ${d.renamable ? `<div class="field"><label for="sr">${t('Bot 名称')}</label>
          <div class="inline"><input id="sr" type="text" maxlength="32" autocomplete="off" value="${esc(botName)}"><button class="btn sm" data-rename>${t('改名')}</button></div>
          <div class="help">${t('会在 ASF 里直接改名，Bot 会断开几秒。分配、任务和跳过列表都会保留。')}</div></div>` : ''}
        </div></details>
        <p class="muted small">${t('保存后会写入 ASF 配置，这个 Bot 会重连几秒；没有改动时不会写入。')}</p></div>`,
      actions: [{ label: t('取消'), value: null }, { label: t('保存'), kind: 'primary', onClick: (btn, close) => busy(btn, () => save(close)) }],
    });
    const fill = () => {
      $('#so', m.el).value = String(d.online_status);
      $('#si', m.el).value = d.custom_idle;
      $('#sf', m.el).value = d.custom_farming;
      $('#spn', m.el).innerHTML = d.pending ? `<div class="note warn">${t('上一次保存还在确认中，系统会自动补完。')}</div>` : '';
    };
    const draw = () => {
      const limit = $('#si', m.el).value.trim() ? 31 : 32;
      const orig = new Set(d.games.map((g) => g.app_id));
      $('#sgc', m.el).textContent = `${games.length} / ${limit}`;
      $('#sg', m.el).innerHTML = games.length ? games.map((g) => `<span class="chip">${gameHtml(g.app_id, g.name)}
          ${g.task ? `<span class="tag play">${g.task.unlimited ? t('任务') : `${t('任务')} ${fmtDur(g.task.target_seconds)}`}</span>` : ''}${orig.has(g.app_id) ? '' : `<span class="tag">${t('新')}</span>`}
          <button class="x" data-rm="${g.app_id}" aria-label="${t('移除')}" title="${t('移除')}">×</button></span>`).join('')
        : `<p class="muted small">${t('还没有游戏。')}</p>`;
    };
    const diff = () => ({
      add: games.filter((g) => !d.games.some((x) => x.app_id === g.app_id)),
      remove: d.games.filter((g) => !games.some((x) => x.app_id === g.app_id)),
    });
    const build = (confirmIds) => {
      const { add, remove } = diff();
      const body = { connection_id: connectionId, bot: botName, add_games: add.map((g) => String(g.app_id)),
        remove_games: remove.map((g) => g.app_id), confirm_stop_task_ids: confirmIds };
      const st = Number($('#so', m.el).value);
      if (st !== d.online_status) body.online_status = { value: st, base: d.online_status };
      const ci = $('#si', m.el).value.trim();
      if (ci !== d.custom_idle) body.custom_idle = { value: ci, base: d.custom_idle };
      const cf = $('#sf', m.el).value.trim();
      if (cf !== d.custom_farming) body.custom_farming = { value: cf, base: d.custom_farming };
      return body;
    };
    const taskList = (tasks) => `<ul>${tasks.map((x) => `<li>${gameHtml(x.app_id, x.app_name || x.name)}</li>`).join('')}</ul>`;
    async function save(close) {
      let body = build([]);
      if (!body.add_games.length && !body.remove_games.length && !body.online_status && !body.custom_idle && !body.custom_farming) {
        toast(t('没有需要保存的修改。'));
        close(false);
        return;
      }
      const local = diff().remove.filter((g) => g.task);
      if (local.length) {
        if (!await confirmBox(t('同时停止时长任务'), `<p>${t('这些游戏有进行中的时长任务，删除后任务会停止：')}</p>${taskList(local)}`, { confirm: t('删除并停止'), danger: true })) return;
        body = build(local.map((g) => g.task.id));
      }
      let r;
      for (let attempt = 0; attempt < 2 && !r; attempt++) {
        try {
          r = await api('POST', '/api/bots/settings', body);
        } catch (err) {
          if (!m.el.isConnected) return;
          if (err.code === 'confirm_required' && attempt === 0) {
            if (!await confirmBox(t('需要确认'), `<p>${esc(err.message)}</p>${taskList(err.tasks || [])}`, { confirm: t('删除并停止'), danger: true })) return;
            body = build((err.tasks || []).map((x) => x.id));
            continue;
          }
          if (err.code === 'settings_conflict' && err.settings) {
            const { add, remove } = diff();
            d = err.settings;
            const removedIds = new Set(remove.map((g) => g.app_id));
            games = d.games.filter((g) => !removedIds.has(g.app_id)).map((g) => ({ ...g }));
            for (const g of add) if (!games.some((x) => x.app_id === g.app_id)) games.push(g);
            fill();
            draw();
          }
          showError(err);
          return;
        }
      }
      if (!r) return;
      if (r.pending) toast(r.message, 'info', 10000);
      else if (!r.changed) toast(r.message || t('没有需要保存的修改。'));
      else toast(r.refresh_error || r.message || t('已保存到 ASF 配置。'), 'ok', 6000);
      close(true);
    }
    m.el.addEventListener('click', async (e) => {
      const rn = e.target.closest('[data-rename]');
      if (rn) {
        const name = $('#sr', m.el).value.trim();
        if (name === botName) return;
        if (!/^[A-Za-z0-9_-]{1,32}$/.test(name) || name.toLowerCase() === 'asf') { toast(t('字母、数字、下划线或短横线。'), 'error'); return; }
        if (!await confirmBox(t('改名'), `<p>${t('把 %s 改名为 %s？', `<strong>${esc(botName)}</strong>`, `<strong>${esc(name)}</strong>`)}</p>
          <p class="muted">${t('会在 ASF 里直接改名，Bot 会断开几秒。分配、任务和跳过列表都会保留。')}</p>`, { confirm: t('改名') })) return;
        await busy(rn, async () => {
          try {
            const r = await api('POST', '/api/bots/rename', { connection_id: connectionId, bot: botName, new_name: name });
            toast(r.message || t('已改名为 %s。', r.bot), r.message ? 'info' : 'ok', r.message ? 9000 : 4500);
            m.close(true);
          } catch (err) { showError(err); }
        });
        return;
      }
      const rm = e.target.closest('[data-rm]');
      if (rm) { games = games.filter((g) => g.app_id !== Number(rm.dataset.rm)); draw(); return; }
      if (!e.target.closest('[data-add]')) return;
      const { ids, bad } = parseMany($('#sa', m.el).value);
      const h = $('#sah', m.el);
      if (bad.length) { h.className = 'help err'; h.textContent = t('无法识别：%s', bad.slice(0, 3).join(sep())); return; }
      const fresh = ids.filter((id) => !games.some((g) => g.app_id === id));
      for (const id of fresh) games.push({ app_id: id, name: null, task: null });
      $('#sa', m.el).value = '';
      h.className = 'help';
      h.textContent = t(TASK_HINT);
      draw();
      for (const id of fresh.slice(0, 10)) {
        try {
          const r = await api('GET', `/api/apps/resolve?q=${id}`);
          const g = games.find((x) => x.app_id === id);
          if (g && r.name) { g.name = r.name; draw(); }
        } catch (err) { /* name is optional */ }
      }
    });
    $('#si', m.el).addEventListener('input', draw);
    fill();
    draw();
    return (await m.done) === true;
  }

  const CODE_INPUTS = ['steam_guard', 'two_factor', 'device_confirmation'];

  async function openLoginDialog(connectionId, botName, { mode = 'password', required = null, started = false, result = null } = {}) {
    const ref = { connection_id: connectionId, bot: botName };
    const m = openModal({
      title: t('登录 Steam：%s', botName),
      body: `<div class="lang login-switch" role="group" aria-label="${t('登录方式')}"><button type="button" data-mode="password">${t('密码和验证码')}</button><button type="button" data-mode="qr">${t('扫码')}</button></div>
        <div id="lbox" aria-live="polite"></div>`,
      actions: [{ label: t('关闭'), value: null }, { label: t('提交'), kind: 'primary', onClick: (btn) => submit(btn) }],
    });
    const box = $('#lbox', m.el);
    const submitBtn = $('.modal-foot .primary', m.el);
    let run = 0; // switching modes makes older polls stop
    const alive = (id) => id === run && m.el.isConnected;
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    const status = () => api('GET', `/api/bots/qr?connection_id=${connectionId}&bot=${encodeURIComponent(botName)}`);
    const loading = (text) => { submitBtn.hidden = true; box.innerHTML = `<div class="loading"><span class="spinner"></span>${text}</div>`; };
    const problem = (html, retry) => {
      submitBtn.hidden = true;
      box.innerHTML = `<div class="note warn">${html}</div>${retry ? `<div class="btn-row"><button class="btn sm" data-again>${t('重试')}</button></div>` : ''}`;
    };
    const success = () => { toast(t('「%s」登录成功。', botName), 'ok'); m.close(true); };

    function codeForm(req, error) {
      const mail = req === 'steam_guard';
      submitBtn.hidden = false;
      box.innerHTML = `<form class="form" id="lform">${error ? `<div class="note err">${esc(error)}</div>` : ''}
        <div class="field"><label for="ck">${t('验证码类型')}</label><select id="ck">
          <option value="two_factor" ${mail ? '' : 'selected'}>${t('手机令牌（Steam App 里的 5 位码）')}</option>
          <option value="steam_guard" ${mail ? 'selected' : ''}>${t('邮箱验证码（Steam 发到邮箱的 5 位码）')}</option></select></div>
        <div class="field"><label for="cv">${t('验证码')}</label><input id="cv" type="text" maxlength="5" autocomplete="one-time-code" autocapitalize="characters" placeholder="${t('5 位字母或数字')}">
          <div class="help">${mail ? t('验证码已发到这个 Steam 账号的邮箱，没看到的话也看看垃圾邮件。') : t('令牌码约 30 秒变一次，请输入最新的。')}</div></div>
        <div><button type="button" class="btn sm ghost" data-again>${t('重新开始登录')}</button></div></form>`;
      $('#lform', box).addEventListener('submit', (e) => { e.preventDefault(); submitBtn.click(); });
      $('#cv', box).focus();
    }
    function accountForm(message, bad, login = '') {
      submitBtn.hidden = false;
      box.innerHTML = `<form class="form" id="lform"><div class="note ${bad ? 'err' : 'warn'}">${esc(message)}</div>
        <div class="field"><label for="al">${t('Steam 账号名')}</label><input id="al" type="text" maxlength="64" autocomplete="off" autocapitalize="none" spellcheck="false" value="${esc(login)}">
          <div class="help">${t('登录 Steam 用的账号名，不是昵称或邮箱。')}</div></div>
        <div class="field"><label for="ap">${t('Steam 密码')}</label><input id="ap" type="password" maxlength="256" autocomplete="new-password">
          <div class="help">${t('会保存在 ASF 的 Bot 配置里（ASF 管理员能看到），本面板不保存。')}</div></div></form>`;
      $('#lform', box).addEventListener('submit', (e) => { e.preventDefault(); submitBtn.click(); });
      // without a visible submit button, Enter needs a hand when there are two fields
      $('#lform', box).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitBtn.click(); } });
      $(login ? '#ap' : '#al', box).focus();
    }
    function afterPassword(r, login) {
      const missing = r.required_input === 'login' || r.required_input === 'password';
      if (r.online) success();
      else if (CODE_INPUTS.includes(r.required_input)) codeForm(r.required_input);
      else if ((missing || r.rejected) && r.can_edit) accountForm(missing ? t('这个 Bot 没有保存账号密码，请填写，或改用扫码登录。') : t('Steam 没有接受这次登录，多半是账号名或密码不对，请重新填写。'), !missing, login);
      else if (missing) problem(t('这个 Bot 没有保存账号密码，请改用扫码登录。'), false);
      else if (r.rejected) problem(t('Steam 没有接受这个 Bot 的账号名或密码，请联系管理员修改，或改用扫码登录。'), false);
      else problem(t('没能登录。Steam 可能暂时限制了登录，请过几分钟再试。'), true);
    }
    async function password(fresh, account) {
      const id = ++run;
      if (!fresh && result) { afterPassword(result); return; }
      if (!fresh && CODE_INPUTS.includes(required)) { codeForm(required); return; }
      loading(t('正在用密码登录 Steam…'));
      try {
        const r = await api('POST', '/api/bots/password-start', { ...ref, ...account });
        if (alive(id)) afterPassword(r, account && account.steam_login);
      } catch (err) { if (alive(id)) problem(esc(errText(err)), true); }
    }
    async function submit(btn) {
      if ($('#al', box)) {
        const account = { steam_login: $('#al', box).value.trim(), steam_password: $('#ap', box).value };
        if (!account.steam_login || !account.steam_password) { toast(t('请填写 Steam 账号名和密码。'), 'error'); return; }
        await password(true, account);
        return;
      }
      const kind = $('#ck', box).value, code = $('#cv', box).value.trim();
      if (!/^[A-Za-z0-9]{5}$/.test(code)) { toast(t('验证码应为 5 位字母或数字。'), 'error'); return; }
      const id = ++run;
      await busy(btn, async () => {
        try { await api('POST', '/api/bots/code', { ...ref, kind, code }); } catch (err) { showError(err); return; }
        loading(t('正在登录，请稍等…'));
        for (let i = 0; i < 20; i++) {
          await pause(2000);
          if (!alive(id)) return;
          let s;
          try { s = await status(); } catch (err) { continue; }
          if (!alive(id)) return;
          if (s.online) { success(); return; }
          if (i >= 2 && !s.keep_running) {
            codeForm(CODE_INPUTS.includes(s.required_input) ? s.required_input : kind, t('没有登录成功，验证码可能不对或已过期，请输入最新的码。'));
            return;
          }
        }
        problem(t('Steam 还没有回应，可以过一会儿刷新页面看看。'), true);
      });
    }
    async function qr(already) {
      const id = ++run;
      loading(t('正在生成二维码…'));
      if (!already) {
        try { await api('POST', '/api/bots/qr-start', ref); } catch (err) { if (alive(id)) problem(esc(errText(err)), false); return; }
      }
      const began = Date.now();
      let shown = '';
      while (alive(id) && Date.now() - began < 5 * 60000) {
        await pause(shown ? 3000 : 1500);
        if (!alive(id)) return;
        let s;
        try { s = await status(); } catch (err) { continue; }
        if (!alive(id)) return;
        if (s.online) { success(); return; }
        if (s.qr && s.qr !== shown) {
          shown = s.qr;
          box.innerHTML = `<img class="qr" src="${s.qr}" alt="QR">
            <p class="muted small center">${t('打开手机 Steam App → 右下角“Steam 令牌” → “扫描二维码”。二维码会定期更新，页面会自动刷新。')}</p>`;
        } else if (!shown && Date.now() - began > 30000) {
          problem(t('ASF 没有给出二维码。可以重试，或改用密码和验证码登录。'), true);
          return;
        }
      }
      if (alive(id)) problem(t('二维码已过期。'), true);
    }
    function show(next, opts = {}) {
      mode = next;
      $$('[data-mode]', m.el).forEach((x) => { const on = x.dataset.mode === mode; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
      if (mode === 'qr') qr(opts.already); else password(opts.fresh);
    }
    m.el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mode]');
      if (b) { if (b.dataset.mode !== mode) show(b.dataset.mode, { fresh: true }); return; }
      if (e.target.closest('[data-again]')) show(mode, { fresh: true });
    });
    show(mode, { already: started });
    return m.done;
  }

  async function openNewBotDialog(assignUsers) {
    const view = S.page;
    let info;
    try { info = await api('GET', '/api/bots/mine'); } catch (err) { showError(err); return null; }
    if (view !== S.page) return null;
    if (!info.hosts.length) { toast(S.me.is_admin ? t('请先在“ASF 连接”中添加并启用你的 ASF。') : t('管理员还没有开放新建 Bot。'), 'error'); return null; }
    const left = info.quota < 0 ? null : info.quota - info.used;
    if (left !== null && left <= 0 && info.pending.length) { toast(t('「%s」还在确认是否创建成功，请过一两分钟再试。', info.pending.join(sep())), 'error'); return null; }
    if (left !== null && left <= 0) { toast(t('你的新建额度（%d 个）已经用完。', info.quota), 'error'); return null; }
    const m = openModal({
      title: t('新建 Bot'),
      body: `<div class="form">
        ${info.hosts.length > 1 ? `<div class="field"><label for="nc">${t('添加到')}</label><select id="nc">${info.hosts.map((h) => `<option value="${h.connection_id}">${esc(h.name)}</option>`).join('')}</select></div>`
          : `<input type="hidden" id="nc" value="${info.hosts[0].connection_id}">`}
        <div class="field"><label for="nn">${t('Bot 名称')}</label><input id="nn" type="text" maxlength="32" autocomplete="off" placeholder="mybot">
          <div class="help">${t('给这个账号取个好认的名字，例如 mybot。可用英文字母、数字、下划线和短横线。')}</div></div>
        <div class="field"><label>${t('登录方式')}</label><div class="seg">
          <label class="check"><input type="radio" name="nm" value="password" checked> ${t('账号密码')}</label>
          <label class="check"><input type="radio" name="nm" value="qr"> ${t('扫码（不用填密码）')}</label></div>
          <div class="help" id="nmh"></div></div>
        <div class="field"><label for="nl">${t('Steam 账号名')}</label><input id="nl" type="text" maxlength="64" autocomplete="off">
          <div class="help" id="nlh"></div></div>
        <div class="field" id="npf"><label for="np">${t('Steam 密码')}</label><input id="np" type="password" maxlength="256" autocomplete="new-password">
          <div class="help">${t('会保存在 ASF 的 Bot 配置里（ASF 管理员能看到），本面板不保存。')}</div></div>
        ${assignUsers ? `<div class="field"><label for="na">${t('分配给')}</label><select id="na"><option value="">${t('不分配（我自己管理）')}</option>
          ${assignUsers.filter((u) => u.is_active).map((u) => `<option value="${u.id}">${esc(u.username)}</option>`).join('')}</select></div>` : ''}
        ${left !== null ? `<p class="muted small">${t('你还可以新建 %d 个 Bot。', left)}</p>` : ''}</div>`,
      actions: [{ label: t('取消'), value: null }, {
        label: t('创建并登录'), kind: 'primary', onClick: (btn, close) => busy(btn, async () => {
          const method = ($('input[name=nm]:checked', m.el) || {}).value;
          const body = { connection_id: Number($('#nc', m.el).value), name: $('#nn', m.el).value.trim(), method,
            steam_login: $('#nl', m.el).value.trim(), steam_password: method === 'password' ? $('#np', m.el).value : '',
            assign_to: $('#na', m.el) && $('#na', m.el).value ? Number($('#na', m.el).value) : null };
          if (!body.name) { toast(t('请填写 Bot 名称。'), 'error'); return; }
          if (method === 'password' && (!body.steam_login || !body.steam_password)) { toast(t('请填写 Steam 账号名和密码。'), 'error'); return; }
          try { close(await api('POST', '/api/bots', body)); } catch (err) {
            showError(err);
            if (err.code === 'pending') { close(null); if (view === S.page) view.refresh?.(); }
          }
        }),
      }],
    });
    $('#nn', m.el).focus();
    const hostOf = () => info.hosts.find((h) => h.connection_id === Number($('#nc', m.el).value)) || info.hosts[0];
    const sync = () => {
      const qrOk = hostOf().qr_supported;
      const qrRadio = $('input[value=qr]', m.el);
      qrRadio.disabled = !qrOk;
      if (!qrOk && qrRadio.checked) $('input[value=password]', m.el).checked = true;
      const method = $('input[name=nm]:checked', m.el).value;
      $('#nmh', m.el).textContent = qrOk ? '' : t('这个 ASF 开启了 Headless，不支持扫码，只能用账号密码。');
      $('#npf', m.el).hidden = method !== 'password';
      $('#nlh', m.el).textContent = method === 'qr' ? t('可不填；填了的话，扫码的账号必须是它。') : t('登录 Steam 用的账号名，不是昵称或邮箱。');
    };
    m.el.addEventListener('change', sync);
    sync();
    const r = await m.done;
    if (!r || view !== S.page) return null;
    if (r.login_error || !r.loaded) {
      const message = r.login_error
        ? t('Bot「%s」已创建，但还没登录成功。', esc(r.bot)) + ' ' + esc(errText(r.login_error))
        : t('Bot「%s」的配置已写入 ASF，但 ASF 没有自动加载它。可能是 ASF 以 --no-config-watch 启动，请让管理员重启 ASF。', esc(r.bot));
      const next = await openModal({ title: t('已写入 ASF'), body: `<div class="note warn">${message}</div>`,
        actions: [{ label: t('关闭'), value: null }, { label: t('继续登录'), kind: 'primary', value: true }] }).done;
      if (next) await openLoginDialog(r.connection_id, r.bot, { mode: r.method });
    } else if (r.method === 'qr') {
      await openLoginDialog(r.connection_id, r.bot, { mode: 'qr', started: true });
    } else if (r.needs_input) {
      toast(CODE_INPUTS.includes(r.required_input) ? t('Bot「%s」已创建，Steam 需要验证码。', r.bot) : t('Bot「%s」已创建，但还没登录成功。', r.bot), 'ok', 6000);
      await openLoginDialog(r.connection_id, r.bot, { result: { ...r, can_edit: true } });
    } else {
      toast(`${r.online ? t('Bot「%s」已创建并已登录。', r.bot) : t('Bot「%s」已创建，正在登录。', r.bot)} ${(r.warnings || []).join(' ')}`, 'ok', 6000);
    }
    return r;
  }

  const helpBox = (items) => `<details class="note help-box"><summary>${t('这些按钮是做什么的？')}</summary><dl class="kv">${items.map(([k, v]) =>
    `<dt>${t(k)}</dt><dd>${t(v)}</dd>`).join('')}</dl></details>`;
  const HELP = {
    farming: [
      ['启动挂卡', '让 ASF 自动挂还有卡牌可掉的游戏，掉完自动换下一个。'],
      ['停止挂卡', '停止自动挂卡，直到你再点“启动挂卡”。ASF 重启后会按 Bot 自己的配置重新开始。'],
      ['暂停一段时间', '暂停若干分钟，到时 ASF 自动继续挂卡。'],
      ['跳过列表', '列表里的游戏不参与卡牌挂机；不影响游戏时长任务。'],
      ['启动 Bot / 停止 Bot', '让这个 Steam 账号在 ASF 里上线 / 下线。下线后什么都不会挂。'],
      ['登录 Steam', 'Bot 掉线或要重新登录时用。可以用密码和验证码，也可以随时切换成手机扫码。'],
      ['删除 Bot', '从 ASF 中彻底删除这个 Bot（只有创建者或管理员能删）。'],
      ['挂卡和挂时长的顺序', 'ASF 先挂卡，卡挂完后才挂时长游戏。想先挂时长，点“停止挂卡”。'],
      ['勾选框', '勾选多个 Bot 后，可以一起启动或停止挂卡。'],
    ],
    playtime: [
      ['预览任务', '检查游戏、账号和目标时长。确认后才会创建任务。'],
      ['管理', '直接增删这个 Bot 挂时长的游戏，设置在线状态和好友看到的自定义文字（都保存在 ASF 配置里）。'],
      ['新建 Bot', '在 ASF 里添加一个 Steam 账号，可以扫码或用账号密码登录（需要管理员给你额度）。'],
      ['停止', '结束这个任务。停止后不能继续，需要的话重新建一个。'],
      ['停止所选', '勾选多个任务后一次停止。'],
      ['搜索', '按游戏名、App ID、Bot 名或备注筛选“现在在挂”和任务列表。'],
    ],
    connections: [
      ['重新测试', '重新连接 ASF 并刷新 Bot 列表。在 ASF 里新增或删除了 Bot 后点它。'],
      ['编辑', '修改名称、地址或 IPC 密码（留空的项不修改）。'],
      ['断开', '暂时停用这个连接。进行中的时长任务会停止，之后可以“重新启用”。'],
      ['删除', '永久删除这个连接和它的任务记录，不影响 ASF 本身。'],
    ],
  };

  function taskRow(x, selected, grouped) {
    const active = activity(x);
    const waiting = x.status === 'running' && (x.timing === 'pending' || x.timing === 'paused');
    const pct = Math.min(1, x.progress || 0);
    const timing = x.timing_text ? `<div class="sub">${esc(x.timing_text)}</div>` : '';
    const end = x.stop_reason_text ? `<div class="sub">${esc(x.stop_reason_text)}${x.finished_at ? ` ${fmtTime(x.finished_at)}` : ''}</div>` : '';
    const err = x.last_error ? `<div class="err-line ${active ? 'warn' : ''}">${esc(x.last_error)}</div>` : '';
    const note = x.note ? `<div class="sub">${t('备注：%s', esc(x.note))}</div>` : '';
    const check = `<div>${active ? `<input type="checkbox" aria-label="${t('选择任务')}" data-sel="${x.id}" ${selected ? 'checked' : ''}>` : ''}</div>`;
    return `<div class="row">${check}
      <div class="game-cell">${cover(x.app_id, x.app_name)}<div><div class="title">${tickerName(x.app_id, x.app_name)}</div>
        <div class="sub">${meta(!grouped && esc(x.bot), !grouped && S.manyConns && esc(x.connection.name), x.app_name && `App ${x.app_id}`, x.owner && esc(t('%s 的任务', x.owner)))}</div>${note}</div></div>
      <div>${waiting ? badge('warn', t('等待计时')) : badge(TASK_KIND[x.status] || 'muted', x.status_text)}${timing}${end}</div>
      <div>${x.unlimited
        ? `<div class="time">${fmtDur(x.elapsed_seconds)}</div><div class="sub">${t('一直挂，直到手动停止')}</div>`
        : `<div class="time">${fmtDur(x.elapsed_seconds)}</div>
        <progress aria-label="${esc(x.app_name || x.app_id)}" max="1" value="${pct}"></progress>
        <div class="sub">${meta(t('目标 %s', fmtDur(x.target_seconds)), active && t('剩余 %s', fmtDur(x.remaining_seconds)))}</div>`}</div>
      <div>${active ? `<button class="btn sm danger" aria-label="${esc(t('停止任务'))} ${esc(x.app_name || x.app_id)}" data-act="stop" data-id="${x.id}">${t('停止')}</button>`
        : !x.owner ? `<a class="btn sm" href="${startLink(x.connection.id, x.bot)}&app=${x.app_id}&min=${Math.round((x.target_seconds || 0) / 60)}">${t('再挂一次')}</a>` : ''}</div>${err}</div>`;
  }

  async function stopTasks(btn, ts) {
    if (!ts.length) return false;
    const ok = await confirmBox(ts.length > 1 ? t('停止 %d 个任务', ts.length) : t('停止任务'), `<ul>${ts.map((x) =>
      `<li>${gameHtml(x.app_id, x.app_name)}${meta(esc(x.bot), S.manyConns && esc(x.connection.name), t('已挂 %s', fmtDur(x.elapsed_seconds)))}</li>`).join('')}</ul>
      <p class="muted">${t('已挂的时长会保留在记录里。若之前暂停了挂卡，可在“卡牌挂机”里重新启动。')}</p>`,
    { confirm: t('停止'), danger: true });
    if (!ok) return false;
    await busy(btn, async () => {
      try {
        const r = await api('POST', '/api/playtime/tasks/stop', { ids: ts.map((x) => x.id) });
        if (r.results.some((x) => !x.ok)) openModal({ title: t('停止结果'), body: resultsHtml(r.results) }); else toast(t('已停止。'), 'ok');
      } catch (err) { showError(err); }
    });
    return true;
  }

  const Farming = {
    sel: new Set(),
    data: null,
    async render(root) {
      this.root = root;
      root.innerHTML = `${head(t('卡牌挂机'), t('ASF 会自动“玩”还有集换式卡牌可掉落的游戏，直到卡牌掉完。'), `<div class="btn-row"><div id="newbotbtn"></div><button class="btn sm" id="reload">${t('刷新')}</button></div>`)}
        <div id="list"><div class="boot">${t('正在从 ASF 读取状态…')}</div></div><div id="batch"></div>
        ${helpBox(HELP.farming)}`;
      renderNewBotButton(this);
      $('#reload').addEventListener('click', (e) => busy(e.target, () => this.refresh(false, true)));
      root.addEventListener('click', (e) => this.onClick(e));
      root.addEventListener('change', (e) => {
        const cb = e.target.closest('[data-sel]');
        if (!cb) return;
        if (cb.checked) this.sel.add(cb.dataset.sel); else this.sel.delete(cb.dataset.sel);
        this.renderBatch();
      });
      await this.refresh();
    },
    async refresh(auto, force) {
      const list = $('#list', this.root);
      await refreshView(this, list, () => api('GET', `/api/farming${force ? '?refresh=1' : ''}`), (d) => {
        this.data = d.connections;
        const valid = new Set(this.data.flatMap((c) => c.bots.map((b) => `${c.connection.id}|${b.name}`)));
        for (const k of [...this.sel]) if (!valid.has(k)) this.sel.delete(k);
        list.innerHTML = this.view();
        this.renderBatch();
      });
    },
    find(key) {
      const [cid, name] = [Number(key.split('|')[0]), key.slice(key.indexOf('|') + 1)];
      const c = this.data.find((x) => x.connection.id === cid);
      return c ? { conn: c.connection, bot: c.bots.find((b) => b.name === name) } : {};
    },
    view() {
      if (!this.data.length) return noTargetsHtml();
      return this.data.map((c) => {
        const h = `<div class="panel-head"><h2>${esc(c.connection.name)}</h2>
          ${c.bots.length > 1 ? `<button class="btn sm" data-act="skip" data-cid="${c.connection.id}">${t('这里全部 Bot 的跳过列表')}</button>` : ''}</div>`;
        if (c.error) return `<section class="panel">${h}<div class="note err">${esc(errText(c.error))}</div>
          ${c.connection.owned && S.features.user_connections ? `<a class="btn" href="#/connections">${t('检查 ASF 连接')}</a>` : ''}</section>`;
        if (!c.bots.length) return `<section class="panel">${h}<p class="muted">${t('暂时没有可用的 Bot。')}</p>
          <a class="btn" href="#/">${t('查看下一步')}</a></section>`;
        const missing = c.missing_bots && c.missing_bots.length
          ? `<div class="note warn">${t('ASF 未返回这些 Bot：%s。', esc(c.missing_bots.join(sep())))}${c.connection.owned ? t('请到“ASF 连接”重新测试以刷新列表。') : t('请联系管理员。')}</div>` : '';
        const own = c.bots.filter(isMine), friends = c.bots.filter((b) => !isMine(b));
        const grid = (list) => (list.length ? `<div class="bot-grid ${list.length > 1 ? 'two' : ''}">${list.map((b) => this.botCard(c.connection, b)).join('')}</div>` : '');
        return `<section class="panel">${h}${missing}${grid(own)}${friendsFold(`friends|${c.connection.id}`, friends.length, grid(friends), !own.length)}</section>`;
      }).join('');
    },
    botCard(conn, b) {
      const key = `${conn.id}|${b.name}`;
      const f = b.farming;
      const k = esc(key);
      const cur = f.current_games.length
        ? f.current_games.map((g) => `${gameName(g.app_id, g.name)}${g.cards_remaining != null ? ` <span class="muted">${t('剩 %d 张卡', g.cards_remaining)}</span>` : ''}`).join('<br>') : '';
      const btns = [], more = [];
      if (b.playtime.managed) {
        btns.push(b.playtime.resume_after
          ? `<button class="btn sm" data-act="farm_stop" data-key="${k}">${t('改为：结束后不挂卡')}</button>`
          : `<button class="btn sm" data-act="farm_start" data-key="${k}">${t('改为：结束后继续挂卡')}</button>`);
      } else if (b.online) {
        if (f.paused) btns.push(`<button class="btn sm primary" data-act="farm_start" data-key="${k}">${t('启动挂卡')}</button>`);
        else {
          btns.push(`<button class="btn sm" data-act="farm_stop" data-key="${k}">${t('停止挂卡')}</button>`);
          btns.push(`<button class="btn sm" data-act="farm_pause_temp" data-key="${k}">${t('暂停一段时间')}</button>`);
        }
      }
      more.push(`<button class="btn sm" data-act="skip" data-cid="${conn.id}" data-bot="${esc(b.name)}">${t('跳过列表')}${b.skip.count ? `（${b.skip.count}）` : ''}</button>`);
      if (b.online || b.keep_running) more.push(`<button class="btn sm" data-act="idleedit" data-cid="${conn.id}" data-bot="${esc(b.name)}">${t('管理挂时长')}</button>`);
      if (b.needs_input || !b.online) {
        btns.push(`<button class="btn sm primary" data-act="login" data-key="${k}">${t('登录 Steam')}</button>`);
      }
      if (!b.online && !b.keep_running) btns.push(`<button class="btn sm" data-act="bot_start" data-key="${k}">${t('启动 Bot')}</button>`);
      if ((b.online || b.keep_running) && !b.playtime.managed) more.push(`<button class="btn sm ghost danger" data-act="bot_stop" data-key="${k}">${t('停止 Bot')}</button>`);
      if (b.deletable) more.push(`<button class="btn sm ghost danger" data-act="delbot" data-key="${k}">${t('删除 Bot')}</button>`);
      const pt = b.playtime.managed
        ? `<div class="note">${t('有 %d 个游戏时长任务正在使用这个 Bot，挂卡已暂停。', b.playtime.playtime_tasks)}${b.playtime.resume_after ? t('任务全部结束后会继续挂卡。') : t('任务全部结束后不会挂卡。')}</div>` : '';
      const facts = [];
      if (cur) facts.push([t('当前挂卡'), cur]);
      if (f.games_to_farm_count) facts.push([t('待挂卡'), `${drops(f.cards_remaining_total)}${t('%d 个游戏', f.games_to_farm_count)}${f.cards_remaining_total != null ? t('，剩余 %d 张卡', f.cards_remaining_total) : ''}`]);
      if (f.time_remaining_seconds) facts.push([t('预计剩余'), `${fmtDur(f.time_remaining_seconds)} <span class="muted small">${t('（ASF 估算）')}</span>`]);
      if (b.idle_games?.length) facts.push([t('挂时长'), gameList(b.idle_games, `idle|${key}`)]);
      return `<article class="bot">
        <header><label class="check"><input type="checkbox" data-sel="${k}" ${this.sel.has(key) ? 'checked' : ''} aria-label="${esc(b.name)}">
          <span><span class="name">${esc(b.name)}${assignedTag(b.assigned_to)}</span>${b.nickname ? `<span class="muted small conn">${esc(b.nickname)}</span>` : ''}</span></label>
          </header>
        <div class="bot-info">${badge(FARM_KIND[b.state] || 'muted', !b.online && b.keep_running && !b.needs_input ? t('正在连接') : b.state_text)}
        ${facts.length ? `<dl>${facts.map(([k2, v]) => `<dt>${k2}</dt><dd>${v}</dd>`).join('')}</dl>` : ''}
        ${b.needs_input ? `<div class="note warn">${t('这个 Bot 需要重新登录，请点“登录 Steam”。')}</div>` : ''}${pt}</div>
        <footer>${btns.join('')}
        <details class="advanced" data-key="farm|${k}" ${openLists.has(`farm|${key}`) ? 'open' : ''}><summary>${t('更多操作')}</summary>
          <div class="btn-row">${more.join('')}</div></details></footer></article>`;
    },
    renderBatch() {
      const el = $('#batch', this.root);
      if (!this.sel.size) { el.innerHTML = ''; return; }
      el.innerHTML = `<div class="batchbar"><span class="grow">${t('已选择 %d 个 Bot', this.sel.size)}</span>
        <button class="btn sm" data-act="batch" data-op="farm_start">${t('批量启动挂卡')}</button>
        <button class="btn sm" data-act="batch" data-op="farm_stop">${t('批量停止挂卡')}</button>
        <button class="btn sm" data-act="clear">${t('取消选择')}</button></div>`;
    },
    async onClick(e) {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'idleedit') return;
      if (act === 'newbot') {
        if (await openNewBotDialog(null) && S.page === this) {
          renderNewBotButton(this);
          await this.refresh(false, true);
        }
        return;
      }
      if (act === 'clear') { this.sel.clear(); $$('[data-sel]', this.root).forEach((x) => { x.checked = false; }); this.renderBatch(); return; }
      if (act === 'skip') { await openSkip(Number(b.dataset.cid), b.dataset.bot || null); this.refresh(); return; }
      if (act === 'batch') { await this.batch(b, b.dataset.op); return; }
      const { conn, bot } = this.find(b.dataset.key);
      if (!bot) return;
      if (act === 'login') { await openLoginDialog(conn.id, bot.name, { required: bot.required_input }); await this.refresh(false, true); return; }
      if (act === 'delbot') {
        if (!await confirmBox(t('删除 Bot'), `<p>${t('从 ASF 中彻底删除 Bot「%s」？', esc(bot.name))}</p><ul><li>${t('ASF 里它的配置会被删除，Steam 账号会退出 ASF。')}</li>
          <li>${t('它上面进行中的游戏时长任务会停止。')}</li><li>${t('删除后可以重新新建。')}</li></ul>`, { confirm: t('删除'), danger: true })) return;
        await busy(b, async () => {
          try { await api('POST', '/api/bots/delete', { connection_id: conn.id, bot: bot.name }); toast(t('已删除。'), 'ok'); } catch (err) { showError(err); }
        });
        await this.refresh(false, true);
        return;
      }
      await this.single(b, act, conn, bot);
    },
    async single(btn, act, conn, bot) {
      const who = `<strong>${esc(conn.name)} / ${esc(bot.name)}</strong>`;
      let ok = false, minutes = null;
      if (act === 'farm_start') {
        if (bot.playtime.managed) ok = true;
        else {
          let skipText = '';
          try {
            const s = await api('GET', `/api/farming/skip?connection_id=${conn.id}&bot=${encodeURIComponent(bot.name)}`);
            const apps = s.bots[0] ? s.bots[0].apps : [];
            skipText = apps.length
              ? t('跳过 %d 个游戏：%s', apps.length, apps.slice(0, 8).map((a) => gameHtml(a.app_id, a.name)).join(sep()) + (apps.length > 8 ? ' …' : ''))
              : t('不跳过任何游戏');
          } catch (err) { skipText = t('（未能读取跳过列表）'); }
          if (this !== S.page) return;
          ok = await confirmBox(t('启动挂卡'), `<p>${t('为 %s 启动经典卡牌挂机。', who)}</p><p class="muted">${skipText}</p>
            <p class="muted">${t('ASF 会依次挂有剩余卡牌的游戏，并自动处理掉卡。')}</p>`, { confirm: t('启动挂卡') });
        }
      } else if (act === 'farm_stop') {
        ok = bot.playtime.managed || await confirmBox(t('停止挂卡'), `<p>${t('停止 %s 的经典卡牌挂机？', who)}</p>
          <p class="muted">${t('在 ASF 下次重启前不会自动恢复，你可以随时在这里重新启动。')}</p>`, { confirm: t('停止挂卡'), danger: true });
      } else if (act === 'farm_pause_temp') {
        const m = openModal({
          title: t('暂停一段时间'),
          body: `<p>${t('暂停 %s 的挂卡，到时由 ASF 自动继续。', who)}</p>
            <div class="field"><label for="pm">${t('暂停分钟数')}</label><input id="pm" type="number" min="1" max="1092" value="60">
            <div class="help">${t('1–1092 分钟。注意：Bot 断线重连或有新的游戏事件时，ASF 也可能提前继续挂卡。')}</div></div>`,
          actions: [{ label: t('取消'), value: null }, { label: t('暂停'), kind: 'primary', onClick: (_, close) => close(Number($('#pm').value)) }],
        });
        minutes = await m.done;
        ok = !!minutes;
      } else if (act === 'bot_start') {
        ok = await confirmBox(t('启动 Bot'), `<p>${t('让 ASF 启动 %s 并登录 Steam？', who)}</p>
          <p class="muted">${t('如果 Steam 要求验证码，启动后点这个 Bot 的“登录 Steam”。')}</p>`, { confirm: t('启动 Bot') });
      } else if (act === 'bot_stop') {
        ok = await confirmBox(t('停止 Bot'), `<p>${t('停止 %s？', who)}</p><p class="muted">${t('该 Steam 账号会从 ASF 登出，挂卡也会停止。')}</p>`,
          { confirm: t('停止 Bot'), danger: true });
      }
      if (!ok) return;
      await busy(btn, async () => {
        try {
          const r = await api('POST', '/api/farming/actions', { action: act, minutes, items: [{ connection_id: conn.id, bot: bot.name }] });
          const x = r.results[0];
          toast(x.message + (x.hint ? ' ' + x.hint : ''), x.ok ? 'ok' : 'error', 6000);
        } catch (err) { showError(err); }
      });
      await this.refresh(false, true);
    },
    async batch(btn, op) {
      const items = [...this.sel].map((k) => this.find(k)).filter((x) => x.bot);
      const verb = op === 'farm_start' ? t('启动挂卡') : t('停止挂卡');
      const list = items.map(({ conn, bot }) => `<li>${esc(conn.name)} / <strong>${esc(bot.name)}</strong>
        <span class="muted">${esc(bot.state_text)}${op === 'farm_start' ? ` ${bot.skip.count == null ? t('跳过列表未读取') : t('跳过 %d 个游戏', bot.skip.count)}` : ''}</span></li>`).join('');
      const ok = await confirmBox(`${verb}（${items.length}）`, `<ul>${list}</ul>
        <p class="muted">${t('正在执行游戏时长任务的 Bot 不会立即改变挂卡状态，只记录任务结束后的去向。')}</p>`,
        { confirm: `${verb}（${items.length}）`, danger: op === 'farm_stop' });
      if (!ok) return;
      await busy(btn, async () => {
        try {
          const r = await api('POST', '/api/farming/actions', { action: op, items: items.map(({ conn, bot }) => ({ connection_id: conn.id, bot: bot.name })) });
          openModal({ title: verb, body: resultsHtml(r.results) });
          this.sel.clear();
        } catch (err) { showError(err); }
      });
      await this.refresh(false, true);
    },
  };

  async function openSkip(connectionId, bot) {
    const m = openModal({ title: t('跳过列表'), wide: true, body: `<div class="boot">${t('正在从 ASF 读取…')}</div>` });
    const body = m.body;
    let data;
    const load = async () => {
      try { data = await api('GET', `/api/farming/skip?connection_id=${connectionId}${bot ? `&bot=${encodeURIComponent(bot)}` : ''}`); draw(); } catch (e) {
        body.innerHTML = `<div class="note err">${esc(errText(e))}</div>`;
      }
    };
    const union = () => {
      const map = new Map();
      for (const b of data.bots) for (const a of b.apps) {
        if (!map.has(a.app_id)) map.set(a.app_id, { ...a, bots: [] });
        map.get(a.app_id).bots.push(b.bot);
      }
      return [...map.values()].sort((x, y) => x.app_id - y.app_id);
    };
    const draw = () => {
      const n = data.bots.length;
      const scope = data.scope === 'bot'
        ? t('作用范围：%s 中的 Bot %s。', esc(data.connection.name), esc(bot))
        : t('作用范围：%s 中你可以操作的全部 %d 个 Bot。ASF 的跳过列表按 Bot 保存，这里会对每个 Bot 分别执行；之后新加入的 Bot 不会自动继承。', esc(data.connection.name), n);
      const errs = data.bots.filter((b) => b.error).map((b) => `<li>${esc(b.bot)}: ${esc(b.error)}</li>`).join('');
      const apps = union();
      body.innerHTML = `<div class="note">${scope} ${t('跳过的游戏不会参与经典卡牌挂机；仍然可以为它们创建游戏时长任务。')}</div>
        ${errs ? `<div class="note err">${t('部分 Bot 读取失败：')}<ul>${errs}</ul></div>` : ''}
        <h3>${t('当前跳过 %d 个游戏', apps.length)}</h3>
        ${apps.length ? `<div class="chips">${apps.map((a) => `<span class="chip">${gameHtml(a.app_id, a.name)}
          ${data.scope === 'connection' ? `<span class="muted small">${a.bots.length}/${n}</span>` : ''}
          <button class="x" data-rm="${a.app_id}" aria-label="${t('移除')}" title="${t('移除')}">×</button></span>`).join('')}</div>`
          : `<p class="muted">${t('目前没有跳过任何游戏。')}</p>`}
        <hr class="sep">
        <div class="field"><label for="sk">${t('添加要跳过的游戏')}</label>
          <textarea id="sk" placeholder="${t('App ID 或 Steam 商店链接，用逗号或换行分隔')}"></textarea>
          <div class="help" id="skh">${t('一次最多 50 个。')}</div></div>
        <div class="btn-row"><button class="btn primary" id="skadd">${t('添加到跳过列表')}</button></div>`;
      const ta = $('#sk', body);
      ta.addEventListener('input', () => {
        const { ids, bad } = parseMany(ta.value);
        const h = $('#skh', body);
        h.className = 'help' + (bad.length ? ' err' : ids.length ? ' ok' : '');
        h.textContent = bad.length ? t('无法识别：%s', bad.slice(0, 3).join(sep())) : ids.length ? t('识别到 %d 个 App ID：%s', ids.length, ids.slice(0, 10).join(', ')) : t('一次最多 50 个。');
      });
      $('#skadd', body).addEventListener('click', (e) => modify(e.target, 'add', parseMany(ta.value)));
      $$('[data-rm]', body).forEach((x) => x.addEventListener('click', (e) => modify(e.target, 'remove', { ids: [Number(x.dataset.rm)], bad: [] })));
    };
    const modify = async (btn, op, { ids, bad }) => {
      if (bad.length) { toast(t('无法识别：%s', bad.slice(0, 3).join(sep())), 'error'); return; }
      if (!ids.length) { toast(t('请先输入 App ID 或商店链接。'), 'error'); return; }
      if (ids.length > 50) { toast(t('一次最多 50 个。'), 'error'); return; }
      const target = data.scope === 'bot' ? `<strong>${esc(bot)}</strong>` : t('%s 中你可以操作的全部 %d 个 Bot', `<strong>${esc(data.connection.name)}</strong>`, data.bots.length);
      const before = union().length;
      const ok = await confirmBox(op === 'add' ? t('添加跳过游戏') : t('移除跳过游戏'),
        `<p>${op === 'add' ? t('将为 %s 跳过：%s', target, `<strong>${ids.join(', ')}</strong>`) : t('将为 %s 不再跳过：%s', target, `<strong>${ids.join(', ')}</strong>`)}</p>
         <p class="muted">${op === 'add' ? t('完成后挂卡时将跳过约 %d 个游戏。如果正好在挂其中某个游戏，ASF 会换下一个。', before + ids.length) : t('这些游戏如还有卡牌，之后会重新参与挂卡。')}</p>`,
        { confirm: op === 'add' ? t('添加') : t('移除'), danger: op === 'remove' });
      if (!ok) return;
      await busy(btn, async () => {
        try {
          const r = await api('POST', '/api/farming/skip', { connection_id: connectionId, bot, op, games: ids.map(String) });
          const fails = r.results.filter((x) => !x.ok);
          if (fails.length) openModal({ title: t('部分 Bot 未成功'), body: resultsHtml(r.results.map((x) => ({ ...x, message: x.ok ? t('已更新') : x.message }))) });
          else toast(op === 'add' ? t('已添加到跳过列表。') : t('已从跳过列表移除。'), 'ok');
        } catch (err) { showError(err); }
      });
      await load();
    };
    await load();
    await m.done;
  }

  const GAMES_HINT = '可一次添加多个游戏，用空格、逗号或换行隔开。';
  const durations = [0, 60, 120, 240];

  function durationPicker(defaultMinutes) {
    const custom = !durations.includes(defaultMinutes);
    const labels = [t('不限时长'), t('1 小时'), t('2 小时'), t('4 小时')];
    return `<fieldset class="duration"><legend>${t('目标时长')}</legend>
      <div class="presets">${[...durations, -1].map((v, i) => `<label>
        <input type="radio" name="duration" value="${v}" ${(v < 0 ? custom : defaultMinutes === v) ? 'checked' : ''}>
        <span>${labels[i] || t('自定义')}</span></label>`).join('')}</div>
      <div class="inline" id="custom-time" ${custom ? '' : 'hidden'}>
        <input id="th" type="number" inputmode="numeric" min="0" max="99999" value="${Math.floor(defaultMinutes / 60)}" aria-label="${t('小时')}"> ${t('小时')}
        <input id="tm" type="number" inputmode="numeric" min="0" max="59" value="${defaultMinutes % 60}" aria-label="${t('分钟')}"> ${t('分钟')}
      </div>
      <div class="help" id="duration-hint"></div>
    </fieldset>`;
  }

  const Playtime = {
    sel: new Set(),
    filter: '',
    who: 'mine',
    async render(root) {
      this.root = root;
      this.unfolded = new Set();
      this.key = newKey();
      root.innerHTML = `<div class="boot">${t('正在读取…')}</div>`;
      const filter = this.params.get('status');
      if (STATUS_TABS.some(([k]) => k === filter)) this.filter = filter;
      const { targets } = await api('GET', '/api/targets');
      if (this !== S.page) return;
      this.conns = targets.filter(hasBot).map((x) => ({ ...x, id: x.connection_id }));
      S.manyConns = targets.length > 1;
      const ready = this.conns.length > 0;
      const newTask = ready ? `<button id="new-task" class="btn primary" aria-controls="formp" aria-expanded="false">${ICONS.plus}${t('新建任务')}</button>` : '';
      root.innerHTML = `${head(t('游戏时长'), t('任务开始后可以关闭网页。计时以面板估算为准。'), newTask)}
        <div class="cols"><div><div id="formp" hidden></div>
        <section class="panel" id="task-panel">
          <div class="panel-head"><h2 tabindex="-1">${t('我的任务')}</h2>
            <div class="search"><input id="q" type="search" placeholder="${t('搜索游戏名、App ID、Bot 或备注')}" aria-label="${t('搜索')}"></div></div>
          <div id="who"></div><div class="tabs" id="tabs"></div><div id="bar" class="btn-row"></div>
          <div id="tasks"><div class="boot">${t('正在读取…')}</div></div>
        </section></div>
        <div><section class="panel" ${ready ? '' : 'hidden'}><div class="panel-head"><h2>${t('现在在挂')}</h2><div id="newbotbtn"></div></div>
          <div id="nowp"><div class="boot">${t('正在读取…')}</div></div></section>
        <details class="note help-box"><summary>${t('工作方式')}</summary><ul>
          <li>${t('游戏会写入这个 Bot 的 ASF 配置（GamesPlayedWhileIdle），ASF 重启或面板停机后照常挂。')}</li>
          <li>${t('ASF 会先挂卡，卡挂完后才挂这些游戏。想马上挂时长，可以在添加时选择“先暂停挂卡”。')}</li>
          <li>${t('每次添加或停止，ASF 会重新加载这个 Bot，Bot 会重连几秒。')}</li>
          <li>${t('任务结束时，面板只从配置里删掉它自己加的游戏，你在 ASF 里自己配的游戏不会动。')}</li>
          <li>${t('“已挂时长”是面板估算的时间，不是 Steam 显示的时长。')}</li>
          <li>${t('单个 Bot 最多 32 个游戏（Steam 限制），多出的任务会排队。账号必须拥有这个游戏。')}</li></ul></details>
        ${helpBox(HELP.playtime)}</div></div>`;
      if (ready) {
        this.renderForm(this.params.has('min') ? Number(this.params.get('min')) || 0 : S.prefs?.default_minutes ?? 0);
        $('#new-task', root).addEventListener('click', () => this.toggleForm(true, true));
        if (this.params.has('new')) this.toggleForm(true);
        renderNewBotButton(this);
      } else {
        const info = await api('GET', '/api/bots/mine');
        if (this !== S.page) return;
        $('#formp', root).innerHTML = setupGuide(targets, info);
        $('#formp', root).hidden = false;
      }
      this.query = '';
      $('#q', root).addEventListener('input', (e) => { this.query = e.target.value.trim().toLowerCase(); this.renderLists(); });
      root.addEventListener('click', (e) => this.onClick(e));
      root.addEventListener('change', (e) => {
        if (e.target.name === 'who') { this.who = e.target.value; this.sel.clear(); this.refreshTasks(); return; }
        const cb = e.target.closest('#tasks [data-sel]');
        if (!cb) return;
        if (cb.checked) this.sel.add(Number(cb.dataset.sel)); else this.sel.delete(Number(cb.dataset.sel));
        this.renderBar();
      });
      await this.refresh();
    },
    toggleForm(open, focus = false) {
      this.formOpened = open;
      if (!open) $('#task-panel', this.root).hidden = false;
      const button = $('#new-task', this.root);
      button.hidden = open;
      button.setAttribute('aria-expanded', String(open));
      $('#formp', this.root).hidden = !open;
      if (focus) (open ? $('#tg', this.root) : button).focus();
    },
    renderForm(defMin) {
      const p = $('#formp', this.root);
      const cid = Number(this.params.get('cid'));
      const defConn = this.conns.find((c) => c.id === cid) || this.conns.find((c) => c.id === S.prefs?.default_connection_id) || this.conns[0];
      p.innerHTML = `<section class="panel task-form">
        <div class="panel-head"><h2>${t('新建时长任务')}</h2><button class="btn sm ghost" id="close-task">${t('收起')}</button></div>
        <form class="form" id="tf" novalidate>
          <div class="form-grid">
            <div class="field" ${this.conns.length === 1 ? 'hidden' : ''}><label for="tc">${t('ASF 连接')}</label><select id="tc">${this.conns.map((c) =>
              `<option value="${c.id}" ${c.id === defConn.id ? 'selected' : ''}>${esc(c.name)}${c.status !== 'ok' ? `（${esc(c.status_text)}）` : ''}</option>`).join('')}</select></div>
            <div class="field"><label for="tb">${t('使用哪个 Steam 账号？')}</label><select id="tb" aria-describedby="tbh"></select></div>
          </div>
          <div id="tbh" aria-live="polite"></div>
          <div class="field"><label for="tg">${t('Steam 商店链接或游戏编号（App ID）')}</label>
            <textarea id="tg" rows="2" maxlength="4000" autocomplete="off" spellcheck="false" aria-describedby="tgh" required
              placeholder="https://store.steampowered.com/app/730/"></textarea>
            <div class="help" id="tgh" aria-live="polite">${t(GAMES_HINT)}</div>
            <details class="inline-help"><summary>${t('在哪里找到游戏编号？')}</summary>
              <p>${t('打开游戏的 Steam 商店页面，复制网址粘贴到上方。也可以只填 /app/ 后的数字。')}</p>
              <code>store.steampowered.com/app/<strong>730</strong>/</code>
            </details></div>
          ${durationPicker(defMin)}
          <details class="inline-help"><summary>${t('备注（可选）')}</summary>
            <input id="tn" type="text" maxlength="200" aria-label="${t('备注')}"></details>
          <div id="task-error" class="note err" role="alert" hidden></div>
          <div class="btn-row"><button class="btn primary" type="submit">${t('预览任务')}</button><span class="muted small">${t('下一步确认后才会开始。')}</span></div>
        </form></section>`;
      $('#close-task', p).addEventListener('click', () => this.toggleForm(false, true));
      const fillBots = () => {
        const c = this.conns.find((x) => x.id === Number($('#tc', p).value));
        $('#tb', p).innerHTML = c.bots.map((b) => `<option value="${esc(b)}">${esc(b)}${c.assigned?.[b] ? `（${esc(c.assigned[b])}）` : ''}</option>`).join('');
        if (c.id === cid && c.bots.includes(this.params.get('bot'))) $('#tb', p).value = this.params.get('bot');
        this.botHint();
      };
      $('#tc', p).addEventListener('change', fillBots);
      $('#tb', p).addEventListener('change', () => this.botHint());
      fillBots();
      const updateDuration = () => {
        const preset = Number($('[name="duration"]:checked', p).value);
        $('#custom-time', p).hidden = preset !== -1;
        $('#duration-hint', p).textContent = preset === 0 ? t('持续运行，直到你在任务列表里手动停止。') : t('累计到目标时长后自动停止。');
      };
      $$('[name="duration"]', p).forEach((input) => input.addEventListener('change', updateDuration));
      updateDuration();
      $('#tf', p).addEventListener('input', (e) => {
        $('#task-error', p).hidden = true;
        e.target.removeAttribute('aria-invalid');
      });
      let timer = null, seq = 0;
      $('#tg').addEventListener('input', () => {
        clearTimeout(timer);
        const my = ++seq;
        const h = $('#tgh'), v = $('#tg').value.trim();
        if (!v) { h.className = 'help'; h.textContent = t(GAMES_HINT); return; }
        const { ids, bad } = parseMany(v);
        if (bad.length) { h.className = 'help err'; h.textContent = t('无法识别：%s', bad.slice(0, 3).join(sep())); return; }
        if (ids.length > 31) { h.className = 'help err'; h.textContent = t('一次最多 31 个，现在有 %d 个。', ids.length); return; }
        h.className = 'help ok';
        if (ids.length !== 1) { h.textContent = t('识别到 %d 个游戏：%s', ids.length, ids.join(', ')); return; }
        const id = ids[0];
        h.textContent = `App ID ${id}`;
        timer = setTimeout(async () => {
          if (this !== S.page) return;
          try {
            const r = await api('GET', `/api/apps/resolve?q=${encodeURIComponent(String(id))}`);
            if (my === seq && this === S.page && $('#tg', p).value.trim() === v) {
              h.textContent = r.name ? `${r.name}（App ID ${id}）` : t('App ID %d（未查到名称，以 App ID 为准）', id);
            }
          } catch (e) { /* optional */ }
        }, 450);
      });
      if (parseAppId(this.params.get('app'))) {
        $('#tg', p).value = this.params.get('app');
        $('#tg', p).dispatchEvent(new Event('input'));
      }
      $('#tf').addEventListener('submit', (e) => { e.preventDefault(); this.submit($('button[type=submit]', e.target)); });
    },
    botHint() {
      if (!this.conns.length) return;
      const cid = Number($('#tc', this.root).value), name = $('#tb', this.root).value;
      const c = this.conns.find((x) => x.id === cid);
      const b = this.playing?.find((x) => x.connection.id === cid && x.bot === name);
      let html = '';
      if (b?.needs_input || b?.state === 'offline') {
        html = `${t('登录后才能挂时长或挂卡。')} ${loginButton(cid, name, b.required_input)}`;
      } else if (b?.error || c.status !== 'ok') {
        html = b?.error ? esc(b.error) : t('该连接当前状态：%s', esc(c.status_text));
      } else if (b?.state === 'occupied') {
        html = t('退出其他设备上正在运行的游戏后再试。');
      }
      const hint = $('#tbh', this.root);
      hint.innerHTML = html ? `<div class="note warn">${html}</div>` : '';
    },
    async submit(btn) {
      const form = $('#tf', this.root);
      const fail = (message, id) => {
        const error = $('#task-error', form);
        error.textContent = message;
        error.hidden = false;
        if (id) {
          $(id, form).setAttribute('aria-invalid', 'true');
          $(id, form).focus();
        }
      };
      const parsed = parseMany($('#tg', form).value);
      if (!parsed.ids.length || parsed.bad.length) return fail(t('请填写有效的 App ID 或商店链接。'), '#tg');
      if (parsed.ids.length > 31) return fail(t('一次最多添加 31 个游戏。'), '#tg');
      const preset = Number($('[name="duration"]:checked', form).value);
      const body = {
        connection_id: Number($('#tc', form).value), bot: $('#tb', form).value, games: parsed.ids.map(String),
        hours: preset < 0 ? Number($('#th', form).value) : Math.floor(preset / 60),
        minutes: preset < 0 ? Number($('#tm', form).value) : preset % 60,
      };
      if (!body.bot) return fail(t('请选择 Bot。'), '#tb');
      if (preset < 0) {
        if (!$('#th', form).validity.valid) return fail(t('小时请填 0 到 99999 之间的整数。'), '#th');
        if (!$('#tm', form).validity.valid) return fail(t('分钟需在 0–59 之间。'), '#tm');
        if (!body.hours && !body.minutes) return fail(t('请设置至少 1 分钟，或选择“不限时长”。'), '#tm');
      }
      const note = $('#tn', form).value.trim();
      let pv, pauseFarming = false;
      $('#task-error', form).hidden = true;
      await busy(btn, async () => {
        form.inert = true;
        try { pv = await api('POST', '/api/playtime/preview', body); }
        catch (e) { fail(errText(e)); }
        finally { form.inert = false; }
      });
      if (!pv || this !== S.page) return;
      btn.focus({ preventScroll: true });
      if (!pv.new_count) return fail(t('这些游戏在这个 Bot 上都已经在挂了。'), '#tg');
      const effects = [t('游戏会写入这个 Bot 的 ASF 配置，写入时 Bot 会重连几秒。')];
      if (pv.other_running) effects.push(t('这个 Bot 已有 %d 个时长任务在运行，会一起挂。', pv.other_running));
      if (pv.queued_count) effects.push(t('单个 Bot 最多同时挂 31 个游戏，有 %d 个会排队，有空位后自动开始。', pv.queued_count));
      effects.push(t('账号需要拥有这个游戏，否则 Steam 不会记录挂机。'));
      const ok = await confirmBox(t('确认开始游戏时长任务'), `<dl class="kv">
          <dt>${t('ASF 连接')}</dt><dd>${esc(pv.connection.name)}</dd><dt>Bot</dt><dd>${esc(pv.bot)}</dd>
          <dt>${t('游戏')}</dt><dd><ul class="plain">${pv.items.map((i) => `<li>${gameHtml(i.app_id, i.app_name)}${i.duplicate ? ` <span class="tag">${t('已在挂，跳过')}</span>` : ''}</li>`).join('')}</ul></dd>
          <dt>${t('目标时长')}</dt><dd>${targetText(pv.target_seconds)}</dd>
          ${note ? `<dt>${t('备注')}</dt><dd>${esc(note)}</dd>` : ''}</dl>
        ${pv.cards_pending ? `<div class="note warn"><strong>${t('这个 Bot 还有卡牌没挂完。')}</strong> ${t('ASF 默认先挂卡，挂完后才开始挂这些游戏。')}
          <label class="check"><input type="checkbox" id="pf"> ${t('先暂停挂卡，现在就开始挂时长（ASF 重启后会恢复挂卡）')}</label></div>` : ''}
        <div class="note"><ul>${effects.map((x) => `<li>${x}</li>`).join('')}</ul></div>`, { confirm: t('开始任务'), onConfirm: (el) => { const c = $('#pf', el); pauseFarming = !!c?.checked; } });
      if (!ok) return;
      await busy(btn, async () => {
        try {
          const r = await api('POST', '/api/playtime/tasks', { ...body, note: note || null, request_key: this.key, pause_farming: pauseFarming });
          if (this !== S.page) return;
          this.key = newKey();
          this.filter = '';
          this.query = '';
          $('#q', this.root).value = '';
          this.sel.clear();
          this.toggleForm(false);
          $('#task-panel', this.root).hidden = false;
          $('#task-panel h2', this.root).focus();
          $('#tg').value = ''; $('#tn').value = ''; $('#tgh').className = 'help'; $('#tgh').textContent = t(GAMES_HINT);
          if (r.pause_farming && !r.pause_farming.ok) {
            toast(t('已创建 %d 个任务，但未能确认暂停挂卡。', r.tasks.length) + ' ' + errText(r.pause_farming.error), 'error', 10000);
          } else {
            toast(r.skipped.length ? t('已创建 %d 个任务，跳过 %d 个重复游戏。', r.tasks.length, r.skipped.length) : t('已创建 %d 个任务。', r.tasks.length), 'ok');
          }
        } catch (e) { fail(errText(e)); }
      });
      await this.refresh();
    },
    async refresh(auto = false) {
      if (this !== S.page) return;
      if (this.conns.length && (!auto || !this.playingRequest)) this.refreshPlaying();
      await this.refreshTasks();
    },
    async refreshTasks() {
      const path = `/api/playtime/tasks?status=${this.filter}&who=${this.who}`;
      await refreshView(this, $('#tasks', this.root), () => api('GET', path), (d) => this.renderTasks(d));
    },
    // Bot status can require multiple ASF calls. A filter change only needs the task list.
    async refreshPlaying() {
      const request = Symbol();
      this.playingRequest = request;
      const current = () => this === S.page && this.playingRequest === request;
      try {
        const { bots } = await api('GET', '/api/now-playing');
        if (!current()) return;
        this.playing = bots;
        this.playingError = null;
        this.botHint();
      } catch (e) {
        if (!current()) return;
        this.playingError = errText(e);
      } finally {
        if (current()) {
          this.playingRequest = null;
          this.renderPlaying();
        }
      }
    },
    renderPlaying() {
      if (!this.playingError && !this.playing) return;
      $('#nowp', this.root).innerHTML = this.playingError
        ? `<div class="note warn">${esc(this.playingError)}</div>` : nowPlayingHtml(this.playing, this.query);
    },
    renderTasks(d) {
      this.tasks = d.tasks;
      const c = d.counts;
      const total = Object.values(c).reduce((a, b) => a + b, 0);
      if (this.conns.length && this.formOpened == null) this.toggleForm(!total && !this.filter);
      $('#task-panel', this.root).hidden = !total && (!this.conns.length || this.formOpened);
      $('#q', this.root).hidden = !total && !this.query;
      const others = d.others ? Object.values(d.others).reduce((a, b) => a + b, 0) : 0;
      if (others) $('#task-panel', this.root).hidden = false;
      $('#who', this.root).innerHTML = others ? `<div class="presets who">${[['mine', t('我的')], ['others', t('别的')]].map(([k, label]) => `<label><input type="radio" name="who" value="${k}" ${k === this.who ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div>` : '';
      const tabs = [['', '全部', total]].concat(STATUS_TABS.map(([k, label]) => [k, label, c[k]]));
      $('#tabs', this.root).innerHTML = tabs.map(([k, label, n]) => `<button data-act="filter" data-f="${k}" aria-pressed="${k === this.filter}" class="${k === this.filter ? 'active' : ''}">${t(label)}<span class="n">${n || 0}</span></button>`).join('');
      const activeIds = new Set(d.tasks.filter((x) => x.status === 'running' || x.status === 'queued').map((x) => x.id));
      for (const id of [...this.sel]) if (!activeIds.has(id)) this.sel.delete(id);
      this.renderLists();
      this.renderBar();
    },
    renderLists() {
      const q = this.query;
      this.renderPlaying();
      const tasks = (this.tasks || []).filter((x) => matches(q, x.app_name, x.app_id, x.bot, x.note, x.connection.name));
      const groups = new Map();
      for (const x of tasks) {
        const key = `${x.connection.id}|${x.bot}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(x);
      }
      const many = groups.size > 1;
      const html = [...groups].map(([key, list]) => {
        const limit = many ? 5 : 10;
        const all = q || list.length <= limit || this.unfolded.has(key);
        const running = list.filter(activity).length;
        return `<section class="${many ? 'card' : ''}">${many ? `<h3 class="card-head">${esc(list[0].bot)} <span class="muted">${meta(S.manyConns && esc(list[0].connection.name), esc(list[0].owner), running && t('%d 个进行中', running))}</span></h3>` : ''}
          <div class="rows">${(all ? list : list.slice(0, limit)).map((x) => taskRow(x, this.sel.has(x.id), many)).join('')}</div>
          ${all ? '' : `<button class="more" data-act="all" data-group="${esc(key)}">${t('显示全部 %d 个', list.length)}</button>`}</section>`;
      }).join('');
      $('#tasks', this.root).innerHTML = tasks.length ? html
        : `<div class="empty"><p>${q || this.filter ? t('没有匹配的任务。') : t('创建任务后，可以在这里查看进度或停止任务。')}</p></div>`;
    },
    renderBar() {
      $('#bar', this.root).innerHTML = this.sel.size
        ? `<span class="muted">${t('已选 %d 个', this.sel.size)}</span><button class="btn sm danger" data-act="stopsel">${t('停止所选')}</button><button class="btn sm" data-act="clear">${t('取消选择')}</button>` : '';
    },
    async onClick(e) {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'all') { this.unfolded.add(b.dataset.group); this.renderLists(); return; }
      if (act === 'filter') {
        this.filter = b.dataset.f;
        this.sel.clear();
        await this.refreshTasks();
        if (S.page === this && document.activeElement === document.body) $('#tabs .active', this.root)?.focus({ preventScroll: true });
        return;
      }
      if (act === 'refresh') { await route(); return; }
      if (act === 'newbot') { if (await openNewBotDialog(null) && S.page === this) route(); return; }
      if (act === 'clear') { this.sel.clear(); this.renderLists(); this.renderBar(); return; }
      if (act === 'stop' || act === 'stopsel') {
        const ids = act === 'stop' ? [Number(b.dataset.id)] : [...this.sel];
        if (!await stopTasks(b, this.tasks.filter((x) => ids.includes(x.id)))) return;
        this.sel.clear();
        await this.refresh();
      }
    },
  };

  const Connections = {
    async render(root) {
      this.root = root;
      root.innerHTML = `${head(t('ASF 连接'), t('浏览器不会直接访问你的 ASF：所有请求都由本网站服务器发出，地址和 IPC 密码加密保存在服务器上。'))}
        <div class="cols even"><div id="clist"><div class="boot">${t('正在读取…')}</div></div>
        <div><details class="panel add-connection" id="add-connection"><summary>${ICONS.plus}${t('添加连接')}</summary>
        <form class="form" id="cf" novalidate>
          <div class="form-grid">
            <div class="field"><label for="cn">${t('连接名称')}</label><input id="cn" type="text" maxlength="40" placeholder="${t('例如：家里的 ASF')}" required></div>
            <div class="field"><label for="ca">${t('ASF IPC 地址')}</label><input id="ca" type="text" maxlength="300" placeholder="${S.me.is_admin ? 'http://127.0.0.1:1242' : 'https://asf.example.com:1242'}" autocomplete="off" required>
              <div class="help">${S.me.is_admin ? t('管理员可以填写本机或内网地址；公网地址必须使用 https。') : t('需要能从公网访问，且使用 https。')}</div></div>
            <div class="field"><label for="cp">${t('IPC 密码')}</label><input id="cp" type="password" maxlength="256" autocomplete="new-password">
              <div class="help">${t('即 ASF 全局配置中的 IPCPassword。不是 Steam 密码。')}</div></div>
          </div>
          <details class="note"><summary>${t('如何让 ASF 可以被连接？')}</summary>
            <ul><li>${t('ASF 默认只允许本机访问 IPC（端口 1242）。需要在 IPC.config 中配置监听地址，并在 ASF.json 中设置 IPCPassword。')}</li>
            <li>${t('建议通过带 HTTPS 证书的反向代理（如 Nginx、Caddy）对外提供 IPC。')}</li>
            <li>${t('IPC 密码拥有该 ASF 的完整管理权限。本网站只会执行固定的操作，不会转发任意命令。')}</li>
            <li>${t('密码连续输错几次后，ASF 会临时封禁来源 IP。')}</li></ul></details>
          <div class="btn-row"><button class="btn primary" type="submit">${t('保存并测试')}</button></div></form></details>
        ${helpBox(HELP.connections)}</div></div>`;
      $('#cf').addEventListener('submit', (e) => { e.preventDefault(); this.create($('button[type=submit]', e.target)); });
      root.addEventListener('click', (e) => this.onClick(e));
      await this.refresh();
    },
    async refresh() {
      if (this !== S.page) return;
      const list = $('#clist', this.root);
      await refreshView(this, list, () => api('GET', '/api/connections'), (d) => {
        if (!this.list || !d.connections.length) $('#add-connection', this.root).open = !d.connections.length;
        this.list = d.connections;
        list.innerHTML = this.list.map((c) => this.card(c)).join('');
      });
    },
    card(c) {
      return `<section class="panel"><div class="panel-head"><div><h2>${esc(c.name)}</h2>
          <div class="muted small">${meta(esc(c.address_hint), c.has_password ? t('已设置 IPC 密码') : t('未设置 IPC 密码'))}</div></div>
          ${badge(CONN_KIND[c.status] || 'err', c.status_text)}</div>
        ${c.status_message ? `<div class="note ${c.status === 'ok' ? '' : 'err'}">${esc(c.status_message)}</div>` : ''}
        <dl class="kv"><dt>${t('ASF 版本')}</dt><dd>${esc(c.asf_version || '—')}</dd>
          <dt>Bot</dt><dd>${c.bots.length ? c.bots.map((b) => `${esc(b)}${c.assigned && c.assigned[b] ? `<span class="muted">（${esc(c.assigned[b])}）</span>` : ''}`).join(sep()) : `<span class="muted">${t('无')}</span>`}
            ${c.assigned && Object.keys(c.assigned).length ? `<div class="muted small">${t('括号里是使用这个 Bot 的用户，可在“后台管理”里收回。')}</div>` : ''}</dd>
          <dt>${t('进行中的时长任务')}</dt><dd>${c.active_tasks}</dd>
          <dt>${t('最近测试')}</dt><dd>${fmtTime(c.last_tested_at)}${c.last_ok_at && c.last_ok_at !== c.last_tested_at ? ` ${t('最近一次正常：%s', fmtTime(c.last_ok_at))}` : ''}</dd></dl>
        <div class="btn-row conn-actions">
          ${c.enabled && c.status === 'ok' ? `<a href="#/" class="btn sm primary">${c.bots.length ? t('查看 Steam 账号') : t('查看下一步')}</a>` : ''}
          ${c.enabled ? `<button class="btn sm" data-act="test" data-id="${c.id}">${t('重新测试')}</button>` : `<button class="btn sm primary" data-act="enable" data-id="${c.id}">${t('重新启用')}</button>`}
          <button class="btn sm" data-act="edit" data-id="${c.id}">${t('编辑')}</button>
        </div>
        <details class="advanced" data-key="conn|${c.id}" ${openLists.has(`conn|${c.id}`) ? 'open' : ''}><summary>${t('更多操作')}</summary><div class="btn-row">
          ${S.me.is_admin ? `<button class="btn sm" data-act="userbots" data-id="${c.id}">${c.allow_user_bots ? t('不再允许朋友新建 Bot') : t('允许朋友在这里新建 Bot')}</button>` : ''}
          ${c.enabled ? `<button class="btn sm" data-act="disable" data-id="${c.id}">${t('断开')}</button>` : ''}
          <button class="btn sm ghost danger" data-act="delete" data-id="${c.id}">${t('删除')}</button>
        </div></details></section>`;
    },
    async create(btn) {
      const body = { name: $('#cn').value.trim(), address: $('#ca').value.trim(), ipc_password: $('#cp').value || null };
      if (!body.name || !body.address) { toast(t('请填写连接名称和地址。'), 'error'); return; }
      await busy(btn, async () => {
        try {
          const r = await api('POST', '/api/connections', body);
          if (this !== S.page) return;
          $('#cf', this.root).reset();
          $('#add-connection', this.root).open = false;
          window.scrollTo(0, 0);
          const c = r.connection;
          toast(c.status === 'ok' ? t('连接成功，发现 %d 个 Bot。', c.bots.length) : t('已保存，但测试未通过：%s', c.status_text), c.status === 'ok' ? 'ok' : 'error', 6000);
        } catch (e) { showError(e); }
      });
      await this.refresh();
    },
    async onClick(e) {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const c = this.list?.find((x) => x.id === Number(b.dataset.id));
      if (!c) return;
      const act = b.dataset.act;
      if (act === 'userbots') {
        const allow = !c.allow_user_bots;
        if (allow && !await confirmBox(t('允许朋友新建 Bot'), `<p>${t('有新建额度的用户可以在 %s 里自己新建 Bot。', `<strong>${esc(c.name)}</strong>`)}</p><ul>
          <li>${t('额度在“管理 → 用户”里给每个人单独设置。')}</li><li>${t('用账号密码登录时，密码会保存在你 ASF 的 Bot 配置里；扫码登录不需要密码。')}</li>
          <li>${t('朋友只能看到和操作自己建的 Bot。')}</li></ul>`, { confirm: t('允许') })) return;
        await busy(b, async () => {
          try { await api('POST', `/api/connections/${c.id}/user-bots`, { allow }); toast(allow ? t('已允许。') : t('已关闭。'), 'ok'); } catch (err) { showError(err); }
        });
        await this.refresh();
        return;
      }
      if (act === 'test') {
        await busy(b, async () => {
          try {
            const r = await api('POST', `/api/connections/${c.id}/test`);
            toast(r.connection.status === 'ok' ? t('连接正常。') : t('测试未通过：%s', r.connection.status_text), r.connection.status === 'ok' ? 'ok' : 'error');
          } catch (err) { showError(err); }
        });
      } else if (act === 'edit') {
        const m = openModal({
          title: t('编辑：%s', c.name),
          body: `<div class="form">
            <div class="field"><label for="en">${t('连接名称')}</label><input id="en" type="text" maxlength="40" value="${esc(c.name)}"></div>
            <div class="field"><label for="ea">${t('新的 ASF 地址')}</label><input id="ea" type="text" maxlength="300" autocomplete="off" placeholder="${t('留空表示不修改')}">
              <div class="help">${t('当前：%s。出于安全原因不显示完整地址。', esc(c.address_hint))}</div></div>
            <div class="field"><label for="ep">${t('新的 IPC 密码')}</label><input id="ep" type="password" maxlength="256" autocomplete="new-password" placeholder="${t('留空表示不修改')}"></div>
            ${c.has_password ? `<label class="check"><input type="checkbox" id="ec"> ${t('清除已保存的 IPC 密码（ASF 未设置密码时使用）')}</label>` : ''}</div>`,
          actions: [{ label: t('取消'), value: null }, {
            label: t('保存'), kind: 'primary', onClick: (btn, close) => busy(btn, async () => {
              try {
                const r = await api('PATCH', `/api/connections/${c.id}`, {
                  name: $('#en').value.trim() || null, address: $('#ea').value.trim() || null,
                  ipc_password: $('#ep').value || null, clear_password: !!($('#ec') && $('#ec').checked),
                });
                const good = r.connection.status === 'ok' || r.connection.status === 'disabled';
                toast(good ? t('已保存。') : t('已保存，测试结果：%s', r.connection.status_text), good ? 'ok' : 'error');
                close(true);
              } catch (err) { showError(err); }
            }),
          }],
        });
        await m.done;
      } else if (act === 'disable') {
        const ok = await confirmBox(t('断开连接'), `<p>${t('断开 %s？', `<strong>${esc(c.name)}</strong>`)}</p><ul>
          <li>${t('本网站将不再访问这个 ASF。')}</li>
          <li>${c.active_tasks ? t('正在进行的 %d 个游戏时长任务会停止，并尝试把相关 Bot 恢复到任务前的挂卡状态。', c.active_tasks) : t('没有进行中的时长任务。')}</li>
          <li>${t('连接信息会保留，之后可以重新启用。')}</li></ul>`, { confirm: t('断开'), danger: true });
        if (!ok) return;
        await busy(b, async () => {
          try {
            const r = await api('POST', `/api/connections/${c.id}/disable`);
            if (r.warnings && r.warnings.length) openModal({ title: t('已断开'), body: `<div class="note warn">${r.warnings.map(esc).join('<br>')}</div>` });
            else toast(t('已断开。'), 'ok');
          } catch (err) { showError(err); }
        });
      } else if (act === 'enable') {
        await busy(b, async () => {
          try { const r = await api('POST', `/api/connections/${c.id}/enable`); toast(t('已启用：%s', r.connection.status_text), r.connection.status === 'ok' ? 'ok' : 'error'); } catch (err) { showError(err); }
        });
      } else if (act === 'delete') {
        const ok = await confirmBox(t('删除连接'), `<p>${t('永久删除 %s？', `<strong>${esc(c.name)}</strong>`)}</p><ul>
          <li>${t('服务器上保存的地址和 IPC 密码会被删除。')}</li>
          <li>${c.active_tasks ? t('该连接下的所有游戏时长任务记录也会删除；进行中的 %d 个任务会先停止，并尝试恢复 Bot 的挂卡状态。', c.active_tasks) : t('该连接下的所有游戏时长任务记录也会删除。')}</li>
          <li>${t('不会影响你 ASF 本身的任何配置。')}</li></ul>`, { confirm: t('删除'), danger: true });
        if (!ok) return;
        await busy(b, async () => {
          try {
            const r = await api('DELETE', `/api/connections/${c.id}`);
            if (r.warnings && r.warnings.length) openModal({ title: t('已删除'), body: `<div class="note warn">${r.warnings.map(esc).join('<br>')}</div>` });
            else toast(t('已删除。'), 'ok');
          } catch (err) { showError(err); }
        });
      }
      await this.refresh();
    },
  };

  const ACTION_TEXT = {
    login: '登录', logout: '退出登录', register: '注册', change_password: '修改密码', revoke_sessions: '退出其他设备',
    invite_create: '创建邀请码', invite_revoke: '撤销邀请码', bot_assign: '分配 Bot', bot_unassign: '收回 Bot',
    bot_create: '新建 Bot', bot_rename: 'Bot 改名', bot_input: '提交验证码', bot_delete: '删除 Bot', bot_qr_start: '扫码登录', bot_password_start: '密码登录', user_quota: '设置新建额度',
    connection_user_bots: '设置朋友新建 Bot', user_enable: '启用用户', user_disable: '停用用户', bot_settings: '修改 Bot 设置',
    connection_create: '添加连接', connection_update: '修改连接', connection_test: '测试连接', connection_enable: '启用连接',
    connection_disable: '断开连接', connection_delete: '删除连接', farm_start: '启动挂卡', farm_stop: '停止挂卡',
    farm_pause_temp: '临时暂停挂卡', bot_start: '启动 Bot', bot_stop: '停止 Bot', skip_add: '添加跳过游戏',
    skip_remove: '移除跳过游戏', playtime_create: '创建时长任务', playtime_stop: '停止时长任务',
  };
  const actionText = (a) => (ACTION_TEXT[a] ? t(ACTION_TEXT[a]) : a);
  const outcomeText = (o) => (o === 'ok' ? badge('ok', t('成功')) : badge('err', o));

  const Settings = {
    async render(root) {
      this.root = root;
      let conns = [];
      try { conns = (await api('GET', '/api/targets')).targets.map((x) => ({ id: x.connection_id, name: x.name })); } catch (e) { /* ignore */ }
      if (this !== S.page) return;
      const p = S.prefs || { default_minutes: 0, default_connection_id: null };
      root.innerHTML = `${head(t('设置'), t('你的网站账户、登录设备和默认值。'))}<div class="cols even"><div>
        <section class="panel"><div class="panel-head"><div><h2>${t('账户')}</h2><div class="muted small">${esc(S.me.username)}${S.me.is_admin ? `（${t('管理员')}）` : ''}</div></div>
          <button class="btn sm danger" data-logout>${t('退出登录')}</button></div></section>
        <section class="panel"><div class="panel-head"><h2>${t('界面语言')}</h2></div>${langSwitch()}</section>
        <section class="panel"><div class="panel-head"><h2>${t('默认值')}</h2></div><form class="form" id="pf">
          <div class="form-grid">
            <div class="field"><label for="pc">${t('默认 ASF 连接')}</label><select id="pc"><option value="">${t('（第一个连接）')}</option>
              ${conns.map((c) => `<option value="${c.id}" ${c.id === p.default_connection_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
              <div class="help">${t('新建游戏时长任务时默认选中。')}</div></div>
            <div class="field"><label>${t('默认目标时长')}</label><div class="inline">
              <input id="ph" type="number" min="0" max="99999" value="${Math.floor(p.default_minutes / 60)}" aria-label="${t('小时')}"> ${t('小时')}
              <input id="pm" type="number" min="0" max="59" value="${p.default_minutes % 60}" aria-label="${t('分钟')}"> ${t('分钟')}</div>
              <div class="help">${t('两项都填 0 表示默认一直挂。')}</div></div>
          </div><div class="btn-row"><button class="btn primary" type="submit">${t('保存默认值')}</button></div></form></section>
        <section class="panel"><div class="panel-head"><h2>${t('修改密码')}</h2></div><form class="form" id="wf" novalidate>
          <div class="form-grid">
            <div class="field"><label for="w0">${t('当前密码')}</label><input id="w0" type="password" autocomplete="current-password" maxlength="128"></div>
            <div class="field"><label for="w1">${t('新密码')}</label><input id="w1" type="password" autocomplete="new-password" maxlength="128"><div class="help">${t('至少 10 个字符。')}</div></div>
            <div class="field"><label for="w2">${t('确认新密码')}</label><input id="w2" type="password" autocomplete="new-password" maxlength="128"></div>
          </div><div class="btn-row"><button class="btn primary" type="submit">${t('修改密码')}</button><span class="muted small">${t('修改后，其他设备上的登录会退出。')}</span></div></form></section></div><div>
        <section class="panel"><div class="panel-head"><h2>${t('登录设备')}</h2><button class="btn sm" id="ro">${t('退出其他所有设备')}</button></div><div id="sess"></div></section>
        <section class="panel"><div class="panel-head"><h2>${t('我的操作记录')}</h2></div><div id="act"></div></section></div></div>`;
      $('#pf').addEventListener('submit', async (e) => {
        e.preventDefault();
        const mins = Number($('#ph').value || 0) * 60 + Number($('#pm').value || 0);
        if (mins < 0 || Number($('#pm').value) > 59) { toast(t('分钟需在 0–59 之间。'), 'error'); return; }
        await busy($('button[type=submit]', e.target), async () => {
          try {
            const r = await api('PUT', '/api/account/prefs', { default_connection_id: $('#pc').value ? Number($('#pc').value) : null, default_minutes: mins });
            S.prefs = r.prefs; toast(t('已保存。'), 'ok');
          } catch (err) { showError(err); }
        });
      });
      $('#wf').addEventListener('submit', async (e) => {
        e.preventDefault();
        if ($('#w1').value !== $('#w2').value) { toast(t('两次输入的新密码不一致。'), 'error'); return; }
        await busy($('button[type=submit]', e.target), async () => {
          try {
            const r = await api('POST', '/api/account/password', { current_password: $('#w0').value, new_password: $('#w1').value });
            e.target.reset(); toast(r.message, 'ok'); this.loadSessions();
          } catch (err) { showError(err); }
        });
      });
      $('#ro').addEventListener('click', async (e) => {
        if (!await confirmBox(t('退出其他设备'), `<p>${t('除当前浏览器外，所有设备上的登录都会失效。')}</p>`, { confirm: t('退出其他设备'), danger: true })) return;
        await busy(e.target, async () => {
          try { const r = await api('POST', '/api/account/sessions/revoke-others'); toast(t('已退出 %d 个设备。', r.revoked), 'ok'); } catch (err) { showError(err); }
        });
        this.loadSessions();
      });
      this.loadSessions();
      this.loadActivity();
    },
    async loadSessions() {
      try {
        const d = await api('GET', '/api/account/sessions');
        $('#sess', this.root).innerHTML = `<div class="table-wrap"><table><thead><tr><th>${t('设备')}</th><th>IP</th><th>${t('登录时间')}</th><th>${t('最近活动')}</th></tr></thead><tbody>
          ${d.sessions.map((s) => `<tr><td>${esc((s.user_agent || t('未知')).slice(0, 80))}${s.current ? ` <span class="tag">${t('当前')}</span>` : ''}</td>
            <td class="mono">${esc(s.ip || '')}</td><td>${fmtDate(s.created_at)}</td><td>${fmtTime(s.last_seen_at)}</td></tr>`).join('')}</tbody></table></div>`;
      } catch (e) { showError(e); }
    },
    async loadActivity() {
      try {
        const d = await api('GET', '/api/account/activity');
        $('#act', this.root).innerHTML = d.items.length ? `<div class="table-wrap"><table><thead><tr><th>${t('时间')}</th><th>${t('操作')}</th><th>${t('对象')}</th><th>${t('结果')}</th></tr></thead><tbody>
          ${d.items.map((a) => `<tr><td>${fmtDate(a.created_at)}</td><td>${esc(actionText(a.action))}</td>
            <td class="mono small">${esc(a.target || '')}</td><td>${outcomeText(a.outcome)}</td></tr>`).join('')}</tbody></table></div>` : `<p class="muted">${t('暂无记录。')}</p>`;
      } catch (e) { showError(e); }
    },
  };

  const Admin = {
    admin: true,
    tab: 'bots',
    async render(root) {
      this.root = root;
      root.innerHTML = `${head(t('后台管理'), t('这里不显示任何用户的 IPC 地址、IPC 密码或 Steam 信息。'))}
        <div class="tabs" id="atabs">${[['bots', 'Bot 分配'], ['users', '用户'], ['invites', '邀请码'], ['health', '服务状态'], ['audit', '安全审计']].map(([k, label]) =>
          `<button data-tab="${k}">${t(label)}</button>`).join('')}</div><div id="apane"></div>`;
      root.addEventListener('change', (e) => {
        const sel = e.target.closest('[data-assign]');
        if (!sel) return;
        const save = $('[data-act=assign]', sel.closest('tr'));
        save.disabled = [...sel.options].find((o) => o.defaultSelected)?.value === sel.value || (!sel.value && ![...sel.options].some((o) => o.defaultSelected));
        save.classList.toggle('primary', !save.disabled);
      });
      $('#atabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { this.tab = b.dataset.tab; this.show(); } });
      $('#apane').addEventListener('click', (e) => this.onClick(e));
      await this.show();
    },
    async refresh() { if (this.tab === 'health') await this.show(); },
    async show() {
      if (this !== S.page) return;
      const tab = this.tab;
      $$('#atabs button', this.root).forEach((b) => {
        b.classList.toggle('active', b.dataset.tab === tab);
        b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
      });
      const pane = $('#apane', this.root);
      await refreshView(this, pane, () => api('GET', `/api/admin/${tab}`), (data) => {
        if (tab === 'bots') this.botData = data;
        if (tab === 'users' || tab === 'invites') pane.innerHTML = this[tab](data[tab]);
        else if (tab === 'audit') pane.innerHTML = this.audit(data.items);
        else pane.innerHTML = this[tab](data);
        const f = $('#if', pane);
        if (f) f.addEventListener('submit', (e) => { e.preventDefault(); this.createInvite($('button[type=submit]', f)); });
      });
    },
    invites(list) {
      return `<div class="cols even"><section class="panel"><div class="panel-head"><h2>${t('创建邀请码')}</h2></div><form class="form" id="if">
        <div class="form-grid">
          <div class="field"><label for="iu">${t('可使用次数')}</label><input id="iu" type="number" min="1" max="100" value="1"><div class="help">${t('1 表示一次性，注册成功后立即失效。')}</div></div>
          <div class="field"><label for="ie">${t('有效期')}</label><select id="ie"><option value="24">${t('%d 天', 1)}</option><option value="72" selected>${t('%d 天', 3)}</option>
            <option value="168">${t('%d 天', 7)}</option><option value="720">${t('%d 天', 30)}</option></select></div>
          <div class="field"><label for="iq">${t('新建 Bot 额度')}</label><input id="iq" type="number" min="0" max="50" value="0">
            <div class="help">${t('用这个码注册的人可以自己新建几个 Bot。0 表示不能新建。')}</div></div>
          <div class="field"><label for="in">${t('备注（可选）')}</label><input id="in" type="text" maxlength="100"></div>
        </div><div class="btn-row"><button class="btn primary" type="submit">${t('生成邀请码')}</button>
          <span class="muted small">${t('邀请码只控制网站注册资格，不涉及 ASF 或 Steam 权限。')}</span></div></form></section>
        <section class="panel"><div class="panel-head"><h2>${t('邀请码列表')}</h2></div><div class="table-wrap"><table>
        <thead><tr><th>${t('邀请码')}</th><th>${t('状态')}</th><th>${t('已用/上限')}</th><th>${t('额度')}</th><th>${t('使用者')}</th><th>${t('过期时间')}</th><th>${t('备注')}</th><th></th></tr></thead><tbody>
        ${list.map((i) => `<tr><td class="mono">${esc(i.hint)}</td>
          <td>${badge(i.status === 'active' ? 'ok' : i.status === 'revoked' ? 'err' : 'muted', i.status_text)}</td>
          <td>${i.uses} / ${i.max_uses}</td><td>${i.bot_quota || '—'}</td><td>${esc(i.used_by.join(sep()) || '—')}</td><td>${fmtDate(i.expires_at)}</td>
          <td>${esc(i.note || '')}</td><td>${i.status === 'active' ? `<button class="btn sm ghost danger" data-act="revoke" data-id="${i.id}">${t('撤销')}</button>` : ''}</td></tr>`).join('') || `<tr><td colspan="8" class="muted">${t('还没有邀请码。')}</td></tr>`}
        </tbody></table></div><p class="muted small">${t('出于安全原因，数据库只保存邀请码的摘要，列表只显示末尾几位。')}</p></section></div>`;
    },
    async createInvite(btn) {
      const body = { max_uses: Number($('#iu').value), expires_in_hours: Number($('#ie').value), bot_quota: Number($('#iq').value || 0), note: $('#in').value.trim() || null };
      await busy(btn, async () => {
        try {
          const r = await api('POST', '/api/admin/invites', body);
          const m = openModal({
            title: t('邀请码已生成'),
            body: `<p>${t('请现在复制并发给朋友。关闭后无法再次查看完整邀请码。')}</p><div class="secret" id="code">${esc(r.code)}</div>
              ${r.bot_quota ? `<p class="muted small">${t('注册后可以新建 %d 个 Bot。', r.bot_quota)}</p>` : ''}
              ${(r.warnings || []).map((w) => `<div class="note warn">${esc(w)}</div>`).join('')}`,
            actions: [{ label: t('复制'), kind: '', onClick: async () => {
              try { await navigator.clipboard.writeText(r.code); toast(t('已复制。'), 'ok'); } catch (e) { toast(t('无法自动复制，请手动选中复制。'), 'error'); }
            } }, { label: t('我已保存'), kind: 'primary', value: true }],
          });
          await m.done;
        } catch (e) { showError(e); }
      });
      await this.show();
    },
    bots(d) {
      if (!d.bots.length) {
        return `<section class="panel empty"><p>${t('还没有 Bot。先在“ASF 连接”中添加你自己的 ASF，然后在这里新建 Bot。')}</p>
          <div class="btn-row center-row"><a class="btn" href="#/connections">${t('ASF 连接')}</a><button class="btn primary" data-act="newbot">${t('新建 Bot')}</button></div></section>`;
      }
      const users = d.users;
      return `<section class="panel"><div class="panel-head"><h2>${t('Bot 与分配')}</h2><button class="btn sm primary" data-act="newbot">${t('新建 Bot')}</button></div>
        <details class="note help-box"><summary>${t('分配规则')}</summary><ul>
          <li>${t('朋友只能看到并操作分配给他的 Bot，看不到其他 Bot、你的 ASF 地址或 IPC 密码。')}</li>
          <li>${t('一个 Bot 同时只分给一个朋友。分出去的 Bot 仍会显示在你的页面里（标着“已分配给”谁），你也可以直接操作它，包括停止朋友的任务。')}</li>
          <li>${t('改分配或收回时，原使用者在该 Bot 上进行中的游戏时长任务会停止。')}</li>
          <li>${t('Bot 从 ASF 中消失后，分配会自动取消；之后出现的同名 Bot 需要重新分配。')}</li></ul></details>
        <div class="table-wrap"><table><thead><tr><th>Bot</th><th>${t('所在连接')}</th><th>${t('分配给')}</th><th>${t('进行中任务')}</th><th></th></tr></thead><tbody>
        ${d.bots.map((b) => `<tr><td><strong>${esc(b.bot)}</strong>${b.present ? '' : ` <span class="tag">${t('ASF 中已不存在')}</span>`}</td>
          <td>${esc(b.connection_name)}${b.enabled ? '' : ` <span class="tag">${t('已断开')}</span>`}</td>
          <td><select data-assign="${b.bot_id}" aria-label="${esc(b.bot)}"><option value="">${t('不分配（我自己管理）')}</option>
            ${users.map((u) => `<option value="${u.id}" ${u.id === b.assigned_user_id ? 'selected' : ''}>${esc(u.username)}${u.is_active ? '' : t('（已停用）')}</option>`).join('')}</select></td>
          <td>${b.active_tasks}</td>
          <td><div class="btn-row"><button class="btn sm" data-act="assign" data-id="${b.bot_id}" disabled>${t('保存分配')}</button>
            <button class="btn sm" data-act="admincode" data-cid="${b.connection_id}" data-bot="${esc(b.bot)}">${t('登录 Steam')}</button></div></td></tr>`).join('')}
        </tbody></table></div>${users.length ? '' : `<p class="muted small">${t('还没有普通用户。先在“邀请码”中邀请朋友注册。')}</p>`}</section>`;
    },
    async newBot() {
      if (await openNewBotDialog((this.botData && this.botData.users) || [])) await this.show();
    },
    users(list) {
      return `<section class="panel"><div class="table-wrap"><table><thead><tr><th>${t('用户名')}</th><th>${t('状态')}</th><th>${t('注册时间')}</th><th>${t('最近登录')}</th><th>${t('连接数')}</th><th>${t('分配的 Bot')}</th><th>${t('自建 Bot 额度')}</th><th>${t('进行中任务')}</th><th></th></tr></thead><tbody>
        ${list.map((u) => `<tr><td>${esc(u.username)}${u.is_admin ? ` <span class="tag">${t('管理员')}</span>` : ''}</td>
          <td>${u.is_active ? badge('ok', t('正常')) : badge('err', t('已停用'))}</td><td>${fmtDate(u.created_at)}</td><td>${fmtTime(u.last_login_at)}</td>
          <td>${u.connections}</td><td>${u.assigned_bots}</td>
          <td>${u.is_admin ? t('不限') : `<div class="inline"><input class="qinput" type="number" min="0" max="50" value="${u.bot_quota}" data-quota="${u.id}" aria-label="${t('额度')}">
            <button class="btn sm" data-act="quota" data-id="${u.id}">${t('保存')}</button></div><div class="muted small">${t('已建 %d 个', u.created_bots)}</div>`}</td>
          <td>${u.active_tasks}</td>
          <td>${u.id === S.me.id ? '' : u.is_active ? `<button class="btn sm ghost danger" data-act="udisable" data-id="${u.id}" data-name="${esc(u.username)}" data-tasks="${u.active_tasks}">${t('停用')}</button>`
            : `<button class="btn sm" data-act="uenable" data-id="${u.id}" data-name="${esc(u.username)}">${t('启用')}</button>`}</td></tr>`).join('')}
        </tbody></table></div></section>`;
    },
    health(h) {
      const s = h.scheduler;
      const conns = Object.entries(h.connections).map(([k, v]) => `${badge(CONN_KIND[k] || 'err', v.text)} ${v.count}`).join(' ') || t('无');
      const tasks = STATUS_TABS.map(([k, label]) => `${badge(TASK_KIND[k], t(label))} ${h.tasks[k] || 0}`).join(' ');
      const l = h.last_24h;
      return `<div class="cols even"><section class="panel"><div class="panel-head"><h2>${t('任务调度器')}</h2>${s.healthy ? badge('ok', t('运行正常')) : badge('err', t('未在运行或已停滞'))}</div>
        <dl class="kv"><dt>${t('最近一轮')}</dt><dd>${fmtTime(s.last_tick_at)}${LANG === 'en' ? ', ' : '，'}${t('耗时 %s 毫秒，每 %d 秒一轮', s.last_tick_ms ?? '—', s.interval_seconds)}</dd>
          <dt>${t('累计轮次')}</dt><dd>${s.ticks}</dd><dt>${t('最近错误')}</dt><dd>${esc(s.last_error || t('无'))}</dd>
          <dt>${t('异常的 Bot')}</dt><dd>${h.bots_with_errors}</dd></dl></section>
        <section class="panel"><div class="panel-head"><h2>${t('ASF 连接可用性')}</h2></div><p>${conns}</p>
          ${h.shared_addresses ? `<div class="note warn">${t('有 %d 个 ASF 地址被多个网站账户同时添加。ASF 的 IPC 密码是全局管理员权限，这些用户的时长任务可能互相覆盖。建议每位用户使用独立的 ASF 实例。', h.shared_addresses)}</div>` : ''}
          <div class="table-wrap"><table><thead><tr><th>${t('连接')}</th><th>${t('所属用户')}</th><th>${t('状态')}</th><th>${t('ASF 版本')}</th><th>${t('最近正常')}</th></tr></thead><tbody>
          ${h.connections_list.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.owner)}</td><td>${badge(CONN_KIND[c.status] || 'err', c.status_text)}</td>
            <td>${esc(c.asf_version || '—')}</td><td>${fmtTime(c.last_ok_at)}</td></tr>`).join('') || `<tr><td colspan="5" class="muted">${t('暂无')}</td></tr>`}</tbody></table></div></section>
        <section class="panel"><div class="panel-head"><h2>${t('游戏时长任务（全站）')}</h2></div><p>${tasks}</p></section>
        <section class="panel"><div class="panel-head"><h2>${t('最近 24 小时')}</h2></div><dl class="kv">
          <dt>${t('登录成功 / 失败')}</dt><dd>${l.login_ok} / ${l.login_failed}</dd><dt>${t('注册成功 / 失败')}</dt><dd>${l.registrations} / ${l.register_failed}</dd>
          <dt>${t('连接测试失败')}</dt><dd>${l.connection_test_failed}</dd><dt>${t('挂卡操作失败')}</dt><dd>${l.farming_action_failed}</dd></dl></section></div>`;
    },
    audit(items) {
      return `<section class="panel"><p class="muted small">${t('显示登录、注册、账户与管理操作，以及所有失败的操作（最近 200 条）。不记录密码、IPC 密钥、Cookie 或令牌。')}</p>
        <div class="table-wrap"><table><thead><tr><th>${t('时间')}</th><th>${t('用户')}</th><th>${t('操作')}</th><th>${t('对象')}</th><th>${t('结果')}</th><th>IP</th></tr></thead><tbody>
        ${items.map((a) => `<tr><td>${fmtDate(a.created_at)}</td><td>${esc(a.username || '—')}</td><td>${esc(actionText(a.action))}</td>
          <td class="mono small">${esc(a.target || '')}</td><td>${outcomeText(a.outcome)}</td><td class="mono small">${esc(a.ip || '')}</td></tr>`).join('') || `<tr><td colspan="6" class="muted">${t('暂无')}</td></tr>`}
        </tbody></table></div></section>`;
    },
    async onClick(e) {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const id = Number(b.dataset.id);
      if (b.dataset.act === 'newbot') { await this.newBot(); return; }
      if (b.dataset.act === 'quota') {
        const v = Number($(`[data-quota="${id}"]`).value);
        await busy(b, async () => {
          try {
            const r = await api('POST', `/api/admin/users/${id}/quota`, { bot_quota: v });
            const warn = (r.warnings || []).join(' ');
            toast([v ? t('已允许新建 %d 个 Bot。', v) : t('已取消新建权限。'), warn].join(' ').trim(), warn ? 'info' : 'ok', warn ? 9000 : 4500);
          } catch (err) { showError(err); }
        });
        await this.show();
        return;
      }
      if (b.dataset.act === 'admincode') { await openLoginDialog(Number(b.dataset.cid), b.dataset.bot); return; }
      if (b.dataset.act === 'assign') {
        const bot = this.botData.bots.find((x) => x.bot_id === id);
        const sel = $(`[data-assign="${id}"]`);
        const newId = sel.value ? Number(sel.value) : null;
        if (!bot || newId === (bot.assigned_user_id ?? null)) { toast(t('没有变化。')); return; }
        const newName = newId ? (this.botData.users.find((u) => u.id === newId) || {}).username : null;
        const self = t('我自己管理');
        const html = `<p><strong>${esc(bot.bot)}</strong>: ${esc(bot.assigned_username || self)} → <strong>${esc(newName || self)}</strong></p>
          <ul>${newName ? `<li>${t('%s 将可以在面板中操作这个 Bot 的挂卡、跳过列表和游戏时长。', esc(newName))}</li>` : `<li>${t('这个 Bot 不再分给任何朋友。')}</li>`}
          ${bot.active_tasks ? `<li>${t('该 Bot 上不属于新使用者的进行中任务会停止（目前共有 %d 个进行中任务）。', bot.active_tasks)}</li>` : ''}</ul>`;
        if (!await confirmBox(t('修改 Bot 分配'), html, { confirm: t('确认修改') })) { sel.value = bot.assigned_user_id ?? ''; return; }
        await busy(b, async () => {
          try {
            const r = await api('POST', `/api/admin/bots/${id}/assign`, { user_id: newId });
            toast([t('已保存。'), ...(r.warnings || [])].join(' '), 'ok', 6000);
          } catch (err) { showError(err); }
        });
        await this.show();
        return;
      }
      if (b.dataset.act === 'revoke') {
        if (!await confirmBox(t('撤销邀请码'), `<p>${t('撤销后，这个邀请码不能再用于注册。已经注册的账户不受影响。')}</p>`, { confirm: t('撤销'), danger: true })) return;
        await busy(b, async () => { try { await api('POST', `/api/admin/invites/${id}/revoke`); toast(t('已撤销。'), 'ok'); } catch (err) { showError(err); } });
      } else if (b.dataset.act === 'udisable') {
        const n = Number(b.dataset.tasks);
        if (!await confirmBox(t('停用用户'), `<p>${t('停用 %s？', `<strong>${esc(b.dataset.name)}</strong>`)}</p><ul><li>${t('该用户会立即退出登录，且无法再登录。')}</li>
          <li>${n ? t('该用户 %d 个进行中的游戏时长任务会停止，并尝试恢复相关 Bot 的挂卡状态。', n) : t('该用户没有进行中的任务。')}</li>
          <li>${t('该用户的连接和数据会保留，可以重新启用。')}</li></ul>`, { confirm: t('停用'), danger: true })) return;
        await busy(b, async () => {
          try { const r = await api('POST', `/api/admin/users/${id}/disable`); toast([t('已停用。'), ...(r.warnings || [])].join(' '), 'ok', 7000); } catch (err) { showError(err); }
        });
      } else if (b.dataset.act === 'uenable') {
        if (!await confirmBox(t('启用用户'), `<p>${t('重新启用 %s？', `<strong>${esc(b.dataset.name)}</strong>`)}</p>`, { confirm: t('启用') })) return;
        await busy(b, async () => { try { await api('POST', `/api/admin/users/${id}/enable`); toast(t('已启用。'), 'ok'); } catch (err) { showError(err); } });
      }
      await this.show();
    },
  };

  const PAGES = { '': Overview, overview: Overview, login: Login, register: Register, farming: Farming, playtime: Playtime,
    connections: Connections, settings: Settings, admin: Admin };

  async function loadMe() {
    const d = await api('GET', '/api/auth/me');
    S.me = d.user;
    S.csrf = d.csrf_token || null;
    S.prefs = d.prefs || null;
    S.features = d.features || {};
  }

  async function boot() {
    LANG = pickLang();
    try {
      const r = await fetch('/static/i18n.json?v=21', { credentials: 'same-origin' });
      if (r.ok) DICT = await r.json();
    } catch (e) { /* falls back to Chinese */ }
    applyLang();
    try { await loadMe(); } catch (e) { S.me = null; }
    window.addEventListener('hashchange', route);
    document.addEventListener('keydown', modalKeydown);
    document.addEventListener('click', async (e) => {
      const l = e.target.closest('[data-lang]');
      if (l) { if (l.dataset.lang !== LANG) setLang(l.dataset.lang); return; }
      if (e.target.closest('[data-logout]')) { logout(); return; }
      const login = e.target.closest('[data-act="signin"]');
      if (login) {
        const view = S.page;
        await openLoginDialog(Number(login.dataset.cid), login.dataset.bot, { required: login.dataset.input });
        if (S.page === view) await view.refresh();
        return;
      }
      const b = e.target.closest('[data-act="idleedit"]');
      if (!b) return;
      if (await openBotSettings(Number(b.dataset.cid), b.dataset.bot) && S.page && S.page.refresh) S.page.refresh();
    });
    new MutationObserver(queueTickers).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', queueTickers);
    document.addEventListener('toggle', (e) => {
      queueTickers();
      const el = e.target;
      if (!el.matches || !el.matches('details[data-key]')) return;
      if (el.open) openLists.add(el.dataset.key); else openLists.delete(el.dataset.key);
    }, true);
    document.addEventListener('error', (e) => {
      const id = e.target.dataset?.cover;
      if (id) { noCover.add(id); e.target.remove(); }
    }, true);
    document.addEventListener('visibilitychange', autoRefresh);
    setInterval(autoRefresh, 15000);
    route();
  }
  boot();
})();

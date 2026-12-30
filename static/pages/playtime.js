import { S, openLists } from '../core/state.js';
import { $, $$, esc } from '../core/dom.js';
import { LANG, t, sep } from '../core/i18n.js';
import { api } from '../core/api.js';
import { fmtDur, gameHtml, gameName, newKey, targetText } from '../core/format.js';
import { parseAppId, parseMany } from '../core/appid.js';
import { confirmBox } from '../core/modal.js';
import { tickerName, cover, FARM_KIND, meta, drops, badge, assignedTag, toast, errText, busy, head, matches } from '../core/ui.js';
import { ICONS } from '../core/icons.js';
import { route, refreshView } from '../core/router.js';
import { isMine, friendsFold, hasBot, renderNewBotButton, loginButton, setupGuide } from '../bots.js';
import { STATUS_TABS, activity, taskRow, stopTasks } from '../tasks.js';
import { helpBox, HELP } from '../help.js';
import { openNewBotDialog } from '../dialogs/new-bot.js';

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

export const Playtime = {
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
        <label class="check"><input type="checkbox" id="pf"> ${t('先暂停挂卡，现在就开始挂时长（任务都结束后自动恢复挂卡）')}</label></div>` : ''}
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
    await refreshView(this, $('#tasks', this.root), () => api('GET', path), (d) => this.renderTasks(d), path);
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
    const note = !this.playingError ? '' : `<div class="note warn">${this.playing ? `${t('没能更新，下面是上次的内容。')} ` : ''}${esc(this.playingError)}</div>`;
    $('#nowp', this.root).innerHTML = note + (this.playing ? nowPlayingHtml(this.playing, this.query) : '');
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

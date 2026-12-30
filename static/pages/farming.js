import { S, openLists } from '../core/state.js';
import { $, $$, esc } from '../core/dom.js';
import { t, sep } from '../core/i18n.js';
import { api } from '../core/api.js';
import { fmtDur, gameHtml, gameName } from '../core/format.js';
import { openModal, confirmBox } from '../core/modal.js';
import { gameList, FARM_KIND, noTargetsHtml, drops, badge, assignedTag, toast, errText, showError, busy, resultsHtml, head } from '../core/ui.js';
import { refreshView } from '../core/router.js';
import { isMine, friendsFold, renderNewBotButton } from '../bots.js';
import { helpBox, HELP } from '../help.js';
import { openLoginDialog } from '../dialogs/steam-login.js';
import { openNewBotDialog } from '../dialogs/new-bot.js';
import { openSkip } from '../dialogs/skip-list.js';

export const Farming = {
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
    if (b.online) {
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
    if (b.online || b.keep_running) more.push(`<button class="btn sm ghost danger" data-act="bot_stop" data-key="${k}">${t('停止 Bot')}</button>`);
    if (b.deletable) more.push(`<button class="btn sm ghost danger" data-act="delbot" data-key="${k}">${t('删除 Bot')}</button>`);
    const pt = f.paused && b.playtime.resume_farming ? `<div class="note">${t('为时长任务暂停了挂卡，任务都结束后会自动恢复。')}</div>` : '';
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
      let skipText;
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
    } else if (act === 'farm_stop') {
      ok = await confirmBox(t('停止挂卡'), `<p>${t('停止 %s 的经典卡牌挂机？', who)}</p>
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
      <p class="muted">${t('以这次选择为准：时长任务结束时，不会再自动改变挂卡状态。')}</p>`,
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

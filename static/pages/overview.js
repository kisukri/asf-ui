import { S } from '../core/state.js';
import { $, esc } from '../core/dom.js';
import { t, sep } from '../core/i18n.js';
import { api } from '../core/api.js';
import { fmtDur, gameName } from '../core/format.js';
import { tickerName, cover, gameList, FARM_KIND, meta, drops, badge, errText, busy, head } from '../core/ui.js';
import { refreshView } from '../core/router.js';
import { demoHtml } from '../demo.js';
import { isMine, hasBot, loginButton, startLink, setupGuide } from '../bots.js';
import { runningGames, stopTasks } from '../tasks.js';
import { openNewBotDialog } from '../dialogs/new-bot.js';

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
export function splitAt(heights, rest = 0) {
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

export const Overview = {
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
        $(`[data-more="${CSS.escape(key)}"]`, root)?.focus({ preventScroll: true });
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
      : `<button class="more" data-act="more" data-more="${esc(key)}" aria-expanded="${open}">${open ? t('收起') : t('显示全部 %d 个', list.length)}</button>`];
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

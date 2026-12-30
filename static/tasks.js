import { S } from './core/state.js';
import { esc } from './core/dom.js';
import { t } from './core/i18n.js';
import { api } from './core/api.js';
import { fmtDur, fmtTime, gameHtml } from './core/format.js';
import { openModal, confirmBox } from './core/modal.js';
import { tickerName, cover, TASK_KIND, meta, badge, toast, showError, busy, resultsHtml } from './core/ui.js';
import { startLink } from './bots.js';

export const STATUS_TABS = [['running', '运行中'], ['queued', '排队中'], ['completed', '已完成'], ['stopped', '已停止'], ['failed', '失败']];
export const activity = (task) => task.status === 'running' || task.status === 'queued';

// what is running right now: playtime tasks, card farming, and games set in asf itself
export function runningGames(tasks, bots) {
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

export function taskRow(x, selected, grouped) {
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

export async function stopTasks(btn, ts) {
  if (!ts.length) return false;
  const ok = await confirmBox(ts.length > 1 ? t('停止 %d 个任务', ts.length) : t('停止任务'), `<ul>${ts.map((x) =>
    `<li>${gameHtml(x.app_id, x.app_name)}${meta(esc(x.bot), S.manyConns && esc(x.connection.name), t('已挂 %s', fmtDur(x.elapsed_seconds)))}</li>`).join('')}</ul>
    <p class="muted">${t('已挂的时长会保留在记录里。为这些任务暂停的挂卡，会在任务都结束后自动恢复。')}</p>`,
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

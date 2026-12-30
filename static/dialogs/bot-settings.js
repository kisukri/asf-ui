import { S } from '../core/state.js';
import { $, esc } from '../core/dom.js';
import { t, sep } from '../core/i18n.js';
import { api } from '../core/api.js';
import { fmtDur, gameHtml } from '../core/format.js';
import { parseMany } from '../core/appid.js';
import { openModal, confirmBox } from '../core/modal.js';
import { toast, showError, busy } from '../core/ui.js';

const ONLINE_STATUS = ['离线', '在线', '忙碌', '离开', '打盹', '想交易', '想玩游戏', '隐身'];
const TASK_HINT = '删掉带“任务”标记的游戏，会同时停止它的时长任务。';

export async function openBotSettings(connectionId, botName) {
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
      <div class="field"><label for="sa">${t('挂时长的游戏')} <span class="muted small" id="sgc"></span></label><div class="chips" id="sg"></div>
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

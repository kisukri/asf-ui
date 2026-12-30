import { $, $$, esc } from '../core/dom.js';
import { t, sep } from '../core/i18n.js';
import { api } from '../core/api.js';
import { gameHtml } from '../core/format.js';
import { parseMany } from '../core/appid.js';
import { openModal, confirmBox } from '../core/modal.js';
import { toast, errText, showError, busy, resultsHtml } from '../core/ui.js';

export async function openSkip(connectionId, bot) {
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

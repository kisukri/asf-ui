import { S } from '../core/state.js';
import { $, $$, esc } from '../core/dom.js';
import { LANG, t, sep } from '../core/i18n.js';
import { api } from '../core/api.js';
import { fmtTime, fmtDate } from '../core/format.js';
import { openModal, confirmBox } from '../core/modal.js';
import { TASK_KIND, CONN_KIND, badge, toast, showError, busy, head } from '../core/ui.js';
import { refreshView } from '../core/router.js';
import { STATUS_TABS } from '../tasks.js';
import { openLoginDialog } from '../dialogs/steam-login.js';
import { openNewBotDialog } from '../dialogs/new-bot.js';
import { actionText, outcomeText } from '../audit.js';

export const Admin = {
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
    }, tab);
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
        <li>${t('Bot 从 ASF 中消失几分钟后，分配会自动取消；之后出现的同名 Bot 需要重新分配。')}</li></ul></details>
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
        <li>${n ? t('该用户 %d 个进行中的游戏时长任务会停止。', n) : t('该用户没有进行中的任务。')}</li>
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

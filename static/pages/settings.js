import { S } from '../core/state.js';
import { $, esc } from '../core/dom.js';
import { t, langSwitch } from '../core/i18n.js';
import { api } from '../core/api.js';
import { fmtTime, fmtDate } from '../core/format.js';
import { confirmBox } from '../core/modal.js';
import { toast, showError, busy, head } from '../core/ui.js';
import { actionText, outcomeText } from '../audit.js';

export const Settings = {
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
          <div class="field"><label for="ph">${t('默认目标时长')}</label><div class="inline">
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

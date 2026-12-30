import { S, openLists } from '../core/state.js';
import { $, esc } from '../core/dom.js';
import { t, sep } from '../core/i18n.js';
import { api } from '../core/api.js';
import { fmtTime } from '../core/format.js';
import { openModal, confirmBox } from '../core/modal.js';
import { CONN_KIND, meta, badge, toast, showError, busy, head } from '../core/ui.js';
import { ICONS } from '../core/icons.js';
import { refreshView } from '../core/router.js';
import { helpBox, HELP } from '../help.js';

export const Connections = {
  needs: 'user_connections',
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
          <div id="esame" hidden><label class="check"><input type="checkbox" id="es"> ${t('还是同一台 ASF，只是地址变了')}</label>
            <div class="help">${t('不勾选时按换了一台 ASF 处理：会收回 Bot 的分配、停止进行中的任务，并从旧 ASF 里删掉面板加的游戏。')}</div></div>
          <div class="field"><label for="ep">${t('新的 IPC 密码')}</label><input id="ep" type="password" maxlength="256" autocomplete="new-password" placeholder="${t('留空表示不修改')}"></div>
          ${c.has_password ? `<label class="check"><input type="checkbox" id="ec"> ${t('清除已保存的 IPC 密码（ASF 未设置密码时使用）')}</label>` : ''}</div>`,
        actions: [{ label: t('取消'), value: null }, {
          label: t('保存'), kind: 'primary', onClick: (btn, close) => busy(btn, async () => {
            try {
              const r = await api('PATCH', `/api/connections/${c.id}`, {
                name: $('#en').value.trim() || null, address: $('#ea').value.trim() || null,
                ipc_password: $('#ep').value || null, clear_password: !!($('#ec') && $('#ec').checked), same_asf: $('#es').checked,
              });
              const good = r.connection.status === 'ok' || r.connection.status === 'disabled';
              toast(good ? t('已保存。') : t('已保存，测试结果：%s', r.connection.status_text), good ? 'ok' : 'error');
              close(true);
              if (r.warnings?.length) openModal({ title: t('已保存'), body: `<div class="note warn">${r.warnings.map(esc).join('<br>')}</div>` });
            } catch (err) { showError(err); }
          }),
        }],
      });
      $('#ea', m.el).addEventListener('input', (e) => { $('#esame', m.el).hidden = !e.target.value.trim(); });
      await m.done;
    } else if (act === 'disable') {
      const ok = await confirmBox(t('断开连接'), `<p>${t('断开 %s？', `<strong>${esc(c.name)}</strong>`)}</p><ul>
        <li>${t('本网站将不再访问这个 ASF。')}</li>
        <li>${c.active_tasks ? t('正在进行的 %d 个游戏时长任务会停止。', c.active_tasks) : t('没有进行中的时长任务。')}</li>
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
        <li>${c.active_tasks ? t('该连接下的所有游戏时长任务记录也会删除；进行中的 %d 个任务会先停止。', c.active_tasks) : t('该连接下的所有游戏时长任务记录也会删除。')}</li>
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

import { S } from '../core/state.js';
import { $, esc } from '../core/dom.js';
import { t, sep } from '../core/i18n.js';
import { api } from '../core/api.js';
import { openModal } from '../core/modal.js';
import { toast, errText, showError, busy } from '../core/ui.js';
import { CODE_INPUTS, openLoginDialog } from './steam-login.js';

export async function openNewBotDialog(assignUsers) {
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
      <div class="field" role="radiogroup" aria-labelledby="nml"><span class="label" id="nml">${t('登录方式')}</span><div class="seg">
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

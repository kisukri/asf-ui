import { $, $$, esc } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { api } from '../core/api.js';
import { openModal } from '../core/modal.js';
import { toast, errText, showError, busy } from '../core/ui.js';

export const CODE_INPUTS = ['steam_guard', 'two_factor', 'device_confirmation'];

export async function openLoginDialog(connectionId, botName, { mode = 'password', required = null, started = false, result = null } = {}) {
  const ref = { connection_id: connectionId, bot: botName };
  const m = openModal({
    title: t('登录 Steam：%s', botName),
    body: `<div class="lang login-switch" role="group" aria-label="${t('登录方式')}"><button type="button" data-mode="password">${t('密码和验证码')}</button><button type="button" data-mode="qr">${t('扫码')}</button></div>
      <div id="lbox" aria-live="polite"></div>`,
    actions: [{ label: t('关闭'), value: null }, { label: t('提交'), kind: 'primary', onClick: (btn) => submit(btn) }],
  });
  const box = $('#lbox', m.el);
  const submitBtn = $('.modal-foot .primary', m.el);
  let run = 0; // switching modes makes older polls stop
  const alive = (id) => id === run && m.el.isConnected;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const status = () => api('GET', `/api/bots/qr?connection_id=${connectionId}&bot=${encodeURIComponent(botName)}`);
  const loading = (text) => { submitBtn.hidden = true; box.innerHTML = `<div class="loading"><span class="spinner"></span>${text}</div>`; };
  const problem = (html, retry) => {
    submitBtn.hidden = true;
    box.innerHTML = `<div class="note warn">${html}</div>${retry ? `<div class="btn-row"><button class="btn sm" data-again>${t('重试')}</button></div>` : ''}`;
  };
  const success = () => { toast(t('「%s」登录成功。', botName), 'ok'); m.close(true); };

  function codeForm(req, error) {
    const mail = req === 'steam_guard';
    submitBtn.hidden = false;
    box.innerHTML = `<form class="form" id="lform">${error ? `<div class="note err">${esc(error)}</div>` : ''}
      <div class="field"><label for="ck">${t('验证码类型')}</label><select id="ck">
        <option value="two_factor" ${mail ? '' : 'selected'}>${t('手机令牌（Steam App 里的 5 位码）')}</option>
        <option value="steam_guard" ${mail ? 'selected' : ''}>${t('邮箱验证码（Steam 发到邮箱的 5 位码）')}</option></select></div>
      <div class="field"><label for="cv">${t('验证码')}</label><input id="cv" type="text" maxlength="5" autocomplete="one-time-code" autocapitalize="characters" placeholder="${t('5 位字母或数字')}">
        <div class="help">${mail ? t('验证码已发到这个 Steam 账号的邮箱，没看到的话也看看垃圾邮件。') : t('令牌码约 30 秒变一次，请输入最新的。')}</div></div>
      <div><button type="button" class="btn sm ghost" data-again>${t('重新开始登录')}</button></div></form>`;
    $('#lform', box).addEventListener('submit', (e) => { e.preventDefault(); submitBtn.click(); });
    $('#cv', box).focus();
  }
  function accountForm(message, bad, login = '') {
    submitBtn.hidden = false;
    box.innerHTML = `<form class="form" id="lform"><div class="note ${bad ? 'err' : 'warn'}">${esc(message)}</div>
      <div class="field"><label for="al">${t('Steam 账号名')}</label><input id="al" type="text" maxlength="64" autocomplete="off" autocapitalize="none" spellcheck="false" value="${esc(login)}">
        <div class="help">${t('登录 Steam 用的账号名，不是昵称或邮箱。')}</div></div>
      <div class="field"><label for="ap">${t('Steam 密码')}</label><input id="ap" type="password" maxlength="256" autocomplete="new-password">
        <div class="help">${t('会保存在 ASF 的 Bot 配置里（ASF 管理员能看到），本面板不保存。')}</div></div></form>`;
    $('#lform', box).addEventListener('submit', (e) => { e.preventDefault(); submitBtn.click(); });
    // without a visible submit button, Enter needs a hand when there are two fields
    $('#lform', box).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitBtn.click(); } });
    $(login ? '#ap' : '#al', box).focus();
  }
  function afterPassword(r, login) {
    const missing = r.required_input === 'login' || r.required_input === 'password';
    if (r.online) success();
    else if (CODE_INPUTS.includes(r.required_input)) codeForm(r.required_input);
    else if ((missing || r.rejected) && r.can_edit) accountForm(missing ? t('这个 Bot 没有保存账号密码，请填写，或改用扫码登录。') : t('Steam 没有接受这次登录，多半是账号名或密码不对，请重新填写。'), !missing, login);
    else if (missing) problem(t('这个 Bot 没有保存账号密码，请改用扫码登录。'), false);
    else if (r.rejected) problem(t('Steam 没有接受这个 Bot 的账号名或密码，请联系管理员修改，或改用扫码登录。'), false);
    else problem(t('没能登录。Steam 可能暂时限制了登录，请过几分钟再试。'), true);
  }
  async function password(fresh, account) {
    const id = ++run;
    if (!fresh && result) { afterPassword(result); return; }
    if (!fresh && CODE_INPUTS.includes(required)) { codeForm(required); return; }
    loading(t('正在用密码登录 Steam…'));
    try {
      const r = await api('POST', '/api/bots/password-start', { ...ref, ...account });
      if (alive(id)) afterPassword(r, account && account.steam_login);
    } catch (err) { if (alive(id)) problem(esc(errText(err)), true); }
  }
  async function submit(btn) {
    if ($('#al', box)) {
      const account = { steam_login: $('#al', box).value.trim(), steam_password: $('#ap', box).value };
      if (!account.steam_login || !account.steam_password) { toast(t('请填写 Steam 账号名和密码。'), 'error'); return; }
      await password(true, account);
      return;
    }
    const kind = $('#ck', box).value, code = $('#cv', box).value.trim();
    if (!/^[A-Za-z0-9]{5}$/.test(code)) { toast(t('验证码应为 5 位字母或数字。'), 'error'); return; }
    const id = ++run;
    await busy(btn, async () => {
      try { await api('POST', '/api/bots/code', { ...ref, kind, code }); } catch (err) { showError(err); return; }
      loading(t('正在登录，请稍等…'));
      for (let i = 0; i < 20; i++) {
        await pause(2000);
        if (!alive(id)) return;
        let s;
        try { s = await status(); } catch (err) { continue; }
        if (!alive(id)) return;
        if (s.online) { success(); return; }
        if (i >= 2 && !s.keep_running) {
          codeForm(CODE_INPUTS.includes(s.required_input) ? s.required_input : kind, t('没有登录成功，验证码可能不对或已过期，请输入最新的码。'));
          return;
        }
      }
      problem(t('Steam 还没有回应，可以过一会儿刷新页面看看。'), true);
    });
  }
  async function qr(already) {
    const id = ++run;
    loading(t('正在生成二维码…'));
    if (!already) {
      try { await api('POST', '/api/bots/qr-start', ref); } catch (err) { if (alive(id)) problem(esc(errText(err)), false); return; }
    }
    const began = Date.now();
    let shown = '';
    while (alive(id) && Date.now() - began < 5 * 60000) {
      await pause(shown ? 3000 : 1500);
      if (!alive(id)) return;
      let s;
      try { s = await status(); } catch (err) { continue; }
      if (!alive(id)) return;
      if (s.online) { success(); return; }
      if (s.qr && s.qr !== shown) {
        shown = s.qr;
        box.innerHTML = `<img class="qr" src="${s.qr}" alt="QR">
          <p class="muted small center">${t('打开手机 Steam App → 右下角“Steam 令牌” → “扫描二维码”。二维码会定期更新，页面会自动刷新。')}</p>`;
      } else if (!shown && Date.now() - began > 30000) {
        problem(t('ASF 没有给出二维码。可以重试，或改用密码和验证码登录。'), true);
        return;
      }
    }
    if (alive(id)) problem(t('二维码已过期。'), true);
  }
  function show(next, opts = {}) {
    mode = next;
    $$('[data-mode]', m.el).forEach((x) => { const on = x.dataset.mode === mode; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
    if (mode === 'qr') qr(opts.already); else password(opts.fresh);
  }
  m.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (b) { if (b.dataset.mode !== mode) show(b.dataset.mode, { fresh: true }); return; }
    if (e.target.closest('[data-again]')) show(mode, { fresh: true });
  });
  show(mode, { already: started });
  return m.done;
}

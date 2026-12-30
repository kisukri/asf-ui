import { S } from '../core/state.js';
import { $, esc } from '../core/dom.js';
import { t, langSwitch } from '../core/i18n.js';
import { api, loadMe } from '../core/api.js';
import { copyright, toast, errText, busy } from '../core/ui.js';
import { brand } from '../core/icons.js';

function authShell(inner) {
  return `<div class="auth"><div class="auth-top"><span class="brand">${brand}</span>${langSwitch()}</div>
    <div class="auth-body">${inner}<div id="demo-slot"></div></div><div class="auth-foot">${copyright()}</div></div>`;
}

export const Login = {
  async render(root) {
    root.innerHTML = authShell(`<form class="card form" id="f" novalidate>
      <div><h1>${t('登录')}</h1><p class="sub">${t('请用面板账号登录。进入后再连接 Steam。')}</p></div>
      <div class="field"><label for="u">${t('用户名')}</label><input id="u" type="text" autocomplete="username" required maxlength="64"></div>
      <div class="field"><label for="p">${t('密码')}</label><input id="p" type="password" autocomplete="current-password" required maxlength="128"></div>
      <div id="msg" role="alert"></div>
      <button class="btn primary block" type="submit">${t('登录')}</button>
      <div class="alt">${t('有邀请码？')} <a href="#/register">${t('注册账户')}</a></div></form>`);
    $('#f').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('button[type=submit]', e.target);
      await busy(btn, async () => {
        try {
          await api('POST', '/api/auth/login', { username: $('#u').value.trim(), password: $('#p').value });
          await loadMe();
          location.hash = '#/';
        } catch (err) {
          if (this === S.page) $('#msg').innerHTML = `<div class="note err">${esc(errText(err))}</div>`;
        }
      });
    });
    $('#u').focus();
  },
};

export const Register = {
  async render(root) {
    root.innerHTML = authShell(`<form class="card form" id="f" novalidate>
      <div><h1>${t('注册账户')}</h1><p class="sub">${t('需要管理员发放的邀请码')}</p></div>
      <div class="field"><label for="c">${t('邀请码')}</label><input id="c" type="text" autocomplete="off" maxlength="64" required>
        <div class="help">${t('邀请码只用于获得注册资格，不是登录密码，也不会关联你的 Steam 账号。')}</div></div>
      <div class="field"><label for="u">${t('用户名')}</label><input id="u" type="text" autocomplete="username" maxlength="32" required>
        <div class="help">${t('3–32 位，可用字母、数字、下划线、短横线或中文。')}</div></div>
      <div class="field"><label for="p">${t('密码')}</label><input id="p" type="password" autocomplete="new-password" maxlength="128" required>
        <div class="help">${t('至少 10 个字符。不要使用你的 Steam 密码。')}</div></div>
      <div class="field"><label for="p2">${t('确认密码')}</label><input id="p2" type="password" autocomplete="new-password" maxlength="128" required></div>
      <div id="msg" role="alert"></div>
      <button class="btn primary block" type="submit">${t('注册并登录')}</button>
      <div class="alt">${t('已有账户？')} <a href="#/login">${t('登录')}</a></div></form>`);
    $('#f').addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = $('#msg');
      if ($('#p').value !== $('#p2').value) { msg.innerHTML = `<div class="note err">${t('两次输入的密码不一致。')}</div>`; return; }
      await busy($('button[type=submit]', e.target), async () => {
        try {
          await api('POST', '/api/auth/register', { invite_code: $('#c').value, username: $('#u').value.trim(), password: $('#p').value });
          await loadMe();
          toast(t('注册成功，欢迎！'), 'ok');
          location.hash = '#/';
        } catch (err) {
          msg.innerHTML = `<div class="note err">${esc(errText(err))}</div>`;
        }
      });
    });
  },
};

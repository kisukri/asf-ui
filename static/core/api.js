import { S } from './state.js';
import { LANG, t } from './i18n.js';

const isTimeout = (e) => e?.name === 'TimeoutError';
// Writes can wait on ASF reloading a bot; reads give up sooner so auto refresh can go on.
const TIMEOUT = { read: 60000, write: 180000 };

export async function api(method, path, body) {
  const opt = { method, credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Lang': LANG } };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  if (method !== 'GET' && S.csrf) opt.headers['X-CSRF-Token'] = S.csrf;
  opt.signal = AbortSignal.timeout(method === 'GET' ? TIMEOUT.read : TIMEOUT.write);
  const failed = (e) => ({ message: !isTimeout(e) ? t('网络连接失败，请检查网络后重试。')
    : method === 'GET' ? t('服务器太久没有回应，请稍后再试。') : t('服务器太久没有回应，操作可能已经生效，请刷新后确认。') });
  let res;
  try {
    res = await fetch(path, opt);
  } catch (e) {
    throw failed(e);
  }
  let data = null;
  try { data = await res.json(); } catch (e) {
    if (res.ok) throw failed(e);
  }
  if (!res.ok) {
    const err = (data && data.error) || { message: t('请求失败（%d）', res.status) };
    err.status = res.status;
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      S.me = null;
      S.csrf = null;
      location.hash = '#/login';
    }
    throw err;
  }
  return data;
}

export async function loadMe() {
  const d = await api('GET', '/api/auth/me');
  S.me = d.user;
  S.csrf = d.csrf_token || null;
  S.prefs = d.prefs || null;
  S.features = d.features || {};
}

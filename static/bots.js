import { S, openLists } from './core/state.js';
import { $, esc } from './core/dom.js';
import { t, sep } from './core/i18n.js';
import { api } from './core/api.js';
import { ICONS } from './core/icons.js';

// the admin's own accounts; friends' are kept apart
export const isMine = (b) => !b.assigned_to || b.assigned_to === S.me.username;

export function friendsFold(key, count, html, open) {
  return count ? `<details class="friends-fold" data-key="${esc(key)}" ${open || openLists.has(key) ? 'open' : ''}><summary>${t('别的账号')} <span class="muted">${count}</span></summary>${html}</details>` : '';
}

export const hasBot = (x) => x.enabled && x.bots.length > 0;
const canCreate = (info) => info?.hosts.length && (info.quota < 0 || info.used < info.quota);
const newBotButton = (kind = 'sm') => `<button class="btn ${kind}" data-act="newbot">${ICONS.plus}${t('新建 Bot')}</button>`;

export async function renderNewBotButton(view) {
  const slot = $('#newbotbtn', view.root);
  if (!slot) return;
  try {
    const info = await api('GET', '/api/bots/mine');
    if (view === S.page) slot.innerHTML = canCreate(info) ? newBotButton() : '';
  } catch (err) { /* Creating another bot is optional. */ }
}

export const loginButton = (cid, bot, required) => `<button class="btn primary sm" data-act="signin" data-cid="${cid}" data-bot="${esc(bot)}" data-input="${esc(required)}">${t('登录 Steam')}</button>`;
export const startLink = (cid, bot) => `#/playtime?new=1&cid=${cid}&bot=${encodeURIComponent(bot)}`;

export function setupGuide(targets, info) {
  const own = targets.filter((x) => x.owned);
  const connected = own.some((x) => x.enabled && x.status === 'ok');
  const create = canCreate(info) && (!S.me.is_admin || connected);
  const editConnection = S.features.user_connections && (S.me.is_admin || own.length > 0);
  const connect = `<a class="btn ${editConnection ? 'primary' : ''}" href="#/connections">${own.length ? t('检查 ASF 连接') : t('添加 ASF 连接')}</a>`;
  let title, copy, action;
  if (info?.pending?.length) {
    title = t('正在确认「%s」是否创建成功', esc(info.pending.join(sep())));
    copy = t('ASF 没有及时回应。面板会自动核对，通常一两分钟就有结果，不用重新创建。');
    action = `<button class="btn primary" data-act="refresh">${t('刷新')}</button>`;
  } else if (create) {
    title = t('添加你的 Steam 账号');
    copy = t('一个 Bot 对应一个 Steam 账号。先给它取名，再按提示登录 Steam。');
    action = newBotButton('primary');
  } else if (connected) {
    title = t('还没有可用的 Bot');
    copy = t('请先在 ASF 中添加 Bot，再重新测试连接以更新列表。');
    action = connect;
  } else if (editConnection) {
    title = own.length ? t('检查 ASF 连接') : t('先连接你的 ASF');
    copy = own.length ? t('请重新启用或测试连接。连接成功后，就能选择已有 Bot 或新建一个。')
      : t('ASF 是负责运行游戏的程序。请先启动 ASF，再填入它的连接地址和 IPC 密码。');
    action = connect;
  } else {
    title = t('请管理员为你分配 Bot');
    copy = t('一个 Bot 对应一个 Steam 账号。把你的面板用户名 %s 告诉管理员，分配完成后刷新这里。', `<strong>${esc(S.me.username)}</strong>`);
    if (info?.quota > info?.used && !info.hosts.length) {
      title = t('请管理员开放新建 Bot');
      copy = t('你还有 %d 个新建额度，但管理员还没有开放可以新建 Bot 的 ASF。', info.quota - info.used);
    }
    action = `<button class="btn primary" data-act="refresh">${t('刷新')}</button>`;
  }
  const steps = [
    [t('登录面板'), true],
    ...(S.me.is_admin ? [[t('连接 ASF'), connected]] : []),
    [t('准备 Steam 账号'), false],
    [t('挂时长或挂卡'), false],
  ];
  const current = steps.findIndex(([, done]) => !done);
  const body = `<h2>${title}</h2><p>${copy}</p><div class="btn-row">${action}
    ${create && connected && !info.pending?.length ? `<a class="btn" href="#/connections">${t('已有 Bot？重新测试连接')}</a>` : ''}
    ${!create && !editConnection && S.features.user_connections ? connect : ''}</div>`;
  return `<ol class="panel setup-steps">${steps.map(([label, done], i) => `<li class="${done ? 'complete' : ''}" ${i === current ? 'aria-current="step"' : ''}>
    <span>${done ? ICONS.check : i + 1}</span><div>${i === current ? body : label}</div></li>`).join('')}</ol>`;
}

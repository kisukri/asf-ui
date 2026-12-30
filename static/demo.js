import { openLists } from './core/state.js';
import { esc } from './core/dom.js';
import { t } from './core/i18n.js';
import { api } from './core/api.js';
import { fmtTime, fmtHours } from './core/format.js';

export function demoHtml(d) {
  if (!d || !d.enabled) return '';
  const p = d.profile;
  const label = `<div class="demo-label">${t('Demo 账号')}</div>`;
  if (!p) return `<div class="demo">${label}<div class="muted">${d.error ? t('暂时连不上 Steam。') : t('正在读取 Steam 资料…')}</div></div>`;
  const avatar = /^\/api\/demo\/avatar\?v=[0-9a-f]+$/.test(p.avatar || '') ? `<img src="${p.avatar}" alt="">` : '';
  const text = p.state === 'in_game' ? t('挂卡/挂机 正常运行中~') : p.state === 'online' ? t('在线，但现在没在挂机') : t('现在没有在挂机');
  const item = (g) => `<li>${g.link ? `<a href="${esc(g.link)}" target="_blank" rel="noopener noreferrer">${esc(g.name)}</a>` : esc(g.name)}
    <span class="muted">${t('%s 小时', fmtHours(g.hours_2wk))}</span></li>`;
  const [first, ...rest] = p.games || [];
  const games = first ? `<div class="demo-games"><h3>${t('近两周在玩')}</h3><ul class="plain">${item(first)}</ul>
    ${rest.length ? `<details data-key="demo" ${openLists.has('demo') ? 'open' : ''}><summary>${t('还有 %d 个', rest.length)}</summary><ul class="plain">${rest.map(item).join('')}</ul></details>` : ''}</div>` : '';
  return `<div class="demo has-profile">
    <div class="demo-who">${avatar}<div><b>${esc(p.name)}</b>
      <a href="${esc(d.profile_url)}" target="_blank" rel="noopener noreferrer">${t('Steam 主页')}</a></div></div>
    <div class="demo-main"><div class="demo-label">${t('Demo 账号当前状态：')}</div>
      <div class="demo-state ${esc(p.state)}">${text}</div>
      ${games}<div class="muted small">${d.stale ? `${t('暂时连不上 Steam，显示的是上次的数据。')} ` : ''}${t('来自 Steam 公开资料，上次更新于 %s', fmtTime(d.checked_at))}</div></div></div>`;
}

export async function loadDemo(el) {
  let d;
  try { d = await api('GET', '/api/demo'); } catch (e) { return; }
  if (el.isConnected) el.innerHTML = demoHtml(d);
}

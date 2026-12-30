import { S, openLists, PAGES } from './core/state.js';
import { LANG, t, loadDict, useLang, pickLang, applyLang } from './core/i18n.js';
import { loadMe } from './core/api.js';
import { modalKeydown } from './core/modal.js';
import { queueTickers, noCover, toast } from './core/ui.js';
import { logout, route, autoRefresh } from './core/router.js';
import { openBotSettings } from './dialogs/bot-settings.js';
import { openLoginDialog } from './dialogs/steam-login.js';
import { Login, Register } from './pages/auth.js';
import { Overview } from './pages/overview.js';
import { Farming } from './pages/farming.js';
import { Playtime } from './pages/playtime.js';
import { Connections } from './pages/connections.js';
import { Settings } from './pages/settings.js';
import { Admin } from './pages/admin.js';

async function setLang(l) {
  try { await loadDict(l); } catch (e) { toast(t('语言文件加载失败，请稍后再试。'), 'error'); return; }
  useLang(l);
  try { localStorage.setItem('lang', l); } catch (e) { /* ignore */ }
  applyLang();
  route();
}

Object.assign(PAGES, { '': Overview, overview: Overview, login: Login, register: Register, farming: Farming, playtime: Playtime,
  connections: Connections, settings: Settings, admin: Admin });

async function boot() {
  useLang(pickLang());
  await Promise.all([
    loadDict(LANG).catch(() => { /* falls back to Chinese */ }),
    loadMe().catch(() => { S.me = null; }),
  ]);
  applyLang();
  window.addEventListener('hashchange', route);
  document.addEventListener('keydown', modalKeydown);
  document.addEventListener('click', async (e) => {
    const l = e.target.closest('[data-lang]');
    if (l) { if (l.dataset.lang !== LANG) setLang(l.dataset.lang); return; }
    if (e.target.closest('[data-logout]')) { logout(); return; }
    const login = e.target.closest('[data-act="signin"]');
    if (login) {
      const view = S.page;
      await openLoginDialog(Number(login.dataset.cid), login.dataset.bot, { required: login.dataset.input });
      if (S.page === view) await view.refresh();
      return;
    }
    const b = e.target.closest('[data-act="idleedit"]');
    if (!b) return;
    if (await openBotSettings(Number(b.dataset.cid), b.dataset.bot) && S.page && S.page.refresh) S.page.refresh();
  });
  new MutationObserver(queueTickers).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', queueTickers);
  document.addEventListener('toggle', (e) => {
    queueTickers();
    const el = e.target;
    if (!el.matches || !el.matches('details[data-key]')) return;
    if (el.open) openLists.add(el.dataset.key); else openLists.delete(el.dataset.key);
  }, true);
  document.addEventListener('error', (e) => {
    const id = e.target.dataset?.cover;
    if (id) { noCover.add(id); e.target.remove(); }
  }, true);
  document.addEventListener('visibilitychange', autoRefresh);
  setInterval(autoRefresh, 15000);
  route();
}

boot();

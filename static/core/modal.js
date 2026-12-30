import { $, $$, esc } from './dom.js';
import { t } from './i18n.js';

export const modals = [];

export function openModal({ title, body = '', wide = false, actions = [{ label: t('关闭'), value: null }] }) {
  const opener = document.activeElement;
  const parent = modals.at(-1)?.el || $('#app');
  const titleId = `modal-title-${modals.length}`;
  const back = document.createElement('div');
  back.className = 'backdrop';
  back.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
    <div class="modal-head"><h2 id="${titleId}">${esc(title)}</h2><button class="btn ghost icon" data-close aria-label="${t('关闭')}">✕</button></div>
    <div class="modal-body">${body}</div>
    <div class="modal-foot">${actions.map((a, i) =>
      `<button class="btn ${a.kind || ''}" data-idx="${i}">${esc(a.label)}</button>`).join('')}</div></div>`;
  document.body.appendChild(back);
  let resolve;
  const done = new Promise((r) => { resolve = r; });
  const close = (v) => {
    if (!back.isConnected) return;
    while (modals.at(-1).el !== back) modals.at(-1).close(null);
    modals.pop();
    back.remove();
    parent.inert = false;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    resolve(v);
  };
  modals.push({ el: back, close });
  parent.inert = true;
  back.addEventListener('click', (e) => {
    if (e.target === back || e.target.closest('[data-close]')) return close(null);
    const b = e.target.closest('.modal-foot [data-idx]');
    if (b) {
      const a = actions[Number(b.dataset.idx)];
      if (a.onClick) a.onClick(b, close); else close(a.value);
    }
  });
  const sheet = $('.modal', back);
  let y0 = null, dy = 0;
  sheet.addEventListener('touchstart', (e) => {
    const top = sheet.getBoundingClientRect().top;
    y0 = window.innerWidth < 700 && (e.target.closest('.modal-head') || e.touches[0].clientY - top < 28) ? e.touches[0].clientY : null;
    dy = 0;
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (y0 == null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    sheet.style.transform = dy ? `translateY(${dy}px)` : '';
  }, { passive: true });
  sheet.addEventListener('touchend', () => {
    if (y0 == null) return;
    y0 = null;
    if (dy > 110) close(null); else sheet.style.transform = '';
  });
  const first = $('.modal-foot .primary', back) || $('.modal-foot .btn', back);
  (first || $('[data-close]', back)).focus({ preventScroll: true });
  return { el: back, body: $('.modal-body', back), close, done };
}

export function modalKeydown(e) {
  const top = modals.at(-1);
  if (!top || e.defaultPrevented) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    top.close(null);
  } else if (e.key === 'Tab') {
    const items = $$('button, input, select, textarea, a[href], [tabindex]', top.el)
      .filter((el) => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length);
    const index = items.indexOf(document.activeElement);
    if (index < 0 || index === (e.shiftKey ? 0 : items.length - 1)) {
      e.preventDefault();
      items.at(e.shiftKey ? -1 : 0)?.focus();
    }
  }
}

export async function confirmBox(title, html, { confirm = t('确认'), danger = false, onConfirm = null } = {}) {
  const m = openModal({
    title, body: html,
    actions: [{ label: t('取消'), value: false }, {
      label: confirm, kind: danger ? 'danger solid' : 'primary',
      onClick: (_, close) => { if (onConfirm) onConfirm(m.el); close(true); },
    }],
  });
  return (await m.done) === true;
}

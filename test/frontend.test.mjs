import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseAppId, parseMany } from '../static/core/appid.js';
import { api, loadMe } from '../static/core/api.js';
import { esc } from '../static/core/dom.js';
import { fmtDur } from '../static/core/format.js';
import { loadDict, t, useLang } from '../static/core/i18n.js';
import { S } from '../static/core/state.js';
import { refreshView } from '../static/core/router.js';
import { runningGames } from '../static/tasks.js';
import { splitAt } from '../static/pages/overview.js';

const json = (status, body) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  useLang('zh');
  globalThis.location = { hash: '#/' };
});

test('app ids come from numbers and store links', () => {
  assert.equal(parseAppId('730'), 730);
  assert.equal(parseAppId('https://store.steampowered.com/agecheck/app/440/?x=1'), 440);
  assert.equal(parseAppId('steam://run/570'), 570);
  for (const bad of ['', '0', 'abc', '4294967296', 'https://example.com/app/1']) assert.equal(parseAppId(bad), null, bad);
  assert.deepEqual(parseMany('730, 440；730\n nope、570'), { ids: [730, 440, 570], bad: ['nope'] });
});

test('everything special is escaped', () => {
  assert.equal(esc(`<a b="c" d='e'>&`), '&lt;a b=&quot;c&quot; d=&#39;e&#39;&gt;&amp;');
  assert.equal(esc(null), '');
});

test('the dictionary is only fetched when needed, and only once', async () => {
  let fetches = 0;
  globalThis.fetch = async (url) => { fetches++; return new Response(await readFile(url)); };
  await loadDict('zh');
  assert.equal(fetches, 0);
  await loadDict('en');
  await loadDict('ja');
  assert.equal(fetches, 1);
  assert.equal(fmtDur(3700), '1 小时 1 分');
  useLang('en');
  assert.equal(t('作用范围：%s 中的 Bot %s。', 'home', 'b1').includes('b1'), true);
  assert.equal(t('没有这句'), '没有这句');
});

test('api errors carry the server message, and a lost session goes to login', async () => {
  globalThis.fetch = async () => json(409, { error: { code: 'x', message: 'nope' } });
  await assert.rejects(api('GET', '/api/x'), { code: 'x', message: 'nope', status: 409 });
  S.me = { id: 1 };
  globalThis.fetch = async () => json(401, { error: { message: 'login' } });
  await assert.rejects(api('GET', '/api/x'));
  assert.equal(S.me, null);
  assert.equal(globalThis.location.hash, '#/login');
});

test('a request that never ends is given up', async () => {
  const real = AbortSignal.timeout;
  const limits = [];
  AbortSignal.timeout = (ms) => { limits.push(ms); return real.call(AbortSignal, 5); };
  globalThis.fetch = (_, { signal }) => new Promise((_resolve, reject) => {
    const alive = setInterval(() => {}, 50); // the timeout's own timer doesn't keep node running
    signal.addEventListener('abort', () => { clearInterval(alive); reject(signal.reason); });
  });
  try {
    await assert.rejects(api('GET', '/api/x'), { message: '服务器太久没有回应，请稍后再试。' });
    await assert.rejects(api('POST', '/api/x', {}), { message: '服务器太久没有回应，操作可能已经生效，请刷新后确认。' });
  } finally { AbortSignal.timeout = real; }
  assert.ok(limits[1] > limits[0], 'writes may wait on ASF');
});

test('writes send the csrf token', async () => {
  const seen = [];
  globalThis.fetch = async (_, opt) => { seen.push(opt.headers['X-CSRF-Token']); return json(200, { user: { id: 1 }, csrf_token: 'tok' }); };
  await loadMe();
  await api('GET', '/api/x');
  await api('POST', '/api/x', {});
  assert.deepEqual(seen, [undefined, undefined, 'tok']);
});

// just enough of an element for refreshView
function fakeElement() {
  const el = { innerHTML: '', stale: null, attrs: {} };
  const button = { addEventListener: (_, fn) => { el.retry = fn; } };
  return Object.assign(el, {
    setAttribute(k, v) { el.attrs[k] = v; },
    remove() { el.parent.stale = null; },
    prepend(x) { x.parent = el; el.stale = x; },
    querySelector: (sel) => (sel.includes('.stale') ? el.stale : button),
  });
}

test('a failed refresh keeps what was already there', async () => {
  globalThis.document = { createElement: fakeElement };
  const view = { refresh() {} };
  S.page = view;
  const target = fakeElement();
  const good = (text) => refreshView(view, target, async () => text, (d) => { target.innerHTML = d; target.stale = null; }, 'a');
  const bad = (key) => refreshView(view, target, async () => { throw { message: 'down' }; }, () => {}, key);

  await bad('a');
  assert.match(target.innerHTML, /down/, 'nothing to keep yet');
  await good('content');
  await bad('a');
  await bad('a');
  assert.equal(target.innerHTML, 'content');
  assert.match(target.stale.innerHTML, /down/);
  await good('newer');
  assert.equal(target.stale, null);
  await bad('b');
  assert.match(target.innerHTML, /down/, 'old content would answer a different question');
  assert.equal(view.pending, null);
});

test('an older refresh never overwrites a newer one', async () => {
  const view = {};
  S.page = view;
  const target = fakeElement();
  let release;
  const slow = refreshView(view, target, () => new Promise((r) => { release = r; }), (d) => { target.innerHTML = d; });
  await refreshView(view, target, async () => 'new', (d) => { target.innerHTML = d; });
  release('old');
  await slow;
  assert.equal(target.innerHTML, 'new');
});

test('running games: a task and its config entry are the same game', () => {
  const now = Date.now() / 1000;
  const task = (app_id, status, updated_at = now) => ({ id: app_id, app_id, app_name: `g${app_id}`, bot: 'b', connection: { id: 1 }, status, updated_at });
  const bot = (state) => [{ connection: { id: 1 }, b: { name: 'b', state, idle_games: [1, 2, 3, 4].map((app_id) => ({ app_id })), farming: { current_games: [{ app_id: 9, cards_remaining: 2 }] } } }];
  const ids = (list) => list.map((g) => g.app_id);
  const tasks = [task(1, 'running'), task(2, 'stopped'), task(3, 'completed', now - 600)];
  assert.deepEqual(ids(runningGames(tasks, bot('idling'))), [1, 3, 4]);
  assert.deepEqual(ids(runningGames(tasks, bot('farming'))), [9, 1]);
});

test('two columns end at about the same height', () => {
  assert.equal(splitAt([5, 1, 1, 1, 1]), 1);
  assert.equal(splitAt([1, 1, 1, 1]), 2);
  assert.equal(splitAt([1, 1, 1], 3), 3);
});

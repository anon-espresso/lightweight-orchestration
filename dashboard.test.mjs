import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { runInNewContext } from 'node:vm';
import { startDashboard } from './dashboard.mjs';

const example = {
  availableMiB: 3072, totalMiB: 16384, limit: 1, reason: 'One worker allowed',
  tasks: [{ title: '<img src=x>', status: 'running' }, { title: 'Tests', status: 'queued' }],
  finished: false,
};

function get(url, options = {}) {
  return new Promise((resolve, reject) => {
    request(url, { agent: false, ...options }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject).end();
  });
}

test('loopback URL is private, unique per run, and read-only', async t => {
  let reads = 0;
  const first = await startDashboard(() => { reads++; return example; });
  t.after(first.close);
  const second = await startDashboard(() => example);
  t.after(second.close);
  const { hostname, origin, pathname } = new URL(first.url);
  assert.equal(hostname, '127.0.0.1');
  assert.notEqual(pathname, new URL(second.url).pathname);
  assert.equal((await get(origin)).status, 404);
  assert.equal((await get(origin + new URL(second.url).pathname)).status, 404);
  assert.equal((await get(first.url + 'state', { headers: { Host: 'other.example' } })).status, 404);
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    assert.equal((await get(first.url + 'state', { method })).status, 405);
  }
  assert.equal(reads, 0);
  await Promise.all([first.close(), first.close()]);
  await assert.rejects(get(first.url), { code: 'ECONNREFUSED' });
});

test('only displays public summary fields and hides internal errors', async t => {
  let snapshot = {
    ...example, token: 'private',
    tasks: example.tasks.map(task => ({ ...task, detail: 'private', result: 'private' })),
  };
  const app = await startDashboard(() => {
    if (!snapshot) throw new Error('private');
    return snapshot;
  });
  t.after(app.close);
  const site = await get(app.url);
  assert.equal(site.status, 200);
  assert.doesNotMatch(site.body, /private|<img src=x>/);
  const nonce = site.body.match(/<script nonce="([^"]+)">/)[1];
  assert.ok(site.headers['content-security-policy'].includes("script-src 'nonce-" + nonce + "'"));
  const data = await get(app.url + 'state');
  assert.deepEqual(JSON.parse(data.body), example);
  assert.equal(data.headers['cache-control'], 'no-store');
  assert.equal(data.headers['access-control-allow-origin'], undefined);
  snapshot = { ...example, tasks: [{ title: 'Test', status: 'private' }], finished: true };
  const changed = JSON.parse((await get(app.url + 'state')).body);
  assert.equal(changed.tasks[0].status, 'uncertain');
  assert.equal(changed.finished, true);
  snapshot = null;
  const failure = await get(app.url + 'state');
  assert.equal(failure.status, 503);
  assert.equal(failure.body, '');
});

test('monitor shows waiting, backs off offline, and stops when hidden or finished', async t => {
  const app = await startDashboard(() => example);
  t.after(app.close);
  const { body } = await get(app.url);
  const script = body.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
  const node = () => ({
    children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren(fragment) { this.children = fragment.children; },
  });
  const elements = Object.fromEntries([...body.matchAll(/ id="([^"]+)"/g)].map(match => [match[1], node()]));
  let snapshot = example, onVisibility, tick, delay, requests = 0;
  const document = {
    createElement: node, createDocumentFragment: node,
    getElementById: key => elements[key],
    addEventListener(name, handler) { if (name === 'visibilitychange') onVisibility = handler; },
  };
  runInNewContext(script, {
    document, AbortSignal,
    async fetch(url) {
      requests++;
      assert.equal(url, 'state');
      return { ok: !!snapshot, json: async () => snapshot };
    },
    setTimeout(handler, ms) { tick = handler; delay = ms; },
    clearTimeout() { tick = undefined; },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements.available.textContent, '3.00 GiB');
  assert.equal(elements.tasks.children[0].children[0].textContent, '<img src=x>');
  assert.equal(elements.tasks.children.length, 2);
  const interval = delay;
  document.hidden = true;
  await onVisibility();
  assert.equal(tick, undefined);
  assert.equal(requests, 1);
  document.hidden = false;
  snapshot = null;
  await onVisibility();
  assert.equal(elements.connection.textContent, 'Disconnected');
  assert.ok(delay > interval);
  snapshot = { ...example, tasks: [{ title: 'Review', status: 'waiting' }] };
  await tick();
  assert.match(elements.headline.textContent, /input needed/i);
  assert.equal(delay, interval);
  snapshot = { ...example, finished: true, tasks: [{ title: 'Review', status: 'completed' }] };
  await tick();
  assert.equal(elements.connection.textContent, 'Finished');
  assert.equal(tick, undefined);
  await onVisibility();
  assert.equal(requests, 4);
});

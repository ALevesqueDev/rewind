import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { rmSync } from 'node:fs';
import { createApp } from '../src/server.js';
import { createDemoRepo, DEMO_FILE } from '../src/demo.js';

let app;
let port;
let repo;

/** Raw HTTP request, so the test controls the Host header. */
const call = (path, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, path, method, headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
    let body = '';
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', reject);
  req.end();
});

before(async () => {
  repo = await createDemoRepo();
  app = createApp(repo, { initial: DEMO_FILE, name: 'demo-shop' });
  port = await app.listen(47470);
});
after(() => {
  app.server.close();
  rmSync(repo, { recursive: true, force: true });
});

test('lists the files and replays the demo history', async () => {
  const files = JSON.parse((await call('/api/files')).body);
  assert.equal(files.repo, 'demo-shop');
  assert.equal(files.initial, DEMO_FILE);
  assert.deepEqual(files.files, [{ path: DEMO_FILE, commits: 7 }]);
  const history = JSON.parse((await call(`/api/history?path=${encodeURIComponent(DEMO_FILE)}`)).body);
  assert.equal(history.commits.length, 7);
  assert.deepEqual(history.commits.map((c) => c.author), ['Ada Lovelace', 'Ada Lovelace', 'Grace Hopper', 'Grace Hopper', 'Ada Lovelace', 'Grace Hopper', 'Ada Lovelace']);
});

test('only replays tracked files: other paths are refused, git never sees them', async () => {
  for (const path of ['../../etc/passwd', 'src/missing.js', '--output=/tmp/x', 'HEAD:src/cart.js']) {
    assert.equal((await call(`/api/history?path=${encodeURIComponent(path)}`)).status, 404, path);
  }
});

test('serves the page with a strict Content Security Policy', async () => {
  const page = await call('/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'self'/);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
});

test('refuses requests addressed to another host name (DNS rebinding)', async () => {
  assert.equal((await call('/api/files', { headers: { Host: 'evil.example' } })).status, 421);
});

test('is read-only and never serves files outside the public folder', async () => {
  assert.equal((await call('/api/files', { method: 'POST' })).status, 405);
  assert.equal((await call('/..%2Fpackage.json')).status, 403);
  assert.equal((await call('/missing.js')).status, 404);
});

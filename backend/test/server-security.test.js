import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createAppServer,
  isAuthorized,
  resolveCorsOrigin,
  validateStartupConfig
} from '../src/server.js';

async function withServer(env, fn) {
  const server = createAppServer({ env, reloadEnv: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn({ baseUrl, port });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('validateStartupConfig requires SIDEBUYSIDE_TOKEN or CLOUD_RUN_IAM_AUTH on Cloud Run', () => {
  assert.equal(validateStartupConfig({}).ok, true);
  assert.equal(validateStartupConfig({ K_SERVICE: 'sidebuyside' }).ok, false);
  assert.equal(validateStartupConfig({ K_SERVICE: 'sidebuyside', SIDEBUYSIDE_TOKEN: '   ' }).ok, false);
  assert.equal(validateStartupConfig({ K_SERVICE: 'sidebuyside', SIDEBUYSIDE_TOKEN: 's3cr3t' }).ok, true);
  assert.equal(validateStartupConfig({ K_SERVICE: 'sidebuyside', CLOUD_RUN_IAM_AUTH: 'true' }).ok, true);
});

test('isAuthorized enforces bearer token and fails closed on Cloud Run without auth config', () => {
  assert.equal(isAuthorized({ headers: {} }, {}), true);
  assert.equal(isAuthorized({ headers: {} }, { K_SERVICE: 'sidebuyside' }), false);
  assert.equal(isAuthorized({ headers: {} }, { SIDEBUYSIDE_TOKEN: 'tok-123' }), false);
  assert.equal(isAuthorized({ headers: { authorization: 'Bearer wrong' } }, { SIDEBUYSIDE_TOKEN: 'tok-123' }), false);
  assert.equal(isAuthorized({ headers: { authorization: 'Bearer tok-123' } }, { SIDEBUYSIDE_TOKEN: 'tok-123' }), true);
});

test('resolveCorsOrigin narrows allowed origins locally and on Cloud Run', () => {
  const localReq = (origin) => ({ headers: { origin, host: '127.0.0.1:8080' } });
  assert.equal(resolveCorsOrigin(localReq('http://localhost:5173'), {}).allowed, true);
  assert.equal(resolveCorsOrigin(localReq('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), {}).allowed, true);
  assert.equal(resolveCorsOrigin(localReq('https://evil.example'), {}).allowed, false);

  const cloudEnv = {
    K_SERVICE: 'sidebuyside',
    SIDEBUYSIDE_TOKEN: 'tok',
    CORS_ALLOWED_ORIGINS: 'https://app.example.com,chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  };
  const cloudReq = (origin) => ({ headers: { origin, host: 'service-abc.run.app' } });
  assert.equal(resolveCorsOrigin(cloudReq('https://app.example.com'), cloudEnv).allowed, true);
  assert.equal(resolveCorsOrigin(cloudReq('chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'), cloudEnv).allowed, true);
  assert.equal(resolveCorsOrigin(cloudReq('https://service-abc.run.app'), cloudEnv).allowed, true);
  assert.equal(resolveCorsOrigin(cloudReq('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), cloudEnv).allowed, false);
  assert.equal(resolveCorsOrigin(cloudReq('http://localhost:5173'), cloudEnv).allowed, false);
  assert.equal(resolveCorsOrigin(cloudReq('https://evil.example'), cloudEnv).allowed, false);
});

test('HTTP server rejects disallowed CORS preflight, never sends wildcard ACAO, and sets security headers', async () => {
  const env = {
    K_SERVICE: 'sidebuyside',
    SIDEBUYSIDE_TOKEN: 'cloud-secret',
    CORS_ALLOWED_ORIGINS: 'https://trusted.example'
  };
  await withServer(env, async ({ baseUrl }) => {
    const badPreflight = await fetch(`${baseUrl}/api/chat`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' }
    });
    assert.equal(badPreflight.status, 403);
    assert.equal(badPreflight.headers.get('access-control-allow-origin'), null);

    const goodPreflight = await fetch(`${baseUrl}/api/chat`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://trusted.example' }
    });
    assert.equal(goodPreflight.status, 204);
    assert.equal(goodPreflight.headers.get('access-control-allow-origin'), 'https://trusted.example');
    assert.equal(goodPreflight.headers.get('vary'), 'Origin');

    const unauth = await fetch(`${baseUrl}/health`, {
      headers: { Origin: 'https://trusted.example' }
    });
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(unauth.headers.get('x-frame-options'), 'DENY');
  });
});

test('Cloud Run mode isolates vector memory and disables shared persistent /api/history endpoints', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sbs-cloud-sec-'));
  const vectorPath = path.join(tmpDir, 'should-not-exist.json');
  const env = {
    K_SERVICE: 'sidebuyside',
    SIDEBUYSIDE_TOKEN: 'cloud-secret',
    VECTOR_STORE_PATH: vectorPath
  };
  const auth = { Authorization: 'Bearer cloud-secret', 'Content-Type': 'application/json' };

  try {
    await withServer(env, async ({ baseUrl }) => {
      const healthRes = await fetch(`${baseUrl}/health`, { headers: auth });
      assert.equal(healthRes.status, 200);
      const health = await healthRes.json();
      assert.equal(health.memory.mode, 'ephemeral-per-request');

      const syncRes = await fetch(`${baseUrl}/api/history/sync`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ items: [], shelfHistory: [] })
      });
      assert.equal(syncRes.status, 501);

      const statsRes = await fetch(`${baseUrl}/api/history/stats`, { headers: auth });
      assert.equal(statsRes.status, 501);

      const delRes = await fetch(`${baseUrl}/api/history`, { method: 'DELETE', headers: auth });
      assert.equal(delRes.status, 501);

      const chatRes = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          history: [{ role: 'user', content: 'hi' }],
          items: [{ id: '1', name: 'Test Mug', price: 12, currency: 'USD' }]
        })
      });
      assert.equal(chatRes.status, 200);

      let exists = true;
      try {
        await fs.access(vectorPath);
      } catch {
        exists = false;
      }
      assert.equal(exists, false, 'Cloud Run chat must not create a shared on-disk vector store');
    });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

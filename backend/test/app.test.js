import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { testConfig } from './helpers.js';

async function buildTestApp(overrides = {}) {
  const config = testConfig({
    FRONTEND_DIST: './__missing_frontend_dist__',
    ...overrides,
  });
  const pool = {
    query: async () => ({ rows: [{ count: 0 }] }),
    connect: async () => {
      throw new Error('database should not be used in this test');
    },
    end: async () => {},
  };
  const storage = {
    mediaDirectory: config.mediaDirectory,
    ensureDirectories: async () => {},
  };
  const vk = {
    usersGet: async () => [],
    groupsIsMember: async () => true,
  };
  const max = null;
  const app = await buildApp({ config, pool, vk, max, storage, logger: false });
  return app;
}

test('helmet allows VK iframes and omits X-Frame-Options', async () => {
  const app = await buildTestApp();
  try {
    const response = await app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['x-frame-options'], undefined);
    const csp = String(response.headers['content-security-policy'] || '');
    assert.match(csp, /frame-ancestors 'self' https:\/\/vk\.com https:\/\/\*\.vk\.com/);
    assert.match(csp, /https:\/\/vk\.ru/);
    assert.match(csp, /https:\/\/\*\.vk\.ru/);
    assert.match(csp, /https:\/\/\*\.vk\.me/);
    assert.match(csp, /https:\/\/\*\.vk-apps\.com/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /style-src 'self' 'unsafe-inline'/);
    assert.match(csp, /img-src [^;]*https:\/\/\*\.userapi\.com/);
    assert.match(csp, /img-src [^;]*https:\/\/\*\.vkuserphoto\.ru/);
    assert.match(csp, /img-src [^;]*https:\/\/\*\.vk\.com/);
    assert.match(csp, /connect-src 'self'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /base-uri 'self'/);
  } finally {
    await app.close();
  }
});

test('unknown API routes including /api return JSON 404', async () => {
  const app = await buildTestApp();
  try {
    for (const url of ['/api', '/api/', '/api/unknown']) {
      const response = await app.inject({ method: 'GET', url });
      assert.equal(response.statusCode, 404, url);
      assert.deepEqual(response.json(), { code: 'not_found', message: 'Route not found' });
    }
  } finally {
    await app.close();
  }
});

test('@fastify/static serves the SPA index while API 404 stays JSON', async () => {
  const staticDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-vk-static-'));
  await fs.writeFile(path.join(staticDirectory, 'index.html'), '<!doctype html><div id="root"></div>');
  const app = await buildTestApp({ FRONTEND_DIST: staticDirectory });
  try {
    const spa = await app.inject({ method: 'GET', url: '/listing-route' });
    assert.equal(spa.statusCode, 200);
    assert.match(String(spa.headers['content-type']), /text\/html/);
    assert.match(spa.body, /id="root"/);

    const api = await app.inject({ method: 'GET', url: '/api' });
    assert.equal(api.statusCode, 404);
    assert.equal(api.json().code, 'not_found');
  } finally {
    await app.close();
    await fs.rm(staticDirectory, { recursive: true, force: true });
  }
});

test('pre-auth IP limiter applies REQUESTS_PER_MINUTE and excludes health checks', async () => {
  const app = await buildTestApp({ REQUESTS_PER_MINUTE: '10' });
  try {
    for (let index = 0; index < 15; index += 1) {
      const health = await app.inject({ method: 'GET', url: '/api/health' });
      assert.equal(health.statusCode, 200);
    }
    for (let index = 0; index < 10; index += 1) {
      const response = await app.inject({ method: 'GET', url: '/api/unknown' });
      assert.equal(response.statusCode, 404);
    }
    const limited = await app.inject({ method: 'GET', url: '/api/unknown' });
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().code, 'quota.exceeded');
  } finally {
    await app.close();
  }
});

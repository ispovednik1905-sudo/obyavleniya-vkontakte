import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

const base = {
  DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
};

const production = {
  ...base,
  NODE_ENV: 'production',
  VK_APP_ID: '123456',
  VK_APP_SECRET: 'secret',
  VK_ACCESS_TOKEN: 'token',
  VK_GROUP_ID: '777',
  VK_MINI_APP_URL: 'https://vk.com/app123456',
  ADMIN_TOKEN: 'admin-token-with-at-least-32-characters',
  CORS_ORIGINS: 'https://example.com',
};

test('NODE_ENV is mandatory', () => {
  assert.throws(() => loadConfig({ ...base }), /NODE_ENV is required/);
});

test('unknown NODE_ENV is rejected', () => {
  assert.throws(() => loadConfig({ ...base, NODE_ENV: 'prod' }), /NODE_ENV must be one of/);
});

test('production requires VK and admin configuration', () => {
  assert.throws(() => loadConfig({ ...base, NODE_ENV: 'production' }), /VK_APP_ID is required/);
  assert.throws(
    () => loadConfig({ ...production, VK_APP_SECRET: '' }),
    /VK_APP_SECRET is required/
  );
  assert.throws(
    () => loadConfig({ ...production, ADMIN_TOKEN: 'short' }),
    /ADMIN_TOKEN must contain at least 32 characters/
  );
});

test('ALLOW_DEV_AUTH is forbidden in production', () => {
  assert.throws(
    () => loadConfig({ ...production, ALLOW_DEV_AUTH: 'true' }),
    /ALLOW_DEV_AUTH cannot be enabled in production/
  );
});

test('development config gets sane defaults', () => {
  const config = loadConfig({ ...base, NODE_ENV: 'development' });
  assert.equal(config.port, 3000);
  assert.equal(config.vkLaunchMaxAgeSeconds, 24 * 3600);
  assert.equal(config.privacyVersion, '2026-12-01');
  assert.equal(config.quotas.listingsPerDay, 20);
  assert.equal(config.allowDevAuth, false);
  assert.equal(config.maxCrosspostEnabled, false);
  assert.equal(config.vkRequireMembership, false);
});

test('MAX cross-posting is optional and enabled only with token and chat', () => {
  const config = loadConfig({
    ...base,
    NODE_ENV: 'test',
    MAX_BOT_TOKEN: 'token',
    MAX_PUBLISH_CHAT_ID: '123',
  });
  assert.equal(config.maxCrosspostEnabled, true);
});

test('quota overrides are validated', () => {
  const config = loadConfig({ ...base, NODE_ENV: 'test', LISTINGS_PER_DAY: '3' });
  assert.equal(config.quotas.listingsPerDay, 3);
  assert.throws(
    () => loadConfig({ ...base, NODE_ENV: 'test', LISTINGS_PER_DAY: '0' }),
    /LISTINGS_PER_DAY/
  );
});

test('VK mini app URL is derived from the app id when omitted', () => {
  const config = loadConfig({ ...base, NODE_ENV: 'test', VK_APP_ID: '555' });
  assert.equal(config.vkMiniAppUrl, 'https://vk.com/app555');
});
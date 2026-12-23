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
  SECRETS_KEY: 'secrets-key-with-at-least-32-characters',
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

test('production requires a strong SECRETS_KEY', () => {
  const { SECRETS_KEY, ...withoutSecretsKey } = production;
  assert.throws(
    () => loadConfig(withoutSecretsKey),
    /SECRETS_KEY must contain at least 32 characters/
  );
  assert.throws(
    () => loadConfig({ ...production, SECRETS_KEY: 'short' }),
    /SECRETS_KEY must contain at least 32 characters/
  );
  assert.equal(loadConfig(production).secretsKey, SECRETS_KEY);
});

test('production VK ID OAuth requires an https redirect URI', () => {
  const prodVkId = {
    ...production,
    VK_ID_CLIENT_ID: '54982771',
    VK_ID_REDIRECT_URI: 'https://kilocloud.online/api/auth/vk/callback',
  };
  const config = loadConfig(prodVkId);
  assert.equal(config.vkIdClientId, '54982771');
  assert.equal(config.vkIdRedirectUri, 'https://kilocloud.online/api/auth/vk/callback');
  assert.equal(config.vkIdServiceToken, '');
  assert.equal(config.vkIdRevokeUrl, 'https://id.vk.ru/oauth2/revoke');

  const withoutRedirect = { ...prodVkId };
  delete withoutRedirect.VK_ID_REDIRECT_URI;
  assert.throws(
    () => loadConfig(withoutRedirect),
    /VK_ID_REDIRECT_URI is required when VK_ID_CLIENT_ID is set in production/
  );
  assert.throws(
    () => loadConfig({ ...prodVkId, VK_ID_REDIRECT_URI: 'http://kilocloud.online/api/auth/vk/callback' }),
    /VK_ID_REDIRECT_URI must use https in production/
  );
  assert.throws(
    () => loadConfig({ ...prodVkId, VK_ID_TOKEN_URL: 'http://id.vk.ru/oauth2/auth' }),
    /VK_ID_TOKEN_URL must use https in production/
  );
});

test('VK ID service token and revoke URL defaults', () => {
  const config = loadConfig({
    ...base,
    NODE_ENV: 'test',
    VK_ID_CLIENT_ID: '777',
    VK_ID_SERVICE_TOKEN: 'service-token',
  });
  assert.equal(config.vkIdServiceToken, 'service-token');
  assert.equal('vkIdClientSecret' in config, false);
  assert.equal(config.vkIdRevokeUrl, 'https://id.vk.ru/oauth2/revoke');
  const custom = loadConfig({
    ...base,
    NODE_ENV: 'test',
    VK_ID_REVOKE_URL: 'https://id.vk.test/oauth2/revoke',
  });
  assert.equal(custom.vkIdRevokeUrl, 'https://id.vk.test/oauth2/revoke');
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
  assert.equal(config.vkLaunchMaxAgeSeconds, 6 * 3600);
  assert.equal(config.privacyVersion, '2026-12-01');
  assert.equal(config.quotas.listingsPerDay, 20);
  assert.equal(config.quotas.uploadsPerMinute, 20);
  assert.equal(config.quotas.uploadsPerHour, 60);
  assert.equal(config.allowDevAuth, false);
  assert.equal(config.maxCrosspostEnabled, false);
  assert.equal(config.vkRequireMembership, false);
  assert.equal(config.maintenance.mediaOrphanTtlHours, 24);
  assert.equal(config.maintenance.retentionSyncLogsDays, 90);
  assert.equal(config.maintenance.retentionUsageDays, 180);
  assert.equal(config.maintenance.retentionAdminActionsDays, 365);
  assert.equal(config.maintenance.retentionWebhookDays, 30);
  assert.equal(config.mediaUrlTtlSeconds, 3600);
  assert.equal(config.vkApiUrl, 'https://api.vk.ru/method');
  assert.equal(config.vkApiMonthlyLimit, 10000);
  assert.equal(config.vkGetByIdToken, '');
  assert.equal(config.autoModerationEnabled, true);
  assert.equal(config.vkIdClientId, '');
  assert.equal(config.vkIdServiceToken, '');
  assert.equal(config.vkIdRedirectUri, 'http://localhost:3000/api/auth/vk/callback');
  assert.equal(config.vkIdAuthorizeUrl, 'https://id.vk.ru/authorize');
  assert.equal(config.vkIdTokenUrl, 'https://id.vk.ru/oauth2/auth');
  assert.equal(config.vkIdRevokeUrl, 'https://id.vk.ru/oauth2/revoke');
  assert.equal(config.vkIdScopes, 'wall photos groups');
  assert.equal(config.vkGroupName, 'bazar_krasnoyarsk');
  assert.equal(config.vkGroupUrl, '');
  assert.equal(config.vkWallPublishEnabled, true);
  assert.equal('maxAlertChatId' in config, false);
});

test('maintenance and signed media env overrides are validated', () => {
  const config = loadConfig({
    ...base,
    NODE_ENV: 'test',
    MEDIA_URL_SECRET: 'media-secret',
    MEDIA_ORPHAN_TTL_HOURS: '12',
    MEDIA_CLEANUP_INTERVAL_MS: '120000',
    RETENTION_INTERVAL_MS: '600000',
    RETENTION_SYNC_LOGS_DAYS: '30',
    RETENTION_USAGE_DAYS: '60',
    RETENTION_ADMIN_ACTIONS_DAYS: '90',
    RETENTION_WEBHOOK_DAYS: '10',
    VK_LAUNCH_MAX_AGE_SECONDS: '7200',
    VK_GET_BY_ID_TOKEN: 'verify-token',
    VK_API_MONTHLY_LIMIT: '50000',
    VK_API_URL: 'https://api.vk.ru/method',
  });
  assert.equal(config.mediaUrlSecret, 'media-secret');
  assert.equal(config.vkLaunchMaxAgeSeconds, 7200);
  assert.equal(config.vkGetByIdToken, 'verify-token');
  assert.equal(config.vkApiMonthlyLimit, 50000);
  assert.deepEqual(config.maintenance, {
    mediaOrphanTtlHours: 12,
    mediaCleanupIntervalMs: 120000,
    retentionIntervalMs: 600000,
    retentionSyncLogsDays: 30,
    retentionUsageDays: 60,
    retentionAdminActionsDays: 90,
    retentionWebhookDays: 10,
  });
  assert.throws(
    () => loadConfig({ ...base, NODE_ENV: 'test', MEDIA_ORPHAN_TTL_HOURS: '0' }),
    /MEDIA_ORPHAN_TTL_HOURS/
  );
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
  assert.equal(config.vkMiniAppUrl, 'https://vk.ru/app555');
});

test('VK community name and URL are derived from VK_GROUP_ID with env overrides', () => {
  const config = loadConfig({ ...base, NODE_ENV: 'test', VK_GROUP_ID: '240920529' });
  assert.equal(config.vkGroupName, 'bazar_krasnoyarsk');
  assert.equal(config.vkGroupUrl, 'https://vk.com/club240920529');
  const override = loadConfig({
    ...base,
    NODE_ENV: 'test',
    VK_GROUP_ID: '240920529',
    VK_GROUP_NAME: 'custom',
    VK_GROUP_URL: 'https://vk.com/custom',
    VK_REQUIRE_GROUP_MEMBERSHIP: 'true',
  });
  assert.equal(override.vkGroupName, 'custom');
  assert.equal(override.vkGroupUrl, 'https://vk.com/custom');
  assert.equal(override.vkRequireMembership, true);
});
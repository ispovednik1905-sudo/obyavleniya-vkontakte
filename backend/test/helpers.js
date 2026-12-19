import crypto from 'node:crypto';
import { loadConfig } from '../src/config.js';

export const TEST_APP_ID = 123456;
export const TEST_APP_SECRET = 'test-app-secret';
export const TEST_ADMIN_TOKEN = 'admin-token-with-at-least-32-characters';

export function signLaunchParams({
  userId = 42,
  appId = TEST_APP_ID,
  ts = Math.floor(Date.now() / 1000),
  secret = TEST_APP_SECRET,
  extra = {},
} = {}) {
  const params = new URLSearchParams({
    vk_user_id: String(userId),
    vk_app_id: String(appId),
    vk_ts: String(ts),
    vk_language: 'ru',
    vk_platform: 'desktop_web',
    ...extra,
  });
  const entries = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
  const checkString = entries.map(([key, value]) => `${key}=${value}`).join('&');
  const sign = crypto.createHmac('sha256', secret).update(checkString).digest('base64');
  params.set('sign', sign);
  return params.toString();
}

export function testConfig(overrides = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://ads_user:test@127.0.0.1:5432/obyavleniya_test',
    VK_APP_ID: String(TEST_APP_ID),
    VK_APP_SECRET: TEST_APP_SECRET,
    VK_ACCESS_TOKEN: 'vk-access-token',
    VK_GROUP_ID: '777',
    VK_MINI_APP_URL: 'https://vk.com/app123456',
    ADMIN_TOKEN: TEST_ADMIN_TOKEN,
    PRIVACY_VERSION: '2026-12-01',
    CORS_ORIGINS: 'http://localhost:5173',
    ...overrides,
  });
}
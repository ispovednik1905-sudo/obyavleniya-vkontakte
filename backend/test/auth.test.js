import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyVkLaunchParamsDetailed } from '../src/auth.js';
import { signLaunchParams, TEST_APP_ID, TEST_APP_SECRET } from './helpers.js';

const nowSeconds = 1_700_000_100;
const options = {
  nowSeconds,
  maxAgeSeconds: 600,
  expectedAppId: TEST_APP_ID,
};

test('accepts correctly signed VK launch parameters', () => {
  const launchParams = signLaunchParams({ userId: 42, ts: nowSeconds - 30 });
  const result = verifyVkLaunchParamsDetailed(launchParams, TEST_APP_SECRET, options);
  assert.equal(result.ok, true);
  assert.equal(result.user.id, '42');
  assert.equal(result.user.language, 'ru');
});

test('rejects a tampered signature', () => {
  const launchParams = signLaunchParams({ userId: 42, ts: nowSeconds }).replace(
    /vk_user_id=42/,
    'vk_user_id=43'
  );
  assert.equal(verifyVkLaunchParamsDetailed(launchParams, TEST_APP_SECRET, options).reason, 'invalid');
});

test('rejects a signature made with another app secret', () => {
  const launchParams = signLaunchParams({ ts: nowSeconds, secret: 'another-secret' });
  assert.equal(verifyVkLaunchParamsDetailed(launchParams, TEST_APP_SECRET, options).reason, 'invalid');
});

test('rejects another VK app id', () => {
  const launchParams = signLaunchParams({ appId: 999999, ts: nowSeconds });
  assert.equal(verifyVkLaunchParamsDetailed(launchParams, TEST_APP_SECRET, options).reason, 'app');
});

test('rejects expired launch parameters', () => {
  const launchParams = signLaunchParams({ ts: nowSeconds - 601 });
  assert.equal(verifyVkLaunchParamsDetailed(launchParams, TEST_APP_SECRET, options).reason, 'expired');
});

test('rejects launch parameters from the future', () => {
  const launchParams = signLaunchParams({ ts: nowSeconds + 120 });
  assert.equal(verifyVkLaunchParamsDetailed(launchParams, TEST_APP_SECRET, options).reason, 'future');
});

test('rejects missing parameters outside explicit development auth', () => {
  assert.equal(verifyVkLaunchParamsDetailed('', TEST_APP_SECRET, options).reason, 'missing');
  assert.equal(
    verifyVkLaunchParamsDetailed('', TEST_APP_SECRET, {
      ...options,
      nodeEnv: 'production',
      allowDevAuth: true,
    }).reason,
    'missing'
  );
});

test('allows the development user only with ALLOW_DEV_AUTH outside production', () => {
  const result = verifyVkLaunchParamsDetailed('', TEST_APP_SECRET, {
    ...options,
    nodeEnv: 'development',
    allowDevAuth: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.user.id, '1000001');
});

test('accepts base64url encoded signatures', () => {
  const launchParams = signLaunchParams({ ts: nowSeconds });
  const params = new URLSearchParams(launchParams);
  const sign = params.get('sign');
  params.set('sign', sign.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  const result = verifyVkLaunchParamsDetailed(params.toString(), TEST_APP_SECRET, options);
  assert.equal(result.ok, true);
});
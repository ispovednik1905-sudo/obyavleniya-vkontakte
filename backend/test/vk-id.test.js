import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { testConfig } from './helpers.js';
import { createVkIdService } from '../src/vk-id.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('VK ID OAuth: PKCE, callback exchange, encrypted storage and refresh', { skip, timeout: 30_000 }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const fixedNow = 1_800_000_000_000;
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    VK_ID_CLIENT_ID: '777',
    VK_ID_SERVICE_TOKEN: 'service-token-1',
    VK_ID_REDIRECT_URI: 'https://kilocloud.online/api/auth/vk/callback',
    VK_ID_AUTHORIZE_URL: 'https://id.vk.test/authorize',
    VK_ID_TOKEN_URL: 'https://id.vk.test/oauth2/auth',
    VK_ID_SCOPES: 'wall photos groups',
  });

  t.after(async () => {
    await pool.query('DELETE FROM vk_oauth_states').catch(() => {});
    await pool.query('DELETE FROM vk_user_tokens').catch(() => {});
    await pool.query("DELETE FROM admin_actions WHERE action = 'vk_id.refresh_failed'").catch(() => {});
    await pool.end();
  });

  await pool.query('DELETE FROM vk_oauth_states');
  await pool.query('DELETE FROM vk_user_tokens');

  let tokenRequests = [];
  let failRefresh = false;
  const fetchImpl = async (url, options) => {
    assert.equal(String(url), 'https://id.vk.test/oauth2/auth');
    const body = new URLSearchParams(String(options.body));
    tokenRequests.push(body);
    if (failRefresh) return jsonResponse({ error: 'invalid_grant', error_description: 'expired' }, 400);
    if (body.get('grant_type') === 'authorization_code') {
      return jsonResponse({
        access_token: 'user-access-token-1',
        refresh_token: 'user-refresh-token-1',
        expires_in: 3600,
        user_id: 573238112,
        scope: 'wall photos groups',
        token_type: 'Bearer',
        state: body.get('state'),
      });
    }
    if (body.get('grant_type') === 'refresh_token') {
      return jsonResponse({
        access_token: 'user-access-token-2',
        refresh_token: 'user-refresh-token-2',
        expires_in: 3600,
        user_id: 573238112,
        scope: 'wall photos groups',
        token_type: 'Bearer',
        state: body.get('state'),
      });
    }
    return jsonResponse({ error: 'unsupported_grant_type' }, 400);
  };

  const service = createVkIdService({ pool, config, fetchImpl, now: () => fixedNow });

  await t.test('authorize URL contains PKCE, state and scopes', async () => {
    const status = await service.getStatus();
    assert.equal(status.configured, true);
    assert.equal(status.connected, false);

    const { url, state } = await service.startAuth();
    const parsed = new URL(url);
    assert.equal(parsed.origin + parsed.pathname, 'https://id.vk.test/authorize');
    assert.equal(parsed.searchParams.get('response_type'), 'code');
    assert.equal(parsed.searchParams.get('client_id'), '777');
    assert.equal(parsed.searchParams.get('redirect_uri'), 'https://kilocloud.online/api/auth/vk/callback');
    assert.equal(parsed.searchParams.get('state'), state);
    assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(parsed.searchParams.get('scope'), 'wall photos groups');

    const stored = await pool.query('SELECT code_verifier FROM vk_oauth_states WHERE state = $1', [state]);
    assert.equal(stored.rows.length, 1);
    const expectedChallenge = crypto
      .createHash('sha256')
      .update(stored.rows[0].code_verifier)
      .digest('base64url');
    assert.equal(parsed.searchParams.get('code_challenge'), expectedChallenge);
  });

  await t.test('callback exchanges code, stores encrypted tokens and returns valid token', async () => {
    const { state } = await service.startAuth();
    const result = await service.handleCallback({ code: 'auth-code-1', state, deviceId: 'device-1' });
    assert.equal(result.vkUserId, '573238112');
    assert.equal(tokenRequests.length, 1);
    const body = tokenRequests[0];
    assert.equal(body.get('grant_type'), 'authorization_code');
    assert.equal(body.get('code'), 'auth-code-1');
    assert.equal(body.get('device_id'), 'device-1');
    assert.equal(body.get('state'), state);
    assert.equal(body.get('client_id'), '777');
    assert.equal(body.get('service_token'), 'service-token-1');
    assert.ok(body.get('code_verifier'));

    const row = await pool.query('SELECT * FROM vk_user_tokens WHERE id = 1');
    assert.equal(row.rows.length, 1);
    assert.equal(row.rows[0].status, 'active');
    assert.equal(row.rows[0].access_token_enc.includes('user-access-token-1'), false);
    assert.equal(row.rows[0].refresh_token_enc.includes('user-refresh-token-1'), false);

    const status = await service.getStatus();
    assert.equal(status.connected, true);
    assert.equal(status.vkUserId, '573238112');
    assert.equal(status.scope, 'wall photos groups');
    assert.equal(await service.getValidToken(), 'user-access-token-1');
    assert.equal(tokenRequests.length, 1);
  });

  await t.test('expired access token is refreshed with refresh_token', async () => {
    tokenRequests = [];
    await pool.query('UPDATE vk_user_tokens SET access_expires_at = $1 WHERE id = 1', [
      new Date(fixedNow - 10_000),
    ]);
    const token = await service.getValidToken();
    assert.equal(token, 'user-access-token-2');
    assert.equal(tokenRequests.length, 1);
    assert.equal(tokenRequests[0].get('grant_type'), 'refresh_token');
    assert.equal(tokenRequests[0].get('refresh_token'), 'user-refresh-token-1');
    assert.equal(tokenRequests[0].get('device_id'), 'device-1');
    assert.equal(tokenRequests[0].get('service_token'), 'service-token-1');
  });

  await t.test('failed refresh marks connection reconnect_required and logs audit', async () => {
    await pool.query('UPDATE vk_user_tokens SET access_expires_at = $1 WHERE id = 1', [
      new Date(fixedNow - 10_000),
    ]);
    failRefresh = true;
    assert.equal(await service.getValidToken(), null);
    const result = await service.getStatus();
    assert.equal(result.connected, false);
    assert.equal(result.status, 'reconnect_required');
    const audit = await pool.query(
      "SELECT 1 FROM admin_actions WHERE action = 'vk_id.refresh_failed' LIMIT 1"
    );
    assert.ok(audit.rows.length >= 1);
  });
});

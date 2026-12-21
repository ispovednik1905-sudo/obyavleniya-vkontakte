import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { testConfig } from './helpers.js';
import { createVkIdService } from '../src/vk-id.js';
import { extractVkIdCallbackParams } from '../src/routes/vk-id.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

const TOKEN_URL = 'https://id.vk.test/oauth2/auth';
const REVOKE_URL = 'https://id.vk.test/oauth2/revoke';

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('VK ID OAuth: PKCE, state, callback exchange, refresh and revocation', { skip, timeout: 30_000 }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const fixedNow = 1_800_000_000_000;
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    VK_ID_CLIENT_ID: '777',
    VK_ID_SERVICE_TOKEN: 'service-token-1',
    VK_ID_REDIRECT_URI: 'https://kilocloud.online/api/auth/vk/callback',
    VK_ID_AUTHORIZE_URL: 'https://id.vk.test/authorize',
    VK_ID_TOKEN_URL: TOKEN_URL,
    VK_ID_REVOKE_URL: REVOKE_URL,
    VK_ID_SCOPES: 'wall photos groups',
    SECRETS_KEY: 'test-secrets-key-with-at-least-32-chars',
  });

  t.after(async () => {
    await pool.query('DELETE FROM vk_oauth_states').catch(() => {});
    await pool.query('DELETE FROM vk_user_tokens').catch(() => {});
    await pool.query("DELETE FROM admin_actions WHERE action LIKE 'vk_id.%'").catch(() => {});
    await pool.end();
  });

  await pool.query('DELETE FROM vk_oauth_states');
  await pool.query('DELETE FROM vk_user_tokens');
  await pool.query("DELETE FROM admin_actions WHERE action LIKE 'vk_id.%'");

  let tokenRequests = [];
  let revokeRequests = [];
  let mode = '';
  let refreshDelayMs = 0;
  let refreshCounter = 0;

  const fetchImpl = async (url, options) => {
    assert.ok(options.signal, 'token request must pass an AbortSignal');
    const body = new URLSearchParams(String(options.body));
    if (String(url) === REVOKE_URL) {
      revokeRequests.push(body);
      return jsonResponse({});
    }
    assert.equal(String(url), TOKEN_URL);
    tokenRequests.push(body);
    if (mode === 'permanent') {
      return jsonResponse({ error: 'invalid_grant', error_description: 'expired' }, 400);
    }
    if (mode === 'transient') return jsonResponse({ error: 'server_error' }, 503);
    if (mode === 'transport') throw new TypeError('fetch failed');
    if (mode === 'timeout') {
      return new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          reject(Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' }));
        });
      });
    }
    if (body.get('grant_type') === 'authorization_code') {
      if (mode === 'missing_user') {
        return jsonResponse({
          access_token: 'user-access-token-1',
          refresh_token: 'user-refresh-token-1',
          expires_in: 3600,
          token_type: 'Bearer',
          state: body.get('state'),
        });
      }
      if (mode === 'bad_token_type') {
        return jsonResponse({
          access_token: 'user-access-token-1',
          refresh_token: 'user-refresh-token-1',
          expires_in: 3600,
          token_type: 'Mac',
          user_id: 573238112,
          state: body.get('state'),
        });
      }
      if (mode === 'no_refresh') {
        return jsonResponse({
          access_token: 'user-access-token-1',
          expires_in: 3600,
          token_type: 'Bearer',
          user_id: 573238112,
          state: body.get('state'),
        });
      }
      if (mode === 'missing_state') {
        return jsonResponse({
          access_token: 'user-access-token-1',
          refresh_token: 'user-refresh-token-1',
          expires_in: 3600,
          user_id: 573238112,
          scope: 'wall photos',
          token_type: 'Bearer',
        });
      }
      if (mode === 'state_mismatch') {
        return jsonResponse({
          access_token: 'user-access-token-1',
          refresh_token: 'user-refresh-token-1',
          expires_in: 3600,
          user_id: 573238112,
          scope: 'wall photos',
          token_type: 'Bearer',
          state: 'other-state',
        });
      }
      if (mode === 'missing_scope') {
        return jsonResponse({
          access_token: 'user-access-token-1',
          refresh_token: 'user-refresh-token-1',
          expires_in: 3600,
          user_id: 573238112,
          scope: 'wall',
          token_type: 'Bearer',
          state: body.get('state'),
        });
      }
      return jsonResponse({
        access_token: 'user-access-token-1',
        refresh_token: 'user-refresh-token-1',
        expires_in: 3600,
        user_id: 573238112,
        scope: 'wall photos',
        token_type: 'Bearer',
        state: body.get('state'),
      });
    }
    if (body.get('grant_type') === 'refresh_token') {
      if (refreshDelayMs) await new Promise((resolve) => setTimeout(resolve, refreshDelayMs));
      refreshCounter += 1;
      const refreshed = {
        access_token: `user-access-token-r${refreshCounter}`,
        refresh_token: `user-refresh-token-r${refreshCounter}`,
        expires_in: 3600,
        user_id: 573238112,
        scope: mode === 'missing_scope' ? 'vkid.personal_info' : body.get('scope') || 'wall photos',
        token_type: 'Bearer',
        state: body.get('state'),
      };
      if (mode === 'missing_state') delete refreshed.state;
      return jsonResponse(refreshed);
    }
    return jsonResponse({ error: 'unsupported_grant_type' }, 400);
  };

  const service = createVkIdService({ pool, config, fetchImpl, now: () => fixedNow });

  await t.test('authorize URL contains PKCE, state and scopes; state stores initiator', async () => {
    const status = await service.getStatus();
    assert.equal(status.configured, true);
    assert.equal(status.connected, false);
    assert.equal(status.missingScopes.length, 0);
    assert.equal(status.revocationEnabled, true);

    const { url, state } = await service.startAuth({ initiatedBy: '573238112' });
    const parsed = new URL(url);
    assert.equal(parsed.origin + parsed.pathname, 'https://id.vk.test/authorize');
    assert.equal(parsed.searchParams.get('response_type'), 'code');
    assert.equal(parsed.searchParams.get('client_id'), '777');
    assert.equal(parsed.searchParams.get('redirect_uri'), 'https://kilocloud.online/api/auth/vk/callback');
    assert.equal(parsed.searchParams.get('state'), state);
    assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(parsed.searchParams.get('scope'), 'wall photos groups');

    const stored = await pool.query(
      'SELECT code_verifier, initiated_by FROM vk_oauth_states WHERE state = $1',
      [state]
    );
    assert.equal(stored.rows.length, 1);
    assert.equal(stored.rows[0].initiated_by, '573238112');
    const expectedChallenge = crypto
      .createHash('sha256')
      .update(stored.rows[0].code_verifier)
      .digest('base64url');
    assert.equal(parsed.searchParams.get('code_challenge'), expectedChallenge);
  });

  await t.test('callback exchanges code, stores granted scope and encrypted tokens', async () => {
    tokenRequests = [];
    const { state } = await service.startAuth({ initiatedBy: '573238112' });
    const result = await service.handleCallback({ code: 'auth-code-1', state, deviceId: 'device-1' });
    assert.equal(result.vkUserId, '573238112');
    assert.equal(result.initiatedBy, '573238112');
    assert.equal(result.scope, 'wall photos');
    assert.deepEqual(result.missingScopes, []);
    assert.equal(tokenRequests.length, 1);
    const body = tokenRequests[0];
    assert.equal(body.get('grant_type'), 'authorization_code');
    assert.equal(body.get('code'), 'auth-code-1');
    assert.equal(body.get('device_id'), 'device-1');
    assert.equal(body.get('state'), state);
    assert.equal(body.get('client_id'), '777');
    assert.equal(body.get('client_secret'), null);
    assert.equal(body.get('service_token'), 'service-token-1');
    assert.ok(body.get('code_verifier'));

    const row = await pool.query('SELECT * FROM vk_user_tokens WHERE id = 1');
    assert.equal(row.rows.length, 1);
    assert.equal(row.rows[0].status, 'active');
    assert.equal(row.rows[0].scope, 'wall photos');
    assert.equal(row.rows[0].access_token_enc.includes('user-access-token-1'), false);
    assert.equal(row.rows[0].refresh_token_enc.includes('user-refresh-token-1'), false);

    const status = await service.getStatus();
    assert.equal(status.connected, true);
    assert.equal(status.vkUserId, '573238112');
    assert.equal(status.scope, 'wall photos');
    assert.deepEqual(status.missingScopes, []);
    assert.equal(await service.getValidToken(), 'user-access-token-1');
    assert.equal(tokenRequests.length, 1);
  });

  await t.test('narrowed grant reports missing scopes', async () => {
    mode = 'missing_scope';
    const { state } = await service.startAuth();
    const result = await service.handleCallback({ code: 'auth-code-2', state, deviceId: 'device-1' });
    assert.equal(result.scope, 'wall');
    assert.deepEqual(result.missingScopes, ['photos']);
    const status = await service.getStatus();
    assert.deepEqual(status.missingScopes, ['photos']);
    await assert.rejects(
      () => service.getValidToken(),
      (error) => error.permanent === true && error.code === 'vk_id_missing_scope'
    );
    assert.equal((await service.getStatus()).status, 'active');
    mode = '';
  });

  await t.test('state is one-time, expires and rejects mismatched VK response', async () => {
    tokenRequests = [];
    await assert.rejects(
      () => service.handleCallback({ code: 'x', state: 'unknown-state' }),
      /state is invalid or expired/
    );

    const expiredState = crypto.randomBytes(32).toString('hex');
    await pool.query(
      `INSERT INTO vk_oauth_states (state, code_verifier, redirect_uri, expires_at)
       VALUES ($1, 'verifier', $2, NOW() - INTERVAL '1 minute')`,
      [expiredState, config.vkIdRedirectUri]
    );
    await assert.rejects(
      () => service.handleCallback({ code: 'x', state: expiredState }),
      /state is invalid or expired/
    );

    mode = 'state_mismatch';
    const mismatch = await service.startAuth();
    await assert.rejects(
      () => service.handleCallback({ code: 'code-mismatch', state: mismatch.state }),
      /state mismatch/
    );
    assert.equal(tokenRequests.length, 1);

    mode = 'missing_state';
    const missingState = await service.startAuth();
    await assert.rejects(
      () => service.handleCallback({ code: 'code-missing-state', state: missingState.state }),
      /state mismatch/
    );

    mode = '';
    const replay = await service.startAuth();
    await service.handleCallback({ code: 'code-once', state: replay.state, deviceId: 'device-1' });
    const afterReplay = tokenRequests.length;
    await assert.rejects(
      () => service.handleCallback({ code: 'code-once', state: replay.state, deviceId: 'device-1' }),
      /state is invalid or expired/
    );
    assert.equal(tokenRequests.length, afterReplay);
  });

  await t.test('invalid token responses are rejected', async () => {
    for (const [modeValue, pattern] of [
      ['missing_user', /missing user_id/],
      ['bad_token_type', /unexpected token_type/],
      ['no_refresh', /missing refresh_token/],
    ]) {
      mode = modeValue;
      const { state } = await service.startAuth();
      await assert.rejects(
        () => service.handleCallback({ code: 'code-bad', state, deviceId: 'device-1' }),
        pattern
      );
    }
    mode = '';
  });

  await t.test('refresh uses stored granted scope and rotates tokens', async () => {
    mode = '';
    const { state } = await service.startAuth();
    await service.handleCallback({ code: 'code-scope', state, deviceId: 'device-1' });
    tokenRequests = [];
    await pool.query('UPDATE vk_user_tokens SET access_expires_at = $1 WHERE id = 1', [
      new Date(fixedNow - 10_000),
    ]);
    const token = await service.getValidToken();
    assert.equal(token, 'user-access-token-r1');
    assert.equal(tokenRequests.length, 1);
    assert.equal(tokenRequests[0].get('grant_type'), 'refresh_token');
    assert.equal(tokenRequests[0].get('refresh_token'), 'user-refresh-token-1');
    assert.equal(tokenRequests[0].get('device_id'), 'device-1');
    assert.equal(tokenRequests[0].get('scope'), 'wall photos');
    const row = await pool.query('SELECT scope, refresh_token_enc FROM vk_user_tokens WHERE id = 1');
    assert.equal(row.rows[0].scope, 'wall photos');
    assert.equal(row.rows[0].refresh_token_enc.includes('user-refresh-token-r1'), false);
  });

  await t.test('concurrent refresh performs a single token request', async () => {
    await pool.query('UPDATE vk_user_tokens SET access_expires_at = $1 WHERE id = 1', [
      new Date(fixedNow - 10_000),
    ]);
    tokenRequests = [];
    refreshDelayMs = 60;
    const [first, second] = await Promise.all([service.getValidToken(), service.getValidToken()]);
    refreshDelayMs = 0;
    assert.equal(first, second);
    assert.equal(first, 'user-access-token-r2');
    const refreshRequests = tokenRequests.filter((body) => body.get('grant_type') === 'refresh_token');
    assert.equal(refreshRequests.length, 1);
    assert.equal(refreshRequests[0].get('refresh_token'), 'user-refresh-token-r1');
  });

  await t.test('transient refresh failures keep connection active', async () => {
    await pool.query('UPDATE vk_user_tokens SET access_expires_at = $1 WHERE id = 1', [
      new Date(fixedNow - 10_000),
    ]);
    for (const modeValue of ['transient', 'transport']) {
      mode = modeValue;
      await assert.rejects(
        () => service.getValidToken(),
        (error) => error.permanent === false && error.retryable === true
      );
      const status = await service.getStatus();
      assert.equal(status.status, 'active');
      assert.equal(status.connected, true);
    }
    mode = '';
    const token = await service.getValidToken();
    assert.equal(token, 'user-access-token-r3');
  });

  await t.test('timeout is treated as retryable transport error', async () => {
    const fastTimeoutService = createVkIdService({
      pool,
      config,
      fetchImpl,
      now: () => fixedNow,
      timeoutMs: 20,
    });
    mode = 'timeout';
    const { state } = await fastTimeoutService.startAuth();
    await assert.rejects(
      () => fastTimeoutService.handleCallback({ code: 'code-timeout', state, deviceId: 'device-1' }),
      (error) =>
        error.permanent === false && error.code === 'vk_id_transport_error' && /timeout/.test(error.message)
    );
    mode = '';
  });

  await t.test('permanent refresh failure marks reconnect_required and logs audit', async () => {
    await pool.query('UPDATE vk_user_tokens SET access_expires_at = $1 WHERE id = 1', [
      new Date(fixedNow - 10_000),
    ]);
    mode = 'permanent';
    await assert.rejects(
      () => service.getValidToken(),
      (error) =>
        error.permanent === true &&
        error.code === 'vk_id_reconnect_required' &&
        /invalid_grant/.test(error.message)
    );
    const result = await service.getStatus();
    assert.equal(result.connected, false);
    assert.equal(result.status, 'reconnect_required');
    const audit = await pool.query(
      "SELECT payload FROM admin_actions WHERE action = 'vk_id.refresh_failed' LIMIT 1"
    );
    assert.equal(audit.rows.length, 1);
    const payload =
      typeof audit.rows[0].payload === 'string'
        ? JSON.parse(audit.rows[0].payload)
        : audit.rows[0].payload;
    assert.match(payload.error, /invalid_grant/);
    assert.equal(payload.code, 'invalid_grant');
    tokenRequests = [];
    await assert.rejects(
      () => service.getValidToken(),
      (error) => error.code === 'vk_id_reconnect_required'
    );
    assert.equal(tokenRequests.length, 0);
    mode = '';
  });

  await t.test('rotated tokens are persisted even if refreshed scope lacks required permissions', async () => {
    const { state } = await service.startAuth();
    await service.handleCallback({ code: 'code-narrow-refresh', state, deviceId: 'device-1' });
    await pool.query(
      'UPDATE vk_user_tokens SET access_expires_at = $1, scope = $2 WHERE id = 1',
      [new Date(fixedNow - 10_000), 'wall photos']
    );
    const before = await pool.query('SELECT access_expires_at FROM vk_user_tokens WHERE id = 1');
    const beforeCount = refreshCounter;
    mode = 'missing_scope';
    await assert.rejects(
      () => service.getValidToken(),
      (error) => error.permanent === true && error.code === 'vk_id_missing_scope'
    );
    mode = '';
    const after = await pool.query('SELECT scope, access_expires_at FROM vk_user_tokens WHERE id = 1');
    assert.equal(after.rows[0].scope, 'vkid.personal_info');
    assert.notEqual(
      new Date(after.rows[0].access_expires_at).getTime(),
      new Date(before.rows[0].access_expires_at).getTime()
    );
    assert.equal(refreshCounter, beforeCount + 1);
    const status = await service.getStatus();
    assert.equal(status.status, 'active');
    assert.deepEqual(status.missingScopes, ['wall', 'photos']);
  });

  await t.test('refresh response without state marks reconnect_required', async () => {
    const { state } = await service.startAuth();
    await service.handleCallback({ code: 'code-state-refresh', state, deviceId: 'device-1' });
    await pool.query('UPDATE vk_user_tokens SET access_expires_at = $1 WHERE id = 1', [
      new Date(fixedNow - 10_000),
    ]);
    mode = 'missing_state';
    await assert.rejects(
      () => service.getValidToken(),
      (error) =>
        error.permanent === true &&
        error.code === 'vk_id_reconnect_required' &&
        /state mismatch/.test(error.message)
    );
    assert.equal((await service.getStatus()).status, 'reconnect_required');
    mode = '';
  });

  await t.test('disconnect revokes the grant and clears stored tokens', async () => {
    const { state } = await service.startAuth();
    await service.handleCallback({ code: 'code-reconnect', state, deviceId: 'device-1' });
    mode = '';
    const before = await service.getStatus();
    assert.equal(before.connected, true);
    revokeRequests = [];
    await service.disconnect();
    assert.equal(revokeRequests.length, 1);
    assert.equal(revokeRequests[0].get('client_id'), '777');
    assert.equal(revokeRequests[0].get('access_token'), 'user-access-token-1');
    assert.equal(revokeRequests[0].get('token'), null);
    assert.equal(revokeRequests[0].get('token_type_hint'), null);
    const after = await service.getStatus();
    assert.equal(after.connected, false);
    assert.equal(after.status, 'disconnected');
  });
});

test('VK ID callback accepts plain query params and payload fallback', () => {
  const query = extractVkIdCallbackParams({
    code: 'code-1',
    state: 'state-1',
    device_id: 'device-1',
  });
  assert.deepEqual(query, {
    code: 'code-1',
    state: 'state-1',
    deviceId: 'device-1',
    error: '',
    errorDescription: '',
  });

  const encodedPayload = encodeURIComponent(
    JSON.stringify({ code: 'code-2', state: 'state-2', device_id: 'device-2', type: 'code_v2' })
  );
  const fromEncoded = extractVkIdCallbackParams({ payload: encodedPayload });
  assert.equal(fromEncoded.code, 'code-2');
  assert.equal(fromEncoded.state, 'state-2');
  assert.equal(fromEncoded.deviceId, 'device-2');

  const fromRaw = extractVkIdCallbackParams({
    payload: JSON.stringify({ code: 'code-3', state: 'state-3', device_id: 'device-3' }),
  });
  assert.equal(fromRaw.code, 'code-3');
  assert.equal(fromRaw.state, 'state-3');
  assert.equal(fromRaw.deviceId, 'device-3');

  const denied = extractVkIdCallbackParams({
    payload: encodeURIComponent(
      JSON.stringify({ error: 'access_denied', error_description: 'User denied' })
    ),
  });
  assert.equal(denied.error, 'access_denied');
  assert.equal(denied.errorDescription, 'User denied');
});


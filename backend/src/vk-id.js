import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from './settings.js';

const TOKEN_REQUEST_TIMEOUT_MS = 10_000;
const REQUIRED_SCOPES = ['wall', 'photos'];
const PERMANENT_OAUTH_CODES = new Set([
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
  'access_denied',
]);

export function createPkcePair(randomBytes = crypto.randomBytes) {
  const verifier = randomBytes(64).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function buildVkIdAuthorizeUrl(config, { state, codeChallenge }) {
  const url = new URL(config.vkIdAuthorizeUrl);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', String(config.vkIdClientId));
  url.searchParams.set('redirect_uri', config.vkIdRedirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (config.vkIdScopes) url.searchParams.set('scope', config.vkIdScopes);
  return url.toString();
}

function isPermanentStatus(status) {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

function oauthError(
  message,
  status = 400,
  { permanent = isPermanentStatus(status), code = '' } = {}
) {
  const error = new Error(message);
  error.status = status;
  error.statusCode = status;
  error.code = code;
  error.permanent = permanent;
  error.retryable = !permanent;
  return error;
}

function missingScopes(grantedScope) {
  const granted = new Set(
    String(grantedScope || '')
      .split(/\s+/)
      .filter(Boolean)
  );
  return REQUIRED_SCOPES.filter((scope) => !granted.has(scope));
}

function assertRequiredScopes(grantedScope) {
  if (!grantedScope) return;
  const missing = missingScopes(grantedScope);
  if (missing.length) {
    throw oauthError(
      `VK ID granted scope is missing required permissions: ${missing.join(', ')}`,
      403,
      { permanent: true, code: 'vk_id_missing_scope' }
    );
  }
}

export function createVkIdService({
  pool,
  config,
  fetchImpl = fetch,
  now = () => Date.now(),
  randomBytes = crypto.randomBytes,
  timeoutMs = TOKEN_REQUEST_TIMEOUT_MS,
}) {
  const configured = Boolean(config.vkIdClientId && config.vkIdRedirectUri);

  async function recordAdminAction(action, payload) {
    await pool
      .query(
        `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
         VALUES ('system', $1, 'vk_id', '1', $2)`,
        [action, JSON.stringify(payload)]
      )
      .catch(() => {});
  }

  async function requestTokens(params, { requireUserId = false } = {}) {
    const body = new URLSearchParams({
      ...params,
      client_id: String(config.vkIdClientId),
    });
    if (config.vkIdClientSecret) body.set('client_secret', config.vkIdClientSecret);
    if (config.vkIdServiceToken) body.set('service_token', config.vkIdServiceToken);
    let response;
    try {
      response = await fetchImpl(config.vkIdTokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason =
        error?.name === 'TimeoutError' || error?.name === 'AbortError'
          ? 'timeout'
          : String(error?.message || error);
      throw oauthError(`VK ID token request failed: ${reason}`, 503, {
        permanent: false,
        code: 'vk_id_transport_error',
      });
    }
    let data;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok || !data?.access_token) {
      const errorCode = typeof data?.error === 'string' ? data.error : '';
      const status = response.status || (response.ok ? 502 : 400);
      const permanent = PERMANENT_OAUTH_CODES.has(errorCode) || isPermanentStatus(status);
      throw oauthError(
        `VK ID token request failed: ${errorCode || `HTTP ${response.status}`}${
          data?.error_description ? ` (${data.error_description})` : ''
        }`,
        status,
        { permanent, code: errorCode || 'vk_id_token_error' }
      );
    }
    if (
      data.token_type !== undefined &&
      data.token_type !== null &&
      String(data.token_type).toLowerCase() !== 'bearer'
    ) {
      throw oauthError(
        `VK ID token response has unexpected token_type: ${String(data.token_type).slice(0, 40)}`,
        502,
        { permanent: true, code: 'vk_id_invalid_response' }
      );
    }
    if (
      requireUserId &&
      (data.user_id === undefined || data.user_id === null || String(data.user_id).trim() === '')
    ) {
      throw oauthError('VK ID token response is missing user_id', 502, {
        permanent: true,
        code: 'vk_id_invalid_response',
      });
    }
    const expiresIn = Number(data.expires_in);
    data.expires_in = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600;
    return data;
  }

  async function saveTokens(data, { deviceId = '', fallbackRefresh = '', fallbackScope = '', fallbackUserId = '' } = {}, db = pool) {
    const expiresIn = data.expires_in;
    const expiresAt = new Date(now() + expiresIn * 1000);
    const accessTokenEnc = encryptSecret(data.access_token, config);
    const refreshToken = data.refresh_token || fallbackRefresh;
    const refreshTokenEnc = refreshToken ? encryptSecret(refreshToken, config) : '';
    const scope = data.scope ? String(data.scope) : fallbackScope || '';
    const userId =
      data.user_id !== undefined && data.user_id !== null
        ? String(data.user_id)
        : fallbackUserId;
    await db.query(
      `INSERT INTO vk_user_tokens
         (id, vk_user_id, access_token_enc, refresh_token_enc, device_id, scope, access_expires_at, status, updated_at)
       VALUES (1, $1, $2, $3, $4, $5, $6, 'active', NOW())
       ON CONFLICT (id) DO UPDATE SET
         vk_user_id = EXCLUDED.vk_user_id,
         access_token_enc = EXCLUDED.access_token_enc,
         refresh_token_enc = EXCLUDED.refresh_token_enc,
         device_id = EXCLUDED.device_id,
         scope = EXCLUDED.scope,
         access_expires_at = EXCLUDED.access_expires_at,
         status = 'active',
         updated_at = NOW()`,
      [userId, accessTokenEnc, refreshTokenEnc, deviceId || '', scope, expiresAt]
    );
    return { userId, scope, expiresAt };
  }

  async function startAuth({ initiatedBy = '' } = {}) {
    if (!configured) {
      throw oauthError('VK_ID_CLIENT_ID and VK_ID_REDIRECT_URI are required', 400);
    }
    const state = randomBytes(32).toString('hex');
    const { verifier, challenge } = createPkcePair(randomBytes);
    await pool.query('DELETE FROM vk_oauth_states WHERE expires_at < NOW()');
    await pool.query(
      `INSERT INTO vk_oauth_states (state, code_verifier, redirect_uri, initiated_by, expires_at)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '10 minutes')`,
      [state, verifier, config.vkIdRedirectUri, initiatedBy || '']
    );
    return {
      url: buildVkIdAuthorizeUrl(config, { state, codeChallenge: challenge }),
      state,
    };
  }

  async function handleCallback({ code, state, deviceId = '' }) {
    if (!configured) throw oauthError('VK ID OAuth is not configured', 400);
    if (!code || !state) throw oauthError('VK ID callback code and state are required', 400);
    const stateResult = await pool.query(
      `DELETE FROM vk_oauth_states
       WHERE state = $1 AND expires_at > NOW()
       RETURNING code_verifier, redirect_uri, initiated_by`,
      [state]
    );
    if (!stateResult.rows.length) throw oauthError('VK ID OAuth state is invalid or expired', 400);
    const {
      code_verifier: codeVerifier,
      redirect_uri: redirectUri,
      initiated_by: initiatedBy,
    } = stateResult.rows[0];
    const data = await requestTokens(
      {
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
        device_id: deviceId || '',
        state,
      },
      { requireUserId: true }
    );
    if (data.state !== undefined && data.state !== null && String(data.state) !== state) {
      throw oauthError('VK ID callback state mismatch', 400, {
        permanent: true,
        code: 'vk_id_state_mismatch',
      });
    }
    if (!data.refresh_token) {
      throw oauthError('VK ID token response is missing refresh_token', 502, {
        permanent: true,
        code: 'vk_id_invalid_response',
      });
    }
    const saved = await saveTokens(data, { deviceId, fallbackScope: config.vkIdScopes });
    const scope = saved.scope || config.vkIdScopes;
    return {
      ...saved,
      scope,
      missingScopes: missingScopes(scope),
      vkUserId: saved.userId,
      initiatedBy: initiatedBy || '',
    };
  }

  async function markReconnectRequired(client) {
    await client.query(
      "UPDATE vk_user_tokens SET status = 'reconnect_required', updated_at = NOW() WHERE id = 1"
    );
    await client.query('COMMIT');
  }

  async function getValidToken() {
    if (!configured) return null;
    const client = await pool.connect();
    let inTx = false;
    try {
      await client.query('BEGIN');
      inTx = true;
      const result = await client.query('SELECT * FROM vk_user_tokens WHERE id = 1 FOR UPDATE');
      if (!result.rows.length) {
        await client.query('COMMIT');
        inTx = false;
        return null;
      }
      const row = result.rows[0];
      if (row.status !== 'active') {
        await client.query('COMMIT');
        inTx = false;
        throw oauthError('VK ID connection requires reconnect', 409, {
          permanent: true,
          code: 'vk_id_reconnect_required',
        });
      }
      assertRequiredScopes(row.scope);
      const expiresAt = new Date(row.access_expires_at).getTime();
      if (Number.isFinite(expiresAt) && expiresAt > now() + 5 * 60_000) {
        const token = decryptSecret(row.access_token_enc, config);
        if (token) {
          await client.query('COMMIT');
          inTx = false;
          return token;
        }
        await markReconnectRequired(client);
        inTx = false;
        await recordAdminAction('vk_id.refresh_failed', {
          error: 'stored access token cannot be decrypted',
        });
        throw oauthError('VK ID stored access token cannot be decrypted', 409, {
          permanent: true,
          code: 'vk_id_reconnect_required',
        });
      }
      const refreshToken = decryptSecret(row.refresh_token_enc, config);
      if (!refreshToken) {
        await markReconnectRequired(client);
        inTx = false;
        await recordAdminAction('vk_id.refresh_failed', {
          error: 'stored refresh token is missing or cannot be decrypted',
        });
        throw oauthError('VK ID stored refresh token cannot be decrypted', 409, {
          permanent: true,
          code: 'vk_id_reconnect_required',
        });
      }
      const refreshState = randomBytes(32).toString('hex');
      let data;
      try {
        data = await requestTokens({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          device_id: row.device_id || '',
          state: refreshState,
          ...(row.scope ? { scope: row.scope } : {}),
        });
        if (data.state !== undefined && data.state !== null && String(data.state) !== refreshState) {
          throw oauthError('VK ID refresh state mismatch', 400, {
            permanent: true,
            code: 'vk_id_state_mismatch',
          });
        }
      } catch (error) {
        if (error?.permanent) {
          await markReconnectRequired(client);
          inTx = false;
          await recordAdminAction('vk_id.refresh_failed', {
            error: String(error?.message || error).slice(0, 500),
            code: error?.code || '',
          });
          throw oauthError(String(error?.message || error), error?.status || 401, {
            permanent: true,
            code: 'vk_id_reconnect_required',
          });
        }
        await client.query('ROLLBACK');
        inTx = false;
        throw error;
      }
      const saved = await saveTokens(
        data,
        {
          deviceId: row.device_id || '',
          fallbackRefresh: refreshToken,
          fallbackScope: row.scope || '',
          fallbackUserId: row.vk_user_id || '',
        },
        client
      );
      assertRequiredScopes(saved.scope);
      await client.query('COMMIT');
      inTx = false;
      return data.access_token;
    } catch (error) {
      if (inTx) {
        await client.query('ROLLBACK').catch(() => {});
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function revokeGrant(row) {
    if (!config.vkIdRevokeUrl || !row) return;
    const token = decryptSecret(row.refresh_token_enc, config) || decryptSecret(row.access_token_enc, config);
    if (!token) return;
    const body = new URLSearchParams({
      token,
      token_type_hint: 'refresh_token',
      client_id: String(config.vkIdClientId),
    });
    if (config.vkIdClientSecret) body.set('client_secret', config.vkIdClientSecret);
    if (config.vkIdServiceToken) body.set('service_token', config.vkIdServiceToken);
    try {
      await fetchImpl(config.vkIdRevokeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // Revocation is best-effort; local tokens are still removed.
    }
  }

  async function getStatus() {
    const result = await pool.query(
      `SELECT vk_user_id, scope, access_expires_at, status, updated_at
       FROM vk_user_tokens WHERE id = 1`
    );
    const row = result.rows[0];
    return {
      configured,
      connected: Boolean(row && row.status === 'active'),
      status: row ? row.status : 'disconnected',
      vkUserId: row?.vk_user_id || null,
      scope: row?.scope || '',
      missingScopes: row?.scope ? missingScopes(row.scope) : [],
      expiresAt: row?.access_expires_at || null,
      updatedAt: row?.updated_at || null,
      redirectUri: config.vkIdRedirectUri,
      scopes: config.vkIdScopes,
      clientId: config.vkIdClientId ? String(config.vkIdClientId) : '',
      serviceTokenConfigured: Boolean(config.vkIdServiceToken),
      clientSecretConfigured: Boolean(config.vkIdClientSecret),
      revocationEnabled: Boolean(config.vkIdRevokeUrl),
    };
  }

  async function disconnect() {
    const existing = await pool.query('SELECT * FROM vk_user_tokens WHERE id = 1');
    await revokeGrant(existing.rows[0]);
    await pool.query('DELETE FROM vk_user_tokens WHERE id = 1');
    await pool.query('DELETE FROM vk_oauth_states');
  }

  return {
    configured,
    startAuth,
    handleCallback,
    getValidToken,
    getStatus,
    disconnect,
  };
}

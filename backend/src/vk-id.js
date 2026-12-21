import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from './settings.js';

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

function oauthError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  error.statusCode = status;
  error.permanent = true;
  error.retryable = false;
  return error;
}

export function createVkIdService({
  pool,
  config,
  fetchImpl = fetch,
  now = () => Date.now(),
  randomBytes = crypto.randomBytes,
}) {
  const configured = Boolean(config.vkIdClientId && config.vkIdRedirectUri);

  async function requestTokens(params) {
    const body = new URLSearchParams({
      ...params,
      client_id: String(config.vkIdClientId),
    });
    if (config.vkIdServiceToken) body.set('service_token', config.vkIdServiceToken);
    const response = await fetchImpl(config.vkIdTokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    let data;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok || !data?.access_token) {
      throw oauthError(
        `VK ID token request failed: ${data?.error || `HTTP ${response.status}`}${
          data?.error_description ? ` (${data.error_description})` : ''
        }`,
        response.status || 400
      );
    }
    return data;
  }

  async function saveTokens(data, { deviceId = '', fallbackRefresh = '', fallbackScope = '', fallbackUserId = '' } = {}) {
    const expiresIn = Number(data.expires_in) || 3600;
    const expiresAt = new Date(now() + expiresIn * 1000);
    const accessTokenEnc = encryptSecret(data.access_token, config);
    const refreshToken = data.refresh_token || fallbackRefresh;
    const refreshTokenEnc = refreshToken ? encryptSecret(refreshToken, config) : '';
    const scope = data.scope || fallbackScope || '';
    const userId = data.user_id !== undefined && data.user_id !== null ? String(data.user_id) : fallbackUserId;
    await pool.query(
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

  async function startAuth() {
    if (!configured) {
      throw oauthError('VK_ID_CLIENT_ID and VK_ID_REDIRECT_URI are required', 400);
    }
    const state = randomBytes(32).toString('hex');
    const { verifier, challenge } = createPkcePair(randomBytes);
    await pool.query('DELETE FROM vk_oauth_states WHERE expires_at < NOW()');
    await pool.query(
      `INSERT INTO vk_oauth_states (state, code_verifier, redirect_uri, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '10 minutes')`,
      [state, verifier, config.vkIdRedirectUri]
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
      `SELECT code_verifier, redirect_uri
       FROM vk_oauth_states
       WHERE state = $1 AND expires_at > NOW()`,
      [state]
    );
    if (!stateResult.rows.length) throw oauthError('VK ID OAuth state is invalid or expired', 400);
    await pool.query('DELETE FROM vk_oauth_states WHERE state = $1', [state]);
    const { code_verifier: codeVerifier, redirect_uri: redirectUri } = stateResult.rows[0];
    const data = await requestTokens({
      grant_type: 'authorization_code',
      code,
      code_verifier: codeVerifier,
      redirect_uri: redirectUri,
      device_id: deviceId || '',
      state,
    });
    if (data.state && data.state !== state) {
      throw oauthError('VK ID callback state mismatch', 400);
    }
    const saved = await saveTokens(data, { deviceId, fallbackScope: config.vkIdScopes });
    return { ...saved, vkUserId: saved.userId };
  }

  async function getValidToken() {
    if (!configured) return null;
    const result = await pool.query('SELECT * FROM vk_user_tokens WHERE id = 1');
    if (!result.rows.length) return null;
    const row = result.rows[0];
    if (row.status !== 'active') return null;
    const expiresAt = new Date(row.access_expires_at).getTime();
    if (Number.isFinite(expiresAt) && expiresAt > now() + 5 * 60_000) {
      return decryptSecret(row.access_token_enc, config) || null;
    }
    const refreshToken = decryptSecret(row.refresh_token_enc, config);
    if (!refreshToken) return null;
    try {
      const refreshState = randomBytes(32).toString('hex');
      const data = await requestTokens({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        device_id: row.device_id || '',
        state: refreshState,
        ...(config.vkIdScopes ? { scope: config.vkIdScopes } : {}),
      });
      if (data.state && data.state !== refreshState) {
        throw oauthError('VK ID refresh state mismatch', 400);
      }
      await saveTokens(data, {
        deviceId: row.device_id || '',
        fallbackRefresh: refreshToken,
        fallbackScope: row.scope || '',
        fallbackUserId: row.vk_user_id || '',
      });
      return data.access_token;
    } catch (error) {
      await pool
        .query("UPDATE vk_user_tokens SET status = 'reconnect_required', updated_at = NOW() WHERE id = 1")
        .catch(() => {});
      await pool
        .query(
          `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
           VALUES ('system', 'vk_id.refresh_failed', 'vk_id', '1', $1)`,
          [JSON.stringify({ error: String(error?.message || error).slice(0, 500) })]
        )
        .catch(() => {});
      return null;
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
      expiresAt: row?.access_expires_at || null,
      updatedAt: row?.updated_at || null,
      redirectUri: config.vkIdRedirectUri,
      scopes: config.vkIdScopes,
      clientId: config.vkIdClientId ? String(config.vkIdClientId) : '',
      serviceTokenConfigured: Boolean(config.vkIdServiceToken),
    };
  }

  async function disconnect() {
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

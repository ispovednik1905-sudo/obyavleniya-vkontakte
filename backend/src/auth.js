import crypto from 'node:crypto';
import { appErrors } from './errors.js';
import { upsertUser } from './users.js';
import { createSlidingWindowLimiter } from './rate-limiter.js';

const DEV_USER_ID = '1000001';

export function secureStringEqual(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string' || !expected) return false;
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return (
    actualBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

export function bearerToken(request) {
  const authorization = request.headers.authorization || '';
  const match = /^Bearer (.+)$/.exec(String(authorization));
  return match ? match[1] : null;
}

export function extractLaunchParams(request) {
  const value = request.headers['x-vk-launch-params'];
  return Array.isArray(value) ? value[0] : value;
}

function normalizeSign(sign) {
  return String(sign || '').replace(/ /g, '+');
}

function matchesSignature(expectedDigest, receivedSign) {
  if (!receivedSign) return false;
  const candidates = [expectedDigest.toString('base64'), expectedDigest.toString('base64url')];
  const received = normalizeSign(receivedSign);
  const receivedUrlSafe = received.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return candidates.some(
    (candidate) =>
      secureStringEqual(received, candidate) ||
      secureStringEqual(receivedUrlSafe, candidate.replace(/=+$/, ''))
  );
}

/**
 * Verifies VK Mini App launch parameters.
 *
 * VK signs only parameters with the vk_ prefix, sorted by key, with URL-encoded
 * keys and values joined by "&":
 * HMAC-SHA256(secret, "vk_key=value&vk_key2=value2..."), base64/base64url encoded.
 */
export function verifyVkLaunchParamsDetailed(launchParams, appSecret, options = {}) {
  const {
    nodeEnv = 'production',
    maxAgeSeconds = 24 * 3600,
    allowDevAuth = false,
    expectedAppId = null,
    nowSeconds = Math.floor(Date.now() / 1000),
  } = options;

  if (!launchParams) {
    if (allowDevAuth && nodeEnv !== 'production') {
      return {
        ok: true,
        reason: 'dev',
        user: {
          id: DEV_USER_ID,
          username: 'developer',
          first_name: 'Разработчик',
          last_name: '',
          photo_url: '',
          language: 'ru',
        },
      };
    }
    return { ok: false, reason: 'missing' };
  }
  if (!appSecret) return { ok: false, reason: 'invalid' };

  let params;
  try {
    params = new URLSearchParams(launchParams);
  } catch {
    return { ok: false, reason: 'invalid' };
  }

  const sign = params.get('sign');
  params.delete('sign');
  const userIdRaw = params.get('vk_user_id');
  const appIdRaw = params.get('vk_app_id');
  const tsRaw = params.get('vk_ts');
  if (!sign || !userIdRaw || !tsRaw) return { ok: false, reason: 'invalid' };

  const userId = String(userIdRaw);
  if (!/^\d{1,30}$/.test(userId)) return { ok: false, reason: 'invalid' };

  if (expectedAppId !== null && expectedAppId !== undefined) {
    if (String(appIdRaw || '') !== String(expectedAppId)) return { ok: false, reason: 'app' };
  }

  const entries = [...params.entries()]
    .filter(([key]) => key.startsWith('vk_'))
    .sort(([a], [b]) => a.localeCompare(b));
  const checkString = entries
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  const calculated = crypto.createHmac('sha256', appSecret).update(checkString).digest();
  if (!matchesSignature(calculated, sign)) return { ok: false, reason: 'invalid' };

  const timestamp = Number(tsRaw);
  if (!Number.isFinite(timestamp)) return { ok: false, reason: 'invalid' };
  if (timestamp > nowSeconds + 60) return { ok: false, reason: 'future' };
  if (nowSeconds - timestamp > maxAgeSeconds) return { ok: false, reason: 'expired' };

  return {
    ok: true,
    user: {
      id: userId,
      username: '',
      first_name: '',
      last_name: '',
      photo_url: '',
      language: params.get('vk_language') || 'ru',
    },
    params: Object.fromEntries(params.entries()),
  };
}

export function verifyVkLaunchParams(launchParams, appSecret, options = {}) {
  const result = verifyVkLaunchParamsDetailed(launchParams, appSecret, options);
  return result.ok ? result.user : null;
}

function createProfileCache({ ttlMs = 10 * 60_000, now = Date.now } = {}) {
  const entries = new Map();
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return null;
      if (entry.expiresAt <= now()) {
        entries.delete(key);
        return null;
      }
      return entry.value;
    },
    set(key, value) {
      if (entries.size > 5000) entries.clear();
      entries.set(key, { value, expiresAt: now() + ttlMs });
    },
  };
}

export function createAuthService({ pool, config, vk, now = Date.now }) {
  const adminAttempts = createSlidingWindowLimiter({ limit: 10, windowMs: 60_000, now });
  const profiles = createProfileCache({ now });
  const membership = new Map();

  function verify(request) {
    return verifyVkLaunchParamsDetailed(extractLaunchParams(request), config.vkAppSecret, {
      nodeEnv: config.nodeEnv,
      maxAgeSeconds: config.vkLaunchMaxAgeSeconds,
      allowDevAuth: config.allowDevAuth,
      expectedAppId: config.vkAppId,
    });
  }

  async function logAuthFailure(request, reason) {
    try {
      await pool.query(
        `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
         VALUES ('unknown', 'auth.failed', 'user', NULL, $1)`,
        [JSON.stringify({ reason, ip: request.ip, path: request.url })]
      );
    } catch {
      // Logging must never break authentication handling.
    }
  }

  async function loadProfileFromVk(user) {
    if (!vk || !config.vkAccessToken) return null;
    const cached = profiles.get(user.id);
    if (cached) return cached;
    try {
      const [profile] = await vk.usersGet([user.id], config.vkAccessToken);
      if (!profile) return null;
      const loaded = {
        username: profile.screen_name || profile.domain || '',
        first_name: profile.first_name || '',
        last_name: profile.last_name || '',
        photo_url: profile.photo_200 || profile.photo_100 || '',
      };
      profiles.set(user.id, loaded);
      return loaded;
    } catch {
      return null;
    }
  }

  async function authenticate(request) {
    const result = verify(request);
    if (!result.ok) {
      if (result.reason === 'expired' || result.reason === 'future') throw appErrors.authExpired();
      throw appErrors.authInvalid();
    }

    let vkUser = { ...result.user };
    let dbUser = await upsertUser(pool, vkUser);
    const hasStoredProfile = Boolean(dbUser.username || dbUser.first_name || dbUser.photo_url);
    if (!hasStoredProfile) {
      const loaded = await loadProfileFromVk(vkUser);
      if (loaded) {
        vkUser = { ...vkUser, ...loaded };
        dbUser = await upsertUser(pool, vkUser);
      }
    } else {
      vkUser = {
        ...vkUser,
        username: dbUser.username || '',
        first_name: dbUser.first_name || '',
        last_name: dbUser.last_name || '',
        photo_url: dbUser.photo_url || '',
      };
    }
    return { vkUser, dbUser, platform: 'vk', launchParams: result.params || null };
  }

  async function optional(request) {
    try {
      return await authenticate(request);
    } catch {
      return null;
    }
  }

  async function requireUser(request) {
    return authenticate(request);
  }

  function isAdminToken(request) {
    const token = bearerToken(request);
    return Boolean(token && config.adminToken && secureStringEqual(token, config.adminToken));
  }

  async function roleFor(userId) {
    const result = await pool.query('SELECT role FROM admin_users WHERE max_user_id = $1 LIMIT 1', [
      userId,
    ]);
    return result.rows[0]?.role || null;
  }

  async function requireRole(request, roles) {
    const token = bearerToken(request);
    if (token !== null) {
      if (config.adminToken && secureStringEqual(token, config.adminToken)) {
        adminAttempts.reset(request.ip);
        return { role: 'admin', via: 'token', vkUserId: null };
      }
      if (!adminAttempts.allow(request.ip)) throw appErrors.adminRateLimited();
      await logAuthFailure(request, 'invalid_admin_token');
      throw appErrors.adminForbidden(401);
    }
    if (request.headers.authorization) {
      await logAuthFailure(request, 'invalid_authorization');
      throw appErrors.adminForbidden(401);
    }

    const { vkUser } = await authenticate(request);
    const role = await roleFor(vkUser.id);
    if (!role || !roles.includes(role)) throw appErrors.adminForbidden(403);
    return { role, via: 'vk', vkUserId: vkUser.id, vkUser };
  }

  async function currentRole(request) {
    if (isAdminToken(request)) {
      adminAttempts.reset(request.ip);
      return { role: 'admin', via: 'token', vkUserId: null };
    }
    if (bearerToken(request) !== null) {
      if (!adminAttempts.allow(request.ip)) throw appErrors.adminRateLimited();
      await logAuthFailure(request, 'invalid_admin_token');
      return null;
    }
    const result = verify(request);
    if (!result.ok) return null;
    const role = await roleFor(result.user.id);
    return { role, via: 'vk', vkUserId: result.user.id };
  }

  async function getGroupMembership(request, vkUser, { force = false } = {}) {
    const required = Boolean(config.vkRequireMembership);
    const groupId = config.vkGroupId || null;
    if (!required) return { required: false, isMember: true, groupId, checkFailed: false };
    if (!config.vkGroupId) return { required: true, isMember: false, groupId: null, checkFailed: true };
    const cacheKey = `${config.vkGroupId}:${vkUser.id}`;
    if (!force) {
      const cached = membership.get(cacheKey);
      if (cached && cached.expiresAt > now()) {
        return { required: true, isMember: cached.value, groupId, checkFailed: false };
      }
    }
    let isMember = false;
    let checkFailed = false;
    try {
      const token = config.vkAccessToken || config.vkGetByIdToken;
      isMember = Boolean(await vk.groupsIsMember(config.vkGroupId, vkUser.id, token));
    } catch {
      checkFailed = true;
    }
    if (checkFailed) membership.delete(cacheKey);
    else membership.set(cacheKey, { value: isMember, expiresAt: now() + 30 * 60_000 });
    return { required: true, isMember, groupId, checkFailed };
  }

  async function requireGroupMembership(request, vkUser, options = {}) {
    return (await getGroupMembership(request, vkUser, options)).isMember;
  }

  return {
    authenticate,
    optional,
    requireUser,
    requireRole,
    currentRole,
    isAdminToken,
    verify,
    getGroupMembership,
    requireGroupMembership,
    roleFor,
  };
}

export { DEV_USER_ID };

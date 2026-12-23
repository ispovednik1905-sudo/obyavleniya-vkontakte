import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const configDirectory = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(configDirectory, '../../.env') });
dotenv.config({ path: path.resolve(configDirectory, '../.env') });

const ALLOWED_ENVS = new Set(['development', 'test', 'staging', 'production']);

function required(env, name) {
  const value = env[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Environment variable ${name} is required`);
  }
  return value.trim();
}

function optional(env, name, fallback = '') {
  const value = env[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
}

function parseBool(value, fallback = false) {
  if (value === undefined || value === '') return fallback;
  return value === 'true' || value === '1';
}

function parseInteger(env, name, { min, max, fallback, requiredValue = false }) {
  const raw = requiredValue ? required(env, name) : optional(env, name, '');
  if (raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Environment variable ${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function parseTrustProxy(value) {
  if (!value || value === 'false') return false;
  if (value === 'true') return true;
  const numeric = Number(value);
  return Number.isInteger(numeric) ? numeric : value;
}

export function loadConfig(env = process.env) {
  const nodeEnv = required(env, 'NODE_ENV');
  if (!ALLOWED_ENVS.has(nodeEnv)) {
    throw new Error(`NODE_ENV must be one of: ${[...ALLOWED_ENVS].join(', ')}`);
  }
  const isProduction = nodeEnv === 'production';
  const allowDevAuth = parseBool(env.ALLOW_DEV_AUTH);
  if (allowDevAuth && isProduction) {
    throw new Error('ALLOW_DEV_AUTH cannot be enabled in production');
  }

  const databaseUrl = required(env, 'DATABASE_URL');

  if (isProduction) {
    for (const name of [
      'VK_APP_ID',
      'VK_APP_SECRET',
      'VK_ACCESS_TOKEN',
      'VK_GROUP_ID',
      'VK_MINI_APP_URL',
      'ADMIN_TOKEN',
      'CORS_ORIGINS',
    ]) {
      required(env, name);
    }
  }

  const adminToken = optional(env, 'ADMIN_TOKEN');
  if (isProduction && adminToken && adminToken.length < 32) {
    throw new Error('ADMIN_TOKEN must contain at least 32 characters in production');
  }

  const vkAppId = parseInteger(env, 'VK_APP_ID', { min: 1, max: 9_999_999_999, fallback: null });
  const vkGroupId = parseInteger(env, 'VK_GROUP_ID', { min: 1, max: 9_999_999_999, fallback: null });
  const vkGroupName = optional(env, 'VK_GROUP_NAME', 'bazar_krasnoyarsk');
  const vkGroupUrl = optional(
    env,
    'VK_GROUP_URL',
    vkGroupId ? `https://vk.com/club${vkGroupId}` : ''
  );
  const vkMiniAppUrl = optional(
    env,
    'VK_MINI_APP_URL',
    vkAppId ? `https://vk.ru/app${vkAppId}` : ''
  );

  const corsOrigins = optional(env, 'CORS_ORIGINS', isProduction ? '' : 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const maxBotToken = optional(env, 'MAX_BOT_TOKEN');
  const maxPublishChatId = optional(env, 'MAX_PUBLISH_CHAT_ID', optional(env, 'PUBLISH_CHAT_ID'));

  const secretsKey = optional(env, 'SECRETS_KEY');
  if (isProduction && secretsKey.length < 32) {
    throw new Error('SECRETS_KEY must contain at least 32 characters in production');
  }

  const vkIdClientId = optional(env, 'VK_ID_CLIENT_ID');
  const vkIdServiceToken = optional(env, 'VK_ID_SERVICE_TOKEN');
  const vkIdRedirectUri = optional(
    env,
    'VK_ID_REDIRECT_URI',
    isProduction ? '' : 'http://localhost:3000/api/auth/vk/callback'
  );
  const vkIdAuthorizeUrl = optional(env, 'VK_ID_AUTHORIZE_URL', 'https://id.vk.ru/authorize');
  const vkIdTokenUrl = optional(env, 'VK_ID_TOKEN_URL', 'https://id.vk.ru/oauth2/auth');
  const vkIdRevokeUrl = optional(env, 'VK_ID_REVOKE_URL', 'https://id.vk.ru/oauth2/revoke');
  const vkIdScopes = optional(env, 'VK_ID_SCOPES', 'wall photos groups');
  if (isProduction && vkIdClientId) {
    if (!vkIdRedirectUri) {
      throw new Error('VK_ID_REDIRECT_URI is required when VK_ID_CLIENT_ID is set in production');
    }
    if (!/^https:\/\//i.test(vkIdRedirectUri)) {
      throw new Error('VK_ID_REDIRECT_URI must use https in production');
    }
    for (const [name, value] of [
      ['VK_ID_AUTHORIZE_URL', vkIdAuthorizeUrl],
      ['VK_ID_TOKEN_URL', vkIdTokenUrl],
    ]) {
      if (!/^https:\/\//i.test(value)) {
        throw new Error(`${name} must use https in production`);
      }
    }
  }

  return {
    nodeEnv,
    isProduction,
    port: parseInteger(env, 'PORT', { min: 1, max: 65535, fallback: 3000 }),
    logLevel: optional(env, 'LOG_LEVEL', 'info'),
    databaseUrl,

    vkAppId,
    vkAppSecret: optional(env, 'VK_APP_SECRET'),
    vkAccessToken: optional(env, 'VK_ACCESS_TOKEN'),
    vkGetByIdToken: optional(env, 'VK_GET_BY_ID_TOKEN'),
    secretsKey,
    vkIdClientId,
    vkIdServiceToken,
    vkIdRedirectUri,
    vkIdAuthorizeUrl,
    vkIdTokenUrl,
    vkIdRevokeUrl,
    vkIdScopes,
    vkGroupId,
    vkGroupName,
    vkGroupUrl,
    vkApiVersion: optional(env, 'VK_API_VERSION', '5.199'),
    vkApiUrl: optional(env, 'VK_API_URL', 'https://api.vk.ru/method'),
    vkApiMonthlyLimit: parseInteger(env, 'VK_API_MONTHLY_LIMIT', {
      min: 100,
      max: 1_000_000_000,
      fallback: 10_000,
    }),
    vkMiniAppUrl,
    vkWallPublishEnabled: parseBool(env.VK_WALL_PUBLISH_ENABLED, true),
    vkRequireMembership: parseBool(env.VK_REQUIRE_GROUP_MEMBERSHIP),
    vkLaunchMaxAgeSeconds: parseInteger(env, 'VK_LAUNCH_MAX_AGE_SECONDS', {
      min: 60,
      max: 7 * 24 * 3600,
      fallback: 6 * 3600,
    }),
    allowDevAuth,

    maxBotToken,
    maxPublishChatId,
    maxMessagesUrl: optional(env, 'MAX_MESSAGES_URL', 'https://platform-api2.max.ru/messages'),
    maxUploadUrl: optional(env, 'MAX_UPLOAD_URL', 'https://platform-api2.max.ru/uploads?type=image'),
    maxApiAuthScheme: optional(env, 'MAX_API_AUTH_SCHEME'),
    maxCrosspostEnabled: Boolean(maxBotToken && maxPublishChatId),
    autoModerationEnabled: parseBool(env.AUTO_MODERATION_ENABLED, true),

    adminToken,
    corsOrigins,
    trustProxy: parseTrustProxy(optional(env, 'TRUST_PROXY', 'false')),
    mediaDirectory: optional(env, 'MEDIA_DIRECTORY', './data/media'),
    mediaMaxBytes: parseInteger(env, 'MEDIA_MAX_BYTES', {
      min: 1024,
      max: 50 * 1024 * 1024,
      fallback: 10 * 1024 * 1024,
    }),
    mediaMaxWidth: parseInteger(env, 'MEDIA_MAX_WIDTH', { min: 200, max: 5000, fallback: 2000 }),
    mediaUrlSecret: optional(env, 'MEDIA_URL_SECRET'),
    mediaUrlTtlSeconds: parseInteger(env, 'MEDIA_URL_TTL_SECONDS', {
      min: 60,
      max: 7 * 24 * 3600,
      fallback: 3600,
    }),
    staticDirectory: optional(env, 'FRONTEND_DIST', './frontend/dist'),
    privacyVersion: optional(env, 'PRIVACY_VERSION', '2026-12-01'),

    maintenance: {
      mediaOrphanTtlHours: parseInteger(env, 'MEDIA_ORPHAN_TTL_HOURS', {
        min: 1,
        max: 24 * 365,
        fallback: 24,
      }),
      mediaCleanupIntervalMs: parseInteger(env, 'MEDIA_CLEANUP_INTERVAL_MS', {
        min: 60_000,
        max: 7 * 24 * 3600 * 1000,
        fallback: 3600 * 1000,
      }),
      retentionIntervalMs: parseInteger(env, 'RETENTION_INTERVAL_MS', {
        min: 60_000,
        max: 30 * 24 * 3600 * 1000,
        fallback: 24 * 3600 * 1000,
      }),
      retentionSyncLogsDays: parseInteger(env, 'RETENTION_SYNC_LOGS_DAYS', {
        min: 1,
        max: 3650,
        fallback: 90,
      }),
      retentionUsageDays: parseInteger(env, 'RETENTION_USAGE_DAYS', {
        min: 1,
        max: 3650,
        fallback: 180,
      }),
      retentionAdminActionsDays: parseInteger(env, 'RETENTION_ADMIN_ACTIONS_DAYS', {
        min: 1,
        max: 3650,
        fallback: 365,
      }),
      retentionWebhookDays: parseInteger(env, 'RETENTION_WEBHOOK_DAYS', {
        min: 1,
        max: 3650,
        fallback: 30,
      }),
    },

    quotas: {
      listingsPerDay: parseInteger(env, 'LISTINGS_PER_DAY', { min: 1, max: 1000, fallback: 20 }),
      uploadsPerDay: parseInteger(env, 'UPLOADS_PER_DAY', { min: 1, max: 10_000, fallback: 100 }),
      uploadsPerHour: parseInteger(env, 'UPLOADS_PER_HOUR', { min: 1, max: 10_000, fallback: 60 }),
      listingsPerMinute: parseInteger(env, 'LISTINGS_PER_MINUTE', { min: 1, max: 10_000, fallback: 5 }),
      uploadsPerMinute: parseInteger(env, 'UPLOADS_PER_MINUTE', { min: 1, max: 10_000, fallback: 20 }),
      complaintsPerMinute: parseInteger(env, 'COMPLAINTS_PER_MINUTE', {
        min: 1,
        max: 10_000,
        fallback: 5,
      }),
      requestsPerMinute: parseInteger(env, 'REQUESTS_PER_MINUTE', {
        min: 10,
        max: 100_000,
        fallback: 100,
      }),
    },

    queue: {
      pollIntervalMs: parseInteger(env, 'PUBLISH_QUEUE_POLL_MS', {
        min: 100,
        max: 60_000,
        fallback: 800,
      }),
      maxAttempts: parseInteger(env, 'PUBLISH_MAX_ATTEMPTS', { min: 1, max: 20, fallback: 5 }),
      maxDeleteAttempts: parseInteger(env, 'DELETE_MAX_ATTEMPTS', { min: 1, max: 100, fallback: 20 }),
      retryBaseMs: parseInteger(env, 'PUBLISH_RETRY_BASE_MS', {
        min: 500,
        max: 300_000,
        fallback: 5000,
      }),
      retryMaxMs: parseInteger(env, 'PUBLISH_RETRY_MAX_MS', {
        min: 1000,
        max: 3_600_000,
        fallback: 900_000,
      }),
      cleanupIntervalMs: parseInteger(env, 'PUBLISH_CLEANUP_INTERVAL_MS', {
        min: 10_000,
        max: 3_600_000,
        fallback: 300_000,
      }),
    },

    complaintReviewThreshold: parseInteger(env, 'COMPLAINT_REVIEW_THRESHOLD', {
      min: 1,
      max: 1000,
      fallback: 3,
    }),
  };
}
import crypto from 'node:crypto';
import {
  DEFAULT_PUBLICATION_WINDOW,
  isValidTimeZone,
  isValidWindowTime,
  normalizePublicationWindow,
} from './publication-window.js';

export const SETTING_KEYS = {
  maxCrosspostEnabled: 'max_crosspost_enabled',
  autoModerationEnabled: 'auto_moderation_enabled',
  maxBotToken: 'max_bot_token',
  maxPublishChatId: 'max_publish_chat_id',
  publicationWindow: 'publication_window',
};

function deriveKey(source) {
  return crypto.createHash('sha256').update(`app-settings:${source}`).digest();
}

function legacySecretSource(config) {
  return config?.mediaUrlSecret || config?.vkAppSecret || 'local-dev-settings';
}

function secretKey(config) {
  return deriveKey(config?.secretsKey || legacySecretSource(config));
}

function decryptWithKey(raw, key) {
  const parts = raw.split(':');
  if (parts.length !== 4) return null;
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const data = Buffer.from(parts[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function encryptSecret(value, config) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(config), iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptSecret(raw, config) {
  if (typeof raw !== 'string') return '';
  if (!raw.startsWith('enc:')) return raw;
  const primary = decryptWithKey(raw, secretKey(config));
  if (primary !== null) return primary;
  if (config?.secretsKey) {
    const legacy = decryptWithKey(raw, deriveKey(legacySecretSource(config)));
    if (legacy !== null) return legacy;
  }
  return '';
}

async function readSettingRaw(db, key) {
  const result = await db.query('SELECT value FROM app_settings WHERE key = $1', [key]);
  return result.rows.length ? result.rows[0].value : null;
}

async function readSettingBool(db, key, fallback) {
  const raw = await readSettingRaw(db, key);
  if (raw === null) return fallback;
  return raw === 'true' || raw === '1';
}

export async function writeSetting(db, key, value) {
  const raw = typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value);
  await db.query(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE
       SET value = EXCLUDED.value,
           updated_at = NOW()`,
    [key, raw]
  );
}

export async function writeSecretSetting(db, key, value, config) {
  await writeSetting(db, key, encryptSecret(value, config));
}

export async function getEffectiveMaxSettings(db, config) {
  const tokenRaw = await readSettingRaw(db, SETTING_KEYS.maxBotToken);
  const chatIdRaw = await readSettingRaw(db, SETTING_KEYS.maxPublishChatId);
  const botToken = tokenRaw !== null ? decryptSecret(tokenRaw, config) : config?.maxBotToken || '';
  const chatId = chatIdRaw !== null ? chatIdRaw : config?.maxPublishChatId || '';
  const configured = Boolean(botToken && chatId);
  const enabledRaw = await readSettingRaw(db, SETTING_KEYS.maxCrosspostEnabled);
  const enabled = configured
    ? enabledRaw === null
      ? true
      : enabledRaw === 'true' || enabledRaw === '1'
    : false;
  return {
    configured,
    enabled,
    botToken,
    chatId,
    messagesUrl: config?.maxMessagesUrl,
    uploadUrl: config?.maxUploadUrl,
  };
}

export function maxCrosspostConfigured(config) {
  return Boolean(config?.maxBotToken && config?.maxPublishChatId);
}

export async function getEffectiveMaxCrosspostEnabled(db, config) {
  return (await getEffectiveMaxSettings(db, config)).enabled;
}

export async function getEffectiveAutoModerationEnabled(db, config) {
  return readSettingBool(
    db,
    SETTING_KEYS.autoModerationEnabled,
    config?.autoModerationEnabled ?? true
  );
}

export async function withRuntimeConfig(db, config) {
  if (!config) return config;
  const max = await getEffectiveMaxSettings(db, config);
  return {
    ...config,
    maxCrosspostEnabled: max.enabled,
    maxBotToken: max.botToken,
    maxPublishChatId: max.chatId,
  };
}

export async function getPublicationWindow(db) {
  let raw;
  try {
    raw = await readSettingRaw(db, SETTING_KEYS.publicationWindow);
  } catch {
    raw = null;
  }
  if (!raw) return { ...DEFAULT_PUBLICATION_WINDOW };
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return normalizePublicationWindow(parsed);
  } catch {
    return { ...DEFAULT_PUBLICATION_WINDOW };
  }
}

export async function setPublicationWindow(db, input) {
  const source = input && typeof input === 'object' ? input : {};
  if (source.start !== undefined && !isValidWindowTime(source.start)) {
    throw Object.assign(new Error('Invalid publication window start time'), { code: 'window.time_invalid' });
  }
  if (source.end !== undefined && !isValidWindowTime(source.end)) {
    throw Object.assign(new Error('Invalid publication window end time'), { code: 'window.time_invalid' });
  }
  if (source.timezone !== undefined && !isValidTimeZone(source.timezone)) {
    throw Object.assign(new Error('Invalid publication window timezone'), { code: 'window.timezone_invalid' });
  }
  const window = normalizePublicationWindow(source);
  await writeSetting(db, SETTING_KEYS.publicationWindow, JSON.stringify(window));
  return window;
}

export async function getAdminSettings(db, config) {
  const max = await getEffectiveMaxSettings(db, config);
  const autoModerationEnabled = await getEffectiveAutoModerationEnabled(db, config);
  return {
    maxCrosspost: {
      configured: max.configured,
      enabled: max.enabled,
      tokenConfigured: Boolean(max.botToken),
      chatId: max.chatId,
      envEnabled: Boolean(config?.maxCrosspostEnabled),
    },
    autoModeration: {
      enabled: autoModerationEnabled,
    },
    publicationWindow: await getPublicationWindow(db),
  };
}

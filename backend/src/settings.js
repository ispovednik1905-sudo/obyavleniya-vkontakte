export const SETTING_KEYS = {
  maxCrosspostEnabled: 'max_crosspost_enabled',
  autoModerationEnabled: 'auto_moderation_enabled',
};

export function maxCrosspostConfigured(config) {
  return Boolean(config?.maxBotToken && config?.maxPublishChatId);
}

async function readSettingBool(db, key, fallback) {
  const result = await db.query('SELECT value FROM app_settings WHERE key = $1', [key]);
  if (!result.rows.length) return fallback;
  return result.rows[0].value === 'true' || result.rows[0].value === '1';
}

export async function writeSetting(db, key, value) {
  const raw = value ? 'true' : 'false';
  await db.query(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE
       SET value = EXCLUDED.value,
           updated_at = NOW()`,
    [key, raw]
  );
}

export async function getEffectiveMaxCrosspostEnabled(db, config) {
  if (!maxCrosspostConfigured(config)) return false;
  return readSettingBool(
    db,
    SETTING_KEYS.maxCrosspostEnabled,
    Boolean(config?.maxCrosspostEnabled)
  );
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
  const maxCrosspostEnabled = await getEffectiveMaxCrosspostEnabled(db, config);
  return { ...config, maxCrosspostEnabled };
}

export async function getAdminSettings(db, config) {
  const maxCrosspostEnabled = await getEffectiveMaxCrosspostEnabled(db, config);
  const autoModerationEnabled = await getEffectiveAutoModerationEnabled(db, config);
  return {
    maxCrosspost: {
      configured: maxCrosspostConfigured(config),
      enabled: maxCrosspostEnabled,
      envEnabled: Boolean(config?.maxCrosspostEnabled),
    },
    autoModeration: {
      enabled: autoModerationEnabled,
    },
  };
}

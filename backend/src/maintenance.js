import fs from 'node:fs/promises';
import path from 'node:path';
import { isPathInside } from './upload.js';

export async function cleanupOrphanMedia(ctx) {
  const { pool, config, storage } = ctx;
  const ttlHours = config?.maintenance?.mediaOrphanTtlHours ?? 24;
  const mediaDirectory = path.resolve(storage?.mediaDirectory || config.mediaDirectory);
  let removedAssets = 0;
  let removedFiles = 0;

  const orphanRows = await pool.query(
    `SELECT m.id, m.file_path
     FROM media_assets m
     WHERE NOT EXISTS (
       SELECT 1 FROM listing_media lm WHERE lm.asset_id = m.id
     )
       AND m.created_at < NOW() - ($1 * INTERVAL '1 hour')
     LIMIT 500`,
    [ttlHours]
  );
  for (const row of orphanRows.rows) {
    if (row.file_path && isPathInside(mediaDirectory, row.file_path)) {
      await fs.rm(row.file_path, { force: true }).catch(() => {});
    }
    const deleted = await pool.query(
      `DELETE FROM media_assets m
       WHERE m.id = $1
         AND NOT EXISTS (
           SELECT 1 FROM listing_media lm WHERE lm.asset_id = m.id
         )`,
      [row.id]
    );
    removedAssets += deleted.rowCount || 0;
  }

  let entries;
  try {
    entries = await fs.readdir(mediaDirectory, { withFileTypes: true });
  } catch {
    entries = [];
  }
  if (entries.length) {
    const referenced = await pool.query('SELECT file_path FROM media_assets');
    const referencedPaths = new Set(
      referenced.rows.map((row) => path.resolve(String(row.file_path)))
    );
    const cutoff = Date.now() - ttlHours * 3600 * 1000;
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const fullPath = path.resolve(mediaDirectory, entry.name);
      if (!isPathInside(mediaDirectory, fullPath)) continue;
      if (referencedPaths.has(fullPath)) continue;
      let stat;
      try {
        stat = await fs.stat(fullPath);
      } catch {
        continue;
      }
      if (stat.mtimeMs >= cutoff) continue;
      await fs.rm(fullPath, { force: true }).catch(() => {});
      removedFiles += 1;
    }
  }

  return { removedAssets, removedFiles };
}

export async function runRetention(ctx) {
  const { pool, config } = ctx;
  const maintenance = config?.maintenance || {};
  const syncLogsDays = maintenance.retentionSyncLogsDays ?? 90;
  const webhookDays = maintenance.retentionWebhookDays ?? 30;
  const usageDays = maintenance.retentionUsageDays ?? 180;
  const adminActionsDays = maintenance.retentionAdminActionsDays ?? 365;

  const syncLogs = await pool.query(
    `DELETE FROM sync_logs WHERE created_at < NOW() - ($1 * INTERVAL '1 day')`,
    [syncLogsDays]
  );
  const webhookEvents = await pool.query(
    `DELETE FROM processed_webhook_events WHERE created_at < NOW() - ($1 * INTERVAL '1 day')`,
    [webhookDays]
  );
  const usageDaily = await pool.query(`DELETE FROM usage_daily WHERE day < CURRENT_DATE - ($1::int)`, [
    usageDays,
  ]);
  const adminActions = await pool.query(
    `DELETE FROM admin_actions WHERE created_at < NOW() - ($1 * INTERVAL '1 day')`,
    [adminActionsDays]
  );

  return {
    syncLogs: syncLogs.rowCount || 0,
    webhookEvents: webhookEvents.rowCount || 0,
    usageDaily: usageDaily.rowCount || 0,
    adminActions: adminActions.rowCount || 0,
  };
}

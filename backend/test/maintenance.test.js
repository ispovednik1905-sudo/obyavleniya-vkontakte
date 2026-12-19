import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { cleanupOrphanMedia, runRetention } from '../src/maintenance.js';
import { testConfig } from './helpers.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

test('maintenance: orphan media cleanup and retention', { skip, timeout: 30_000 }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-vk-maintenance-'));
  const config = testConfig({ DATABASE_URL: databaseUrl, MEDIA_DIRECTORY: mediaDirectory });
  const storage = { mediaDirectory };

  t.after(async () => {
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true });
  });

  await pool.query(`TRUNCATE listings, complaints, publish_queue, media_assets, listing_media,
    usage_daily, sync_logs, admin_actions, admin_users, processed_webhook_events, users
    RESTART IDENTITY CASCADE`);

  await pool.query("INSERT INTO users (user_id, username, first_name) VALUES ('42', 'seller', 'Ivan')");
  const listing = await pool.query(
    `INSERT INTO listings
       (user_id, title, description, category_code, phone, status, moderation_status)
     VALUES ('42', 'Телефон', 'Описание', 'electronics', '+7 900 000-00-00', 'published', 'approved')
     RETURNING id`
  );
  const listingId = listing.rows[0].id;

  const orphanId = crypto.randomUUID();
  const orphanFile = path.join(mediaDirectory, `${orphanId}.jpg`);
  const referencedId = crypto.randomUUID();
  const referencedFile = path.join(mediaDirectory, `${referencedId}.jpg`);
  const strayOldFile = path.join(mediaDirectory, 'stray-old.jpg');
  const strayFreshFile = path.join(mediaDirectory, 'stray-fresh.jpg');
  const tmpDir = path.join(mediaDirectory, '.tmp');
  const tmpOldFile = path.join(tmpDir, 'old.tmp');
  await fs.mkdir(tmpDir, { recursive: true });
  for (const file of [orphanFile, referencedFile, strayOldFile, strayFreshFile, tmpOldFile]) {
    await fs.writeFile(file, 'image');
  }
  const oldTime = new Date(Date.now() - 48 * 3600 * 1000);
  for (const file of [orphanFile, referencedFile, strayOldFile, tmpOldFile]) {
    await fs.utimes(file, oldTime, oldTime);
  }

  await pool.query(
    `INSERT INTO media_assets (id, user_id, file_path, mime_type, original_name, created_at)
     VALUES ($1, '42', $2, 'image/jpeg', 'orphan.jpg', NOW() - INTERVAL '48 hours')`,
    [orphanId, orphanFile]
  );
  await pool.query(
    `INSERT INTO media_assets (id, user_id, file_path, mime_type, original_name, created_at)
     VALUES ($1, '42', $2, 'image/jpeg', 'referenced.jpg', NOW() - INTERVAL '48 hours')`,
    [referencedId, referencedFile]
  );
  await pool.query(
    'INSERT INTO listing_media (listing_id, asset_id, position) VALUES ($1, $2, 0)',
    [listingId, referencedId]
  );

  await t.test('cleanupOrphanMedia removes unreferenced old assets and files only', async () => {
    const result = await cleanupOrphanMedia({ pool, config, storage });
    assert.equal(result.removedAssets, 1);
    assert.equal(result.removedFiles, 1);

    const assets = await pool.query('SELECT id FROM media_assets');
    assert.deepEqual(
      assets.rows.map((row) => row.id),
      [referencedId]
    );
    await assert.rejects(fs.access(orphanFile));
    await fs.access(referencedFile);
    await assert.rejects(fs.access(strayOldFile));
    await fs.access(strayFreshFile);
    await fs.access(tmpOldFile);
  });

  await t.test('runRetention removes only rows older than configured periods', async () => {
    await pool.query(
      `INSERT INTO sync_logs (source_platform, target_platform, status, created_at) VALUES
         ('vk', 'vk', 'success', NOW() - INTERVAL '100 days'),
         ('vk', 'vk', 'success', NOW() - INTERVAL '10 days')`
    );
    await pool.query(
      `INSERT INTO processed_webhook_events (provider, group_id, provider_event_id, payload, created_at) VALUES
         ('vk', '1', 'old-event', '{}'::jsonb, NOW() - INTERVAL '40 days'),
         ('vk', '1', 'new-event', '{}'::jsonb, NOW() - INTERVAL '5 days')`
    );
    await pool.query(
      `INSERT INTO usage_daily (user_id, day, uploads, listings) VALUES
         ('42', CURRENT_DATE - 200, 1, 1),
         ('42', CURRENT_DATE - 10, 1, 1)`
    );
    await pool.query(
      `INSERT INTO admin_actions (actor_id, action, created_at) VALUES
         ('admin-token', 'old.action', NOW() - INTERVAL '400 days'),
         ('admin-token', 'new.action', NOW() - INTERVAL '30 days')`
    );

    const result = await runRetention({ pool, config });
    assert.equal(result.syncLogs, 1);
    assert.equal(result.webhookEvents, 1);
    assert.equal(result.usageDaily, 1);
    assert.equal(result.adminActions, 1);

    const remainingSync = await pool.query('SELECT COUNT(*)::int AS count FROM sync_logs');
    assert.equal(remainingSync.rows[0].count, 1);
    const remainingWebhook = await pool.query(
      "SELECT provider_event_id FROM processed_webhook_events"
    );
    assert.deepEqual(
      remainingWebhook.rows.map((row) => row.provider_event_id),
      ['new-event']
    );
    const remainingUsage = await pool.query(
      'SELECT EXTRACT(DAY FROM AGE(CURRENT_DATE, day))::int AS days FROM usage_daily'
    );
    assert.equal(remainingUsage.rows.length, 1);
    assert.equal(remainingUsage.rows[0].days, 10);
    const remainingAdmin = await pool.query('SELECT action FROM admin_actions');
    assert.deepEqual(
      remainingAdmin.rows.map((row) => row.action),
      ['new.action']
    );
  });
});

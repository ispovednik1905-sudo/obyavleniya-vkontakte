import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { processPublishQueue } from '../src/publish-queue.js';
import { signLaunchParams, testConfig } from './helpers.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

function launch(userId) {
  return { 'x-vk-launch-params': signLaunchParams({ userId, ts: Math.floor(Date.now() / 1000) }) };
}

test('partial publish: successful MAX crosspost keeps listing published when VK fails', { skip, timeout: 60_000 }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-vk-partial-'));
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    MEDIA_DIRECTORY: mediaDirectory,
    MAX_BOT_TOKEN: 'max-token',
    MAX_PUBLISH_CHAT_ID: '-100123',
    LISTINGS_PER_MINUTE: '100',
  });
  const vk = {
    async usersGet() {
      return [];
    },
    async groupsIsMember() {
      return true;
    },
    async wallPost() {
      const error = new Error('VK ID granted scope is missing required permissions: wall, photos');
      error.permanent = true;
      error.retryable = false;
      throw error;
    },
  };
  const max = {
    async publish() {
      return { mid: 'mid.test-partial' };
    },
    async upload() {
      return 'image-token';
    },
    async delete() {
      return true;
    },
  };
  const storage = {
    mediaDirectory,
    async ensureDirectories() {
      await fs.mkdir(mediaDirectory, { recursive: true });
    },
  };
  const app = await buildApp({ config, pool, vk, max, storage, logger: false });

  t.after(async () => {
    await pool
      .query('TRUNCATE listings, media_assets, listing_media, publish_queue, usage_daily, sync_logs, admin_actions RESTART IDENTITY CASCADE')
      .catch(() => {});
    await app.close();
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true });
  });

  const schema = await pool.query('SELECT version FROM schema_migrations LIMIT 1').catch(() => null);
  assert.ok(schema, 'run migrations before partial publish tests');
  await pool.query('TRUNCATE listings, media_assets, listing_media, publish_queue, usage_daily, sync_logs, admin_actions RESTART IDENTITY CASCADE');

  const created = await app.inject({
    method: 'POST',
    url: '/api/listings',
    headers: launch(42),
    payload: {
      title: 'Проверка частичной публикации',
      description: 'MAX публикуется, VK временно недоступен',
      price: 1000,
      categoryCode: 'electronics',
      subcategoryCode: 'electronics_phones',
      phone: '+7 900 123-45-67',
      phoneConsent: true,
      privacyVersion: '2026-12-01',
      clientRequestId: crypto.randomUUID(),
      imageAssetIds: [],
    },
  });
  assert.equal(created.statusCode, 202);
  const listingId = created.json().id;

  const processed = await processPublishQueue({ pool, config, vk, max, storage });
  assert.equal(processed, 2);

  const row = await pool.query(
    'SELECT status, sync_status, vk_post_id, max_message_id, publish_error, published_at FROM listings WHERE id = $1',
    [listingId]
  );
  assert.equal(row.rows[0].status, 'published');
  assert.equal(row.rows[0].sync_status, 'published');
  assert.equal(row.rows[0].vk_post_id, null);
  assert.equal(row.rows[0].max_message_id, 'mid.test-partial');
  assert.match(row.rows[0].publish_error, /missing required permissions/);
  assert.ok(row.rows[0].published_at);

  const tasks = await pool.query(
    'SELECT platform, status FROM publish_queue WHERE listing_id = $1 ORDER BY platform',
    [listingId]
  );
  assert.deepEqual(tasks.rows, [
    { platform: 'max', status: 'done' },
    { platform: 'vk', status: 'failed' },
  ]);

  const status = await app.inject({
    method: 'GET',
    url: `/api/listings/${listingId}/status`,
    headers: launch(42),
  });
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().status, 'published');
  assert.equal(status.json().max_published, true);
  assert.equal(status.json().published, false);
});

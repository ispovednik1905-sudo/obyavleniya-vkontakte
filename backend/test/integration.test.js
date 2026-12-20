import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { processPublishQueue } from '../src/publish-queue.js';
import { signLaunchParams, testConfig, TEST_ADMIN_TOKEN } from './helpers.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

function launch(userId) {
  return { 'x-vk-launch-params': signLaunchParams({ userId, ts: Math.floor(Date.now() / 1000) }) };
}

function createFakeVk() {
  const deleted = [];
  const messages = [];
  let nextPost = 100;
  return {
    deleted,
    messages,
    async usersGet() {
      return [];
    },
    async groupsIsMember() {
      return true;
    },
    async messagesSend({ userId, message }) {
      messages.push({ userId: String(userId), message });
      return 1;
    },
    async uploadWallPhoto() {
      return `photo-777_${nextPost}`;
    },
    async wallPost() {
      nextPost += 1;
      return { postId: String(nextPost) };
    },
    async wallDelete({ postId }) {
      deleted.push(String(postId));
      return true;
    },
  };
}

test(
  'integration: VK publication, complaints, hide and delete lifecycle',
  { skip, timeout: 60_000 },
  async (t) => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-vk-integration-'));
    const config = testConfig({
      DATABASE_URL: databaseUrl,
      MEDIA_DIRECTORY: mediaDirectory,
    });
    const vk = createFakeVk();
    const storage = {
      mediaDirectory,
      async ensureDirectories() {
        await fs.mkdir(mediaDirectory, { recursive: true });
      },
    };

    const app = await buildApp({ config, pool, vk: vk, max: null, storage, logger: false });

    t.after(async () => {
      await app.close();
      await pool.end();
      await fs.rm(mediaDirectory, { recursive: true, force: true });
    });

    const schema = await pool.query('SELECT version FROM schema_migrations LIMIT 1').catch(() => null);
    assert.ok(schema, 'run migrations before integration tests');

    await pool.query(`TRUNCATE listings, complaints, publish_queue, media_assets, listing_media,
      usage_daily, sync_logs, admin_actions, admin_users, app_settings RESTART IDENTITY CASCADE`);
    await pool.query(
      "INSERT INTO admin_users (max_user_id, role, added_by) VALUES ('900', 'admin', 'test')"
    );

    const createPayload = (overrides = {}) => ({
      title: 'Телефон',
      description: 'Отличное состояние',
      price: 1000,
      categoryCode: 'electronics',
      subcategoryCode: 'electronics_phones',
      phone: '+7 900 123-45-67',
      phoneConsent: true,
      privacyVersion: '2026-12-01',
      clientRequestId: crypto.randomUUID(),
      imageAssetIds: [],
      ...overrides,
    });

    let firstListingId;

    await t.test('creates a listing and queues VK publication', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/listings',
        headers: launch(42),
        payload: createPayload(),
      });
      assert.equal(response.statusCode, 202);
      const body = response.json();
      firstListingId = body.id;
      assert.equal(body.status, 'pending');
      const queued = await pool.query(
        "SELECT platform, action FROM publish_queue WHERE listing_id = $1",
        [firstListingId]
      );
      assert.deepEqual(queued.rows, [{ platform: 'vk', action: 'publish' }]);
    });

    await t.test('worker publishes to VK and marks the listing as published', async () => {
      const processed = await processPublishQueue({ pool, config, vk, storage, max: null });
      assert.equal(processed, 1);
      const row = await pool.query('SELECT status, vk_post_id FROM listings WHERE id = $1', [
        firstListingId,
      ]);
      assert.equal(row.rows[0].status, 'published');
      assert.ok(row.rows[0].vk_post_id);
    });

    await t.test('published listing is visible in public search', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/listings' });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().listings.length, 1);
    });

    await t.test('complaints hide the listing at threshold until moderation approves it', async () => {
      const first = await app.inject({
        method: 'POST',
        url: '/api/complaints',
        headers: launch(42),
        payload: { listingId: firstListingId, reason: 'Спам' },
      });
      assert.equal(first.statusCode, 201);
      const duplicate = await app.inject({
        method: 'POST',
        url: '/api/complaints',
        headers: launch(42),
        payload: { listingId: firstListingId, reason: 'Спам' },
      });
      assert.equal(duplicate.statusCode, 200);
      assert.equal(duplicate.json().duplicate, true);

      for (const userId of [43, 44]) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/complaints',
          headers: launch(userId),
          payload: { listingId: firstListingId, reason: 'Спам' },
        });
        assert.equal(response.statusCode, 201);
        if (userId === 44) assert.equal(response.json().complaints, 3);
      }

      const listing = await pool.query('SELECT moderation_status FROM listings WHERE id = $1', [
        firstListingId,
      ]);
      assert.equal(listing.rows[0].moderation_status, 'pending');
      assert.ok(vk.messages.some((item) => item.userId === '900'));
      assert.ok(vk.messages.some((item) => item.message.includes('Новая жалоба')));
      const hiddenFromSearch = await app.inject({ method: 'GET', url: '/api/listings' });
      assert.equal(hiddenFromSearch.json().listings.length, 0);

      const approve = await app.inject({
        method: 'POST',
        url: `/api/moderation/${firstListingId}/approve`,
        headers: { authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
      });
      assert.equal(approve.statusCode, 202);
      const visibleAgain = await app.inject({ method: 'GET', url: '/api/listings' });
      assert.equal(visibleAgain.json().listings.length, 1);
    });

    await t.test('hide keeps the row, deletes the VK post and sets status hidden', async () => {
      const response = await app.inject({
        method: 'POST',
        url: `/api/listings/${firstListingId}/hide`,
        headers: launch(42),
      });
      assert.equal(response.statusCode, 202);
      assert.equal(response.json().pending_tasks, 1);
      await processPublishQueue({ pool, config, vk, storage, max: null });
      const row = await pool.query(
        'SELECT status, sync_status, vk_post_id FROM listings WHERE id = $1',
        [firstListingId]
      );
      assert.equal(row.rows[0].status, 'hidden');
      assert.equal(row.rows[0].sync_status, 'hidden');
      assert.equal(row.rows[0].vk_post_id, null);
      assert.ok(vk.deleted.length >= 1);
    });

    await t.test('deleting a hidden listing removes the record immediately', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/listings/${firstListingId}`,
        headers: launch(42),
      });
      assert.equal(response.statusCode, 204);
      const row = await pool.query('SELECT 1 FROM listings WHERE id = $1', [firstListingId]);
      assert.equal(row.rows.length, 0);
    });

    await t.test('full delete removes the record only after the VK delete task completes', async () => {
      const created = await app.inject({
        method: 'POST',
        url: '/api/listings',
        headers: launch(42),
        payload: createPayload(),
      });
      assert.equal(created.statusCode, 202);
      const listingId = created.json().id;
      await processPublishQueue({ pool, config, vk, storage, max: null });

      const deletion = await app.inject({
        method: 'DELETE',
        url: `/api/listings/${listingId}`,
        headers: launch(42),
      });
      assert.equal(deletion.statusCode, 202);
      const pending = await pool.query('SELECT status FROM listings WHERE id = $1', [listingId]);
      assert.equal(pending.rows[0].status, 'deleting');
      assert.equal(pending.rows.length, 1);

      await processPublishQueue({ pool, config, vk, storage, max: null });
      const row = await pool.query('SELECT 1 FROM listings WHERE id = $1', [listingId]);
      assert.equal(row.rows.length, 0);
    });

    await t.test('another user cannot hide or delete a listing', async () => {
      const created = await app.inject({
        method: 'POST',
        url: '/api/listings',
        headers: launch(42),
        payload: createPayload(),
      });
      const listingId = created.json().id;
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/listings/${listingId}`,
        headers: launch(77),
      });
      assert.equal(response.statusCode, 403);
      assert.equal(response.json().code, 'listing.forbidden');
    });
  }
);
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { cleanupPublishQueue, processPublishQueue } from '../src/publish-queue.js';
import { signLaunchParams, testConfig, TEST_ADMIN_TOKEN } from './helpers.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

function launch(userId) {
  return { 'x-vk-launch-params': signLaunchParams({ userId, ts: Math.floor(Date.now() / 1000) }) };
}

function createControllableVk() {
  const deleted = [];
  const state = { failDelete: false, failCode: 10, wallPostCalls: 0 };
  let nextPost = 500;
  return {
    deleted,
    state,
    async usersGet() {
      return [];
    },
    async groupsIsMember() {
      return true;
    },
    async uploadWallPhoto() {
      return `photo-777_${nextPost}`;
    },
    async wallPost() {
      state.wallPostCalls += 1;
      nextPost += 1;
      return { postId: String(nextPost) };
    },
    async wallDelete({ postId }) {
      if (state.failDelete) {
        const error = new Error(`VK wall.delete error ${state.failCode}: test failure`);
        error.vkCode = state.failCode;
        throw error;
      }
      deleted.push(String(postId));
      return true;
    },
  };
}

test(
  'integration: queue lifecycle failures, retries and reconciliation',
  { skip, timeout: 60_000 },
  async (t) => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-vk-lifecycle-'));
    const config = testConfig({
      DATABASE_URL: databaseUrl,
      MEDIA_DIRECTORY: mediaDirectory,
      DELETE_MAX_ATTEMPTS: '1',
      LISTINGS_PER_MINUTE: '100',
    });
    const vk = createControllableVk();
    const storage = {
      mediaDirectory,
      async ensureDirectories() {
        await fs.mkdir(mediaDirectory, { recursive: true });
      },
    };
    const ctx = { pool, config, vk, storage, max: null };
    const app = await buildApp({ config, pool, vk, max: null, storage, logger: false });

    t.after(async () => {
      await app.close();
      await pool.end();
      await fs.rm(mediaDirectory, { recursive: true, force: true });
    });

    await pool.query(`TRUNCATE listings, complaints, publish_queue, media_assets, listing_media,
      usage_daily, sync_logs, admin_actions, admin_users, processed_webhook_events, users,
      app_settings RESTART IDENTITY CASCADE`);

    let phoneCounter = 0;
    const createPayload = () => {
      phoneCounter += 1;
      return {
        title: `Телефон ${phoneCounter}`,
        description: 'Отличное состояние',
        price: 1000,
        categoryCode: 'electronics',
        subcategoryCode: 'electronics_phones',
        phone: `+7 900 000-00-${String(phoneCounter).padStart(2, '0')}`,
        phoneConsent: true,
        privacyVersion: '2026-12-01',
        clientRequestId: crypto.randomUUID(),
        imageAssetIds: [],
      };
    };

    async function createAndPublish() {
      const created = await app.inject({
        method: 'POST',
        url: '/api/listings',
        headers: launch(42),
        payload: createPayload(),
      });
      assert.equal(created.statusCode, 202);
      const id = created.json().id;
      await processPublishQueue(ctx);
      const row = await pool.query('SELECT status, vk_post_id FROM listings WHERE id = $1', [id]);
      assert.equal(row.rows[0].status, 'published');
      assert.ok(row.rows[0].vk_post_id);
      return { id, postId: row.rows[0].vk_post_id };
    }

    await t.test('rejected hide failure keeps sync_status hidden and cron retries it', async () => {
      const { id, postId } = await createAndPublish();

      const reject = await app.inject({
        method: 'POST',
        url: `/api/moderation/${id}/reject`,
        headers: { authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
        payload: { reason: 'manual_reject' },
      });
      assert.equal(reject.statusCode, 202);
      const rejected = await pool.query('SELECT status, sync_status FROM listings WHERE id = $1', [id]);
      assert.deepEqual(rejected.rows[0], { status: 'blocked', sync_status: 'hidden' });

      vk.state.failDelete = true;
      await processPublishQueue(ctx);
      const afterFail = await pool.query(
        'SELECT status, sync_status, vk_post_id FROM listings WHERE id = $1',
        [id]
      );
      assert.equal(afterFail.rows[0].status, 'blocked');
      assert.equal(afterFail.rows[0].sync_status, 'hidden');
      assert.equal(afterFail.rows[0].vk_post_id, postId);
      const failedJob = await pool.query(
        "SELECT status, attempts FROM publish_queue WHERE listing_id = $1 AND action = 'hide'",
        [id]
      );
      assert.equal(failedJob.rows[0].status, 'failed');
      assert.equal(failedJob.rows[0].attempts, 1);

      await cleanupPublishQueue(ctx);
      const stillFailed = await pool.query(
        "SELECT status FROM publish_queue WHERE listing_id = $1 AND action = 'hide'",
        [id]
      );
      assert.equal(stillFailed.rows[0].status, 'failed');

      await pool.query(
        "UPDATE publish_queue SET updated_at = NOW() - INTERVAL '2 hours' WHERE listing_id = $1 AND action = 'hide'",
        [id]
      );
      const cleanup = await cleanupPublishQueue(ctx);
      assert.ok(cleanup.retried >= 1);
      const retried = await pool.query(
        "SELECT status, attempts FROM publish_queue WHERE listing_id = $1 AND action = 'hide'",
        [id]
      );
      assert.deepEqual(retried.rows[0], { status: 'pending', attempts: 0 });

      vk.state.failDelete = false;
      await processPublishQueue(ctx);
      const afterRetry = await pool.query(
        'SELECT status, sync_status, vk_post_id FROM listings WHERE id = $1',
        [id]
      );
      assert.equal(afterRetry.rows[0].status, 'blocked');
      assert.equal(afterRetry.rows[0].sync_status, 'hidden');
      assert.equal(afterRetry.rows[0].vk_post_id, null);
      assert.ok(vk.deleted.includes(postId));
    });

    await t.test('delete failure keeps the record in deleting until a retry succeeds', async () => {
      const { id, postId } = await createAndPublish();
      vk.state.failDelete = true;

      const deletion = await app.inject({
        method: 'DELETE',
        url: `/api/listings/${id}`,
        headers: launch(42),
      });
      assert.equal(deletion.statusCode, 202);
      await processPublishQueue(ctx);

      const failed = await pool.query(
        'SELECT status, sync_status, vk_post_id FROM listings WHERE id = $1',
        [id]
      );
      assert.equal(failed.rows[0].status, 'deleting');
      assert.equal(failed.rows[0].sync_status, 'deleting');
      assert.equal(failed.rows[0].vk_post_id, postId);

      const cleanupNoop = await cleanupPublishQueue(ctx);
      assert.equal(cleanupNoop.recovered, 0);
      const stillThere = await pool.query('SELECT 1 FROM listings WHERE id = $1', [id]);
      assert.equal(stillThere.rows.length, 1);

      await pool.query(
        "UPDATE publish_queue SET updated_at = NOW() - INTERVAL '2 hours' WHERE listing_id = $1 AND action = 'delete'",
        [id]
      );
      await cleanupPublishQueue(ctx);

      vk.state.failDelete = false;
      await processPublishQueue(ctx);
      const gone = await pool.query('SELECT 1 FROM listings WHERE id = $1', [id]);
      assert.equal(gone.rows.length, 0);
      assert.ok(vk.deleted.includes(postId));
    });

    await t.test('permanent hide failures are not retried by cron and are audited', async () => {
      const { id, postId } = await createAndPublish();
      const reject = await app.inject({
        method: 'POST',
        url: `/api/moderation/${id}/reject`,
        headers: { authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
        payload: { reason: 'manual_reject' },
      });
      assert.equal(reject.statusCode, 202);

      vk.state.failDelete = true;
      vk.state.failCode = 15;
      await processPublishQueue(ctx);
      const failed = await pool.query(
        "SELECT status, last_error FROM publish_queue WHERE listing_id = $1 AND action = 'hide'",
        [id]
      );
      assert.equal(failed.rows[0].status, 'failed');
      assert.match(failed.rows[0].last_error, /^permanent:/);
      const listing = await pool.query('SELECT status, sync_status, vk_post_id FROM listings WHERE id = $1', [
        id,
      ]);
      assert.equal(listing.rows[0].status, 'blocked');
      assert.equal(listing.rows[0].sync_status, 'hidden');
      assert.equal(listing.rows[0].vk_post_id, postId);

      const audit = await pool.query(
        "SELECT action, entity_id FROM admin_actions WHERE action = 'queue.permanent_failure' AND entity_id = $1",
        [String(id)]
      );
      assert.ok(audit.rows.length >= 1);

      await pool.query(
        "UPDATE publish_queue SET updated_at = NOW() - INTERVAL '2 hours' WHERE listing_id = $1 AND action = 'hide'",
        [id]
      );
      const cleanup = await cleanupPublishQueue(ctx);
      assert.equal(cleanup.retried, 0);
      const stillFailed = await pool.query(
        "SELECT status, last_error FROM publish_queue WHERE listing_id = $1 AND action = 'hide'",
        [id]
      );
      assert.equal(stillFailed.rows[0].status, 'failed');
      assert.equal(stillFailed.rows[0].last_error.startsWith('permanent:'), true);

      vk.state.failDelete = false;
      vk.state.failCode = 10;
    });

    await t.test('publish tasks older than the VK guid window fail permanently', async () => {
      const created = await app.inject({
        method: 'POST',
        url: '/api/listings',
        headers: launch(42),
        payload: createPayload(),
      });
      assert.equal(created.statusCode, 202);
      const id = created.json().id;
      await pool.query(
        "UPDATE publish_queue SET created_at = NOW() - INTERVAL '2 hours' WHERE listing_id = $1 AND action = 'publish'",
        [id]
      );
      const beforeCalls = vk.state.wallPostCalls;
      await processPublishQueue(ctx);
      assert.equal(vk.state.wallPostCalls, beforeCalls);
      const listing = await pool.query('SELECT status, publish_error, vk_post_id FROM listings WHERE id = $1', [
        id,
      ]);
      assert.equal(listing.rows[0].status, 'failed');
      assert.match(listing.rows[0].publish_error, /guid window/i);
      assert.equal(listing.rows[0].vk_post_id, null);
      const task = await pool.query(
        "SELECT status, last_error FROM publish_queue WHERE listing_id = $1 AND action = 'publish'",
        [id]
      );
      assert.equal(task.rows[0].status, 'failed');
      assert.match(task.rows[0].last_error, /^permanent:/);
    });

    await t.test('automatic moderation and admin settings toggle', async () => {
      const auth = { authorization: `Bearer ${TEST_ADMIN_TOKEN}` };
      const initial = await app.inject({ method: 'GET', url: '/api/admin/settings', headers: auth });
      assert.equal(initial.statusCode, 200);
      assert.equal(initial.json().autoModeration.enabled, true);
      assert.equal(initial.json().maxCrosspost.configured, false);
      assert.equal(initial.json().maxCrosspost.enabled, false);

      const enableMax = await app.inject({
        method: 'PATCH',
        url: '/api/admin/settings',
        headers: auth,
        payload: { maxCrosspostEnabled: true },
      });
      assert.equal(enableMax.statusCode, 400);
      assert.equal(enableMax.json().code, 'validation.max_crosspost');

      const invalidChat = await app.inject({
        method: 'PATCH',
        url: '/api/admin/settings',
        headers: auth,
        payload: { maxPublishChatId: 'not-a-number' },
      });
      assert.equal(invalidChat.statusCode, 400);
      assert.equal(invalidChat.json().code, 'validation.max_chat');

      const saveMax = await app.inject({
        method: 'PATCH',
        url: '/api/admin/settings',
        headers: auth,
        payload: {
          maxBotToken: 'test-max-bot-token-123',
          maxPublishChatId: '-1001234567890',
        },
      });
      assert.equal(saveMax.statusCode, 200);
      assert.equal(saveMax.json().maxCrosspost.configured, true);
      assert.equal(saveMax.json().maxCrosspost.enabled, true);
      assert.equal(saveMax.json().maxCrosspost.tokenConfigured, true);
      assert.equal(saveMax.json().maxCrosspost.chatId, '-1001234567890');
      assert.equal('maxBotToken' in saveMax.json().maxCrosspost, false);
      const storedToken = await pool.query(
        "SELECT value FROM app_settings WHERE key = 'max_bot_token'"
      );
      assert.ok(storedToken.rows.length);
      assert.equal(storedToken.rows[0].value.includes('test-max-bot-token-123'), false);
      const audit = await pool.query(
        "SELECT payload FROM admin_actions WHERE action = 'settings.updated' ORDER BY id DESC LIMIT 1"
      );
      assert.equal(JSON.stringify(audit.rows[0].payload).includes('test-max-bot-token-123'), false);

      const disableMax = await app.inject({
        method: 'PATCH',
        url: '/api/admin/settings',
        headers: auth,
        payload: { maxCrosspostEnabled: false },
      });
      assert.equal(disableMax.statusCode, 200);
      assert.equal(disableMax.json().maxCrosspost.enabled, false);
      const enableMaxAgain = await app.inject({
        method: 'PATCH',
        url: '/api/admin/settings',
        headers: auth,
        payload: { maxCrosspostEnabled: true },
      });
      assert.equal(enableMaxAgain.statusCode, 200);
      assert.equal(enableMaxAgain.json().maxCrosspost.enabled, true);

      const disableAuto = await app.inject({
        method: 'PATCH',
        url: '/api/admin/settings',
        headers: auth,
        payload: { autoModerationEnabled: false },
      });
      assert.equal(disableAuto.statusCode, 200);
      assert.equal(disableAuto.json().autoModeration.enabled, false);

      const manual = await app.inject({
        method: 'POST',
        url: '/api/listings',
        headers: launch(42),
        payload: {
          ...createPayload(),
          description: 'Ссылка на сайт: https://example.com/item',
        },
      });
      assert.equal(manual.statusCode, 202);
      assert.equal(manual.json().moderation_status, 'pending');
      const manualRow = await pool.query(
        'SELECT moderation_status FROM listings WHERE id = $1',
        [manual.json().id]
      );
      assert.equal(manualRow.rows[0].moderation_status, 'pending');

      const enableAuto = await app.inject({
        method: 'PATCH',
        url: '/api/admin/settings',
        headers: auth,
        payload: { autoModerationEnabled: true },
      });
      assert.equal(enableAuto.statusCode, 200);
      assert.equal(enableAuto.json().autoModeration.enabled, true);

      const automatic = await app.inject({
        method: 'POST',
        url: '/api/listings',
        headers: launch(42),
        payload: {
          ...createPayload(),
          description: 'Ссылка на сайт: https://example.com/item',
        },
      });
      assert.equal(automatic.statusCode, 202);
      assert.equal(automatic.json().moderation_status, 'approved');
      const queued = await pool.query(
        "SELECT status FROM publish_queue WHERE listing_id = $1 AND action = 'publish'",
        [automatic.json().id]
      );
      assert.equal(queued.rows[0]?.status, 'pending');
      await processPublishQueue(ctx);
      const published = await pool.query('SELECT status FROM listings WHERE id = $1', [
        automatic.json().id,
      ]);
      assert.equal(published.rows[0].status, 'published');
      await pool.query('DELETE FROM app_settings');
    });

    await t.test('reconciliation creates missing publish, hide and delete tasks', async () => {
      const pending = await pool.query(
        `INSERT INTO listings
           (user_id, title, description, category_code, phone, status, moderation_status, created_at, platform)
         VALUES ('42', 'Recon pending', 'Desc', 'electronics', '+79000000011', 'pending', 'approved',
                 NOW() - INTERVAL '5 minutes', 'vk')
         RETURNING id`
      );
      const hidden = await pool.query(
        `INSERT INTO listings
           (user_id, title, description, category_code, phone, status, moderation_status, vk_post_id, platform)
         VALUES ('42', 'Recon hidden', 'Desc', 'electronics', '+79000000012', 'hidden', 'hidden', '9001', 'vk')
         RETURNING id`
      );
      const deleting = await pool.query(
        `INSERT INTO listings
           (user_id, title, description, category_code, phone, status, sync_status, moderation_status, vk_post_id, platform)
         VALUES ('42', 'Recon deleting', 'Desc', 'electronics', '+79000000013', 'deleting', 'deleting',
                 'approved', '9002', 'vk')
         RETURNING id`
      );
      const emptyDeleting = await pool.query(
        `INSERT INTO listings
           (user_id, title, description, category_code, phone, status, sync_status, moderation_status, platform)
         VALUES ('42', 'Recon empty deleting', 'Desc', 'electronics', '+79000000014', 'deleting', 'deleting',
                 'approved', 'vk')
         RETURNING id`
      );

      const cleanup = await cleanupPublishQueue(ctx);
      assert.ok(cleanup.reconciled >= 3);
      assert.ok(cleanup.recovered >= 1);

      const publishTask = await pool.query(
        "SELECT status FROM publish_queue WHERE listing_id = $1 AND action = 'publish'",
        [pending.rows[0].id]
      );
      assert.equal(publishTask.rows[0]?.status, 'pending');

      const hideTask = await pool.query(
        "SELECT platform, on_complete, status FROM publish_queue WHERE listing_id = $1 AND action = 'hide'",
        [hidden.rows[0].id]
      );
      assert.deepEqual(hideTask.rows[0], {
        platform: 'vk',
        on_complete: 'preserve',
        status: 'pending',
      });

      const deleteTask = await pool.query(
        "SELECT platform, on_complete, status FROM publish_queue WHERE listing_id = $1 AND action = 'delete'",
        [deleting.rows[0].id]
      );
      assert.deepEqual(deleteTask.rows[0], {
        platform: 'vk',
        on_complete: 'remove',
        status: 'pending',
      });
      const deletingStillThere = await pool.query('SELECT 1 FROM listings WHERE id = $1', [
        deleting.rows[0].id,
      ]);
      assert.equal(deletingStillThere.rows.length, 1);

      const emptyGone = await pool.query('SELECT 1 FROM listings WHERE id = $1', [
        emptyDeleting.rows[0].id,
      ]);
      assert.equal(emptyGone.rows.length, 0);
    });
  }
);

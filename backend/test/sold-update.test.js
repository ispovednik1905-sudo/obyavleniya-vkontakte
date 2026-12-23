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

test('sold mark: updates MAX post and can be reverted; delete removes MAX post and listing', { skip, timeout: 60_000 }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-vk-sold-'));
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    MEDIA_DIRECTORY: mediaDirectory,
    MAX_BOT_TOKEN: 'max-token',
    MAX_PUBLISH_CHAT_ID: '-100123',
    VK_WALL_PUBLISH_ENABLED: 'false',
    LISTINGS_PER_MINUTE: '100',
  });
  const vk = {
    async usersGet() {
      return [];
    },
    async groupsIsMember() {
      return true;
    },
  };
  const edits = [];
  const deleted = [];
  const max = {
    async publish() {
      return { mid: 'mid.test-sold' };
    },
    async edit(payload) {
      edits.push(payload);
      return { success: true };
    },
    async upload() {
      return 'image-token';
    },
    async delete(messageId) {
      deleted.push(messageId);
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

  const truncate = () =>
    pool.query(`TRUNCATE conversations, chat_messages, conversation_listings, listings,
      media_assets, listing_media, publish_queue, usage_daily, sync_logs, admin_actions
      RESTART IDENTITY CASCADE`);

  t.after(async () => {
    await truncate().catch(() => {});
    await app.close();
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true });
  });

  const schema = await pool.query('SELECT version FROM schema_migrations LIMIT 1').catch(() => null);
  assert.ok(schema, 'run migrations before sold tests');
  await truncate();
  for (const userId of [42]) {
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: launch(userId) });
    assert.equal(me.statusCode, 200);
  }

  const created = await app.inject({
    method: 'POST',
    url: '/api/listings',
    headers: launch(42),
    payload: {
      title: 'Продано тест',
      description: 'Описание объявления',
      price: 2500,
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
  await processPublishQueue({ pool, config, vk, max, storage });
  const published = await pool.query(
    'SELECT status, max_message_id, vk_post_id FROM listings WHERE id = $1',
    [listingId]
  );
  assert.equal(published.rows[0].status, 'published');
  assert.equal(published.rows[0].max_message_id, 'mid.test-sold');
  assert.equal(published.rows[0].vk_post_id, null);

  const sold = await app.inject({
    method: 'PATCH',
    url: `/api/listings/${listingId}/sold`,
    headers: launch(42),
    payload: { isSold: true },
  });
  assert.equal(sold.statusCode, 202);
  assert.equal(sold.json().listing.is_sold, true);
  await processPublishQueue({ pool, config, vk, max, storage });
  assert.equal(edits.length, 1);
  assert.equal(edits[0].messageId, 'mid.test-sold');
  assert.match(edits[0].text, /^<b>ПРОДАНО<\/b>/);
  assert.match(edits[0].text, /Продано тест/);
  assert.match(edits[0].text, /2\s?500/);
  assert.equal(edits[0].text.includes('Описание объявления'), false);
  assert.equal(edits[0].text.includes('+7 900'), false);
  assert.deepEqual(edits[0].attachments, []);

  const restored = await app.inject({
    method: 'PATCH',
    url: `/api/listings/${listingId}/sold`,
    headers: launch(42),
    payload: { isSold: false },
  });
  assert.equal(restored.statusCode, 202);
  assert.equal(restored.json().listing.is_sold, false);
  await processPublishQueue({ pool, config, vk, max, storage });
  assert.equal(edits.length, 2);
  assert.equal(edits[1].text.includes('ПРОДАНО'), false);
  assert.match(edits[1].text, /Описание объявления/);
  assert.ok(edits[1].attachments.some((item) => item.type === 'inline_keyboard'));

  const removed = await app.inject({
    method: 'DELETE',
    url: `/api/listings/${listingId}`,
    headers: launch(42),
  });
  assert.equal(removed.statusCode, 202);
  await processPublishQueue({ pool, config, vk, max, storage });
  assert.ok(deleted.includes('mid.test-sold'));
  const row = await pool.query('SELECT 1 FROM listings WHERE id = $1', [listingId]);
  assert.equal(row.rows.length, 0);
});

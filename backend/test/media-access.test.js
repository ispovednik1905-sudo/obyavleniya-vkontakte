import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { signMediaQuery } from '../src/media-url.js';
import { signLaunchParams, testConfig, TEST_ADMIN_TOKEN } from './helpers.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

test('integration: signed media URLs for owner and moderation', { skip, timeout: 30_000 }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-vk-media-'));
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    MEDIA_DIRECTORY: mediaDirectory,
  });
  const storage = {
    mediaDirectory,
    async ensureDirectories() {
      await fs.mkdir(mediaDirectory, { recursive: true });
    },
  };
  const vk = { usersGet: async () => [], groupsIsMember: async () => true };
  const app = await buildApp({ config, pool, vk, max: null, storage, logger: false });

  t.after(async () => {
    await app.close();
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true });
  });

  await pool.query(`TRUNCATE listings, complaints, publish_queue, media_assets, listing_media,
    usage_daily, sync_logs, admin_actions, admin_users, processed_webhook_events, users
    RESTART IDENTITY CASCADE`);
  await pool.query("INSERT INTO users (user_id, username, first_name) VALUES ('42', 'seller', 'Ivan')");

  await fs.mkdir(mediaDirectory, { recursive: true });
  const publicAssetId = crypto.randomUUID();
  const pendingAssetId = crypto.randomUUID();
  const publicFile = path.join(mediaDirectory, `${publicAssetId}.jpg`);
  const pendingFile = path.join(mediaDirectory, `${pendingAssetId}.jpg`);
  await fs.writeFile(publicFile, 'public-image');
  await fs.writeFile(pendingFile, 'pending-image');

  for (const [id, filePath, name] of [
    [publicAssetId, publicFile, 'public.jpg'],
    [pendingAssetId, pendingFile, 'pending.jpg'],
  ]) {
    await pool.query(
      `INSERT INTO media_assets (id, user_id, file_path, mime_type, original_name)
       VALUES ($1, '42', $2, 'image/jpeg', $3)`,
      [id, filePath, name]
    );
  }

  const publicListing = await pool.query(
    `INSERT INTO listings
       (user_id, title, description, category_code, phone, status, moderation_status, vk_post_id, platform)
     VALUES ('42', 'Public', 'Desc', 'electronics', '+79000000021', 'published', 'approved', '100', 'vk')
     RETURNING id`
  );
  const pendingListing = await pool.query(
    `INSERT INTO listings
       (user_id, title, description, category_code, phone, status, moderation_status, platform)
     VALUES ('42', 'Pending', 'Desc', 'electronics', '+79000000022', 'published', 'pending', 'vk')
     RETURNING id`
  );
  await pool.query(
    'INSERT INTO listing_media (listing_id, asset_id, position) VALUES ($1, $2, 0)',
    [publicListing.rows[0].id, publicAssetId]
  );
  await pool.query(
    'INSERT INTO listing_media (listing_id, asset_id, position) VALUES ($1, $2, 0)',
    [pendingListing.rows[0].id, pendingAssetId]
  );

  await t.test('public approved media is available without a signature', async () => {
    const response = await app.inject({ method: 'GET', url: `/api/media/${publicAssetId}` });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body, 'public-image');
    assert.match(String(response.headers['cache-control']), /public/);
  });

  await t.test('non-public media requires a valid unexpired signature', async () => {
    const unsigned = await app.inject({ method: 'GET', url: `/api/media/${pendingAssetId}` });
    assert.equal(unsigned.statusCode, 404);
    assert.equal(unsigned.json().code, 'media.not_found');

    const validQuery = signMediaQuery(pendingAssetId, config);
    const signed = await app.inject({
      method: 'GET',
      url: `/api/media/${pendingAssetId}?${validQuery}`,
    });
    assert.equal(signed.statusCode, 200);
    assert.equal(signed.body, 'pending-image');
    assert.match(String(signed.headers['cache-control']), /no-store/);

    const params = new URLSearchParams(validQuery);
    const expiredQuery = signMediaQuery(
      pendingAssetId,
      config,
      Math.floor(Date.now() / 1000) - config.mediaUrlTtlSeconds - 10
    );
    const expired = await app.inject({
      method: 'GET',
      url: `/api/media/${pendingAssetId}?${expiredQuery}`,
    });
    assert.equal(expired.statusCode, 404);
    assert.equal(expired.json().code, 'media.not_found');

    const forged = await app.inject({
      method: 'GET',
      url: `/api/media/${pendingAssetId}?exp=${params.get('exp')}&sig=${params.get('sig')}x`,
    });
    assert.equal(forged.statusCode, 404);
    assert.equal(forged.json().code, 'media.not_found');
  });

  await t.test('owner detail and moderation queue return signed image URLs', async () => {
    const ownerDetail = await app.inject({
      method: 'GET',
      url: `/api/listings/${pendingListing.rows[0].id}`,
      headers: {
        'x-vk-launch-params': signLaunchParams({
          userId: 42,
          ts: Math.floor(Date.now() / 1000),
        }),
      },
    });
    assert.equal(ownerDetail.statusCode, 200);
    assert.match(ownerDetail.json().images[0].url, /\?exp=\d+&sig=/);

    const strangerDetail = await app.inject({
      method: 'GET',
      url: `/api/listings/${pendingListing.rows[0].id}`,
    });
    assert.equal(strangerDetail.statusCode, 404);

    const publicDetail = await app.inject({
      method: 'GET',
      url: `/api/listings/${publicListing.rows[0].id}`,
    });
    assert.equal(publicDetail.statusCode, 200);
    assert.equal(publicDetail.json().images[0].url, `/api/media/${publicAssetId}`);

    const queue = await app.inject({
      method: 'GET',
      url: '/api/moderation/queue',
      headers: { authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
    });
    assert.equal(queue.statusCode, 200);
    const queued = queue
      .json()
      .listings.find((item) => String(item.id) === String(pendingListing.rows[0].id));
    assert.ok(queued);
    assert.match(queued.images[0].url, /\?exp=\d+&sig=/);

    const list = await app.inject({ method: 'GET', url: '/api/listings' });
    assert.equal(list.json().listings.length, 1);
    assert.equal(list.json().listings[0].title, 'Public');
  });
});

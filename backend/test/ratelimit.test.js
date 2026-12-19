import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { signLaunchParams, testConfig } from './helpers.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

function launch(userId) {
  return { 'x-vk-launch-params': signLaunchParams({ userId, ts: Math.floor(Date.now() / 1000) }) };
}

test('integration: rate limit is keyed by platform:userId', { skip, timeout: 30_000 }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-vk-ratelimit-'));
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    MEDIA_DIRECTORY: mediaDirectory,
    LISTINGS_PER_MINUTE: '1',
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

  const payload = () => ({
    title: 'Телефон',
    description: 'Описание',
    price: 1000,
    categoryCode: 'electronics',
    subcategoryCode: 'electronics_phones',
    phone: '+7 900 000-00-50',
    phoneConsent: true,
    privacyVersion: '2026-12-01',
    clientRequestId: crypto.randomUUID(),
    imageAssetIds: [],
  });

  const first = await app.inject({
    method: 'POST',
    url: '/api/listings',
    headers: launch(42),
    payload: payload(),
  });
  assert.equal(first.statusCode, 202);

  const limited = await app.inject({
    method: 'POST',
    url: '/api/listings',
    headers: launch(42),
    payload: payload(),
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().code, 'quota.exceeded');

  const otherUser = await app.inject({
    method: 'POST',
    url: '/api/listings',
    headers: launch(43),
    payload: payload(),
  });
  assert.equal(otherUser.statusCode, 202);
});

import test from 'node:test';
import assert from 'node:assert/strict';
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

test('integration: VK profile is cached in PostgreSQL and users.get is not repeated', { skip, timeout: 30_000 }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-vk-profile-'));
  const config = testConfig({ DATABASE_URL: databaseUrl, MEDIA_DIRECTORY: mediaDirectory });
  const storage = {
    mediaDirectory,
    async ensureDirectories() {
      await fs.mkdir(mediaDirectory, { recursive: true });
    },
  };
  let usersGetCalls = 0;
  const vk = {
    async usersGet() {
      usersGetCalls += 1;
      return [
        {
          id: 42,
          first_name: 'Иван',
          last_name: 'Петров',
          screen_name: 'ivan',
          photo_200: 'https://sun9-1.userapi.com/photo.jpg',
        },
      ];
    },
    async groupsIsMember() {
      return true;
    },
  };
  const app = await buildApp({ config, pool, vk, max: null, storage, logger: false });

  t.after(async () => {
    await app.close();
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true });
  });

  await pool.query(`TRUNCATE listings, complaints, publish_queue, media_assets, listing_media,
    usage_daily, sync_logs, admin_actions, admin_users, processed_webhook_events, users
    RESTART IDENTITY CASCADE`);

  const first = await app.inject({ method: 'GET', url: '/api/me', headers: launch(42) });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().user.username, 'ivan');
  assert.equal(first.json().user.first_name, 'Иван');
  assert.equal(usersGetCalls, 1);

  const second = await app.inject({ method: 'GET', url: '/api/me', headers: launch(42) });
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().user.username, 'ivan');
  assert.equal(second.json().user.photo_url, 'https://sun9-1.userapi.com/photo.jpg');
  assert.equal(usersGetCalls, 1);
});

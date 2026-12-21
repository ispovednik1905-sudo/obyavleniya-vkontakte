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

test('membership: app access requires subscription to the VK community', { skip, timeout: 60_000 }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-vk-membership-'));
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    MEDIA_DIRECTORY: mediaDirectory,
    VK_GROUP_ID: '240920529',
    VK_REQUIRE_GROUP_MEMBERSHIP: 'true',
  });
  let isMember = false;
  let memberCalls = 0;
  const vk = {
    async usersGet() {
      return [];
    },
    async groupsIsMember() {
      memberCalls += 1;
      return isMember;
    },
  };
  const storage = {
    mediaDirectory,
    async ensureDirectories() {
      await fs.mkdir(mediaDirectory, { recursive: true });
    },
  };
  const app = await buildApp({ config, pool, vk, max: null, storage, logger: false });

  t.after(async () => {
    await pool
      .query('TRUNCATE listings, media_assets, listing_media, publish_queue, usage_daily RESTART IDENTITY CASCADE')
      .catch(() => {});
    await app.close();
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true });
  });

  const schema = await pool.query('SELECT version FROM schema_migrations LIMIT 1').catch(() => null);
  assert.ok(schema, 'run migrations before membership tests');
  await pool.query('TRUNCATE listings, media_assets, listing_media, publish_queue, usage_daily RESTART IDENTITY CASCADE');

  const payload = {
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
  };

  await t.test('me returns membership status and caches the VK check', async () => {
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: launch(42) });
    assert.equal(me.statusCode, 200);
    const body = me.json();
    assert.equal(body.membership.required, true);
    assert.equal(body.membership.isMember, false);
    assert.equal(body.membership.groupId, 240920529);
    assert.equal(body.membership.groupName, 'bazar_krasnoyarsk');
    assert.equal(body.membership.groupUrl, 'https://vk.com/club240920529');
    assert.equal(memberCalls, 1);

    const again = await app.inject({ method: 'GET', url: '/api/me', headers: launch(42) });
    assert.equal(again.json().membership.isMember, false);
    assert.equal(memberCalls, 1);
  });

  await t.test('unsubscribed user cannot create listings, upload or complain', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/listings',
      headers: launch(42),
      payload,
    });
    assert.equal(create.statusCode, 403);
    assert.equal(create.json().code, 'auth.group_membership');

    const complaint = await app.inject({
      method: 'POST',
      url: '/api/complaints',
      headers: launch(42),
      payload: { listingId: 1, reason: 'spam' },
    });
    assert.equal(complaint.statusCode, 403);
    assert.equal(complaint.json().code, 'auth.group_membership');

    const upload = await app.inject({
      method: 'POST',
      url: '/api/upload',
      headers: launch(42),
    });
    assert.equal(upload.statusCode, 403);
    assert.equal(upload.json().code, 'auth.group_membership');
  });

  await t.test('forced membership check unlocks the app after subscribing', async () => {
    isMember = true;
    const check = await app.inject({
      method: 'POST',
      url: '/api/me/membership',
      headers: launch(42),
    });
    assert.equal(check.statusCode, 200);
    assert.equal(check.json().isMember, true);
    assert.equal(memberCalls, 2);

    const create = await app.inject({
      method: 'POST',
      url: '/api/listings',
      headers: launch(42),
      payload: { ...payload, clientRequestId: crypto.randomUUID() },
    });
    assert.equal(create.statusCode, 202);
  });

  await t.test('public config exposes membership gate settings', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/public-config' });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.equal(body.requireGroupMembership, true);
    assert.equal(body.vkGroupId, 240920529);
    assert.equal(body.vkGroupName, 'bazar_krasnoyarsk');
    assert.equal(body.vkGroupUrl, 'https://vk.com/club240920529');
  });
});

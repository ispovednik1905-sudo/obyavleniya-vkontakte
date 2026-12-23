import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { signLaunchParams, testConfig, TEST_ADMIN_TOKEN } from './helpers.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

function launch(userId) {
  return { 'x-vk-launch-params': signLaunchParams({ userId, ts: Math.floor(Date.now() / 1000) }) };
}

function listingPayload(overrides = {}) {
  return {
    title: 'Телефон для чата',
    description: 'Отличное состояние',
    price: 1500,
    categoryCode: 'electronics',
    subcategoryCode: 'electronics_phones',
    phone: '+7 900 123-45-67',
    phoneConsent: true,
    privacyVersion: '2026-12-01',
    clientRequestId: crypto.randomUUID(),
    imageAssetIds: [],
    ...overrides,
  };
}

test('chats: buyer-seller conversations, listings, unread and admin visibility', { skip, timeout: 60_000 }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-vk-chats-'));
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    MEDIA_DIRECTORY: mediaDirectory,
    LISTINGS_PER_MINUTE: '100',
  });
  const sentMessages = [];
  const vk = {
    async usersGet() {
      return [];
    },
    async groupsIsMember() {
      return true;
    },
    async messagesSend(payload) {
      sentMessages.push(payload);
      return 1;
    },
  };
  const storage = {
    mediaDirectory,
    async ensureDirectories() {
      await fs.mkdir(mediaDirectory, { recursive: true });
    },
  };
  const app = await buildApp({ config, pool, vk, max: null, storage, logger: false });

  const truncate = () =>
    pool.query(`TRUNCATE conversations, chat_messages, conversation_listings, listings,
      media_assets, listing_media, publish_queue, usage_daily, sync_logs, admin_actions,
      admin_users, users RESTART IDENTITY CASCADE`);

  t.after(async () => {
    await truncate().catch(() => {});
    await app.close();
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true });
  });

  const schema = await pool.query('SELECT version FROM schema_migrations LIMIT 1').catch(() => null);
  assert.ok(schema, 'run migrations before chat tests');
  await truncate();

  for (const userId of [42, 43, 44]) {
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: launch(userId) });
    assert.equal(me.statusCode, 200);
  }
  await pool.query(
    "INSERT INTO admin_users (max_user_id, role, added_by) VALUES ('900', 'admin', 'test')"
  );

  const sellerListing = await app.inject({
    method: 'POST',
    url: '/api/listings',
    headers: launch(42),
    payload: listingPayload(),
  });
  assert.equal(sellerListing.statusCode, 202);
  const listingId = sellerListing.json().id;
  await pool.query(
    "UPDATE listings SET status = 'published', sync_status = 'published', published_at = NOW() WHERE id = $1",
    [listingId]
  );

  let buyerConversationId;
  const adminAuth = { authorization: `Bearer ${TEST_ADMIN_TOKEN}` };

  await t.test('buyer opens chat from listing and listing is attached automatically', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: launch(43),
      payload: { listingId },
    });
    assert.equal(created.statusCode, 200);
    const conversation = created.json().conversation;
    buyerConversationId = conversation.id;
    assert.equal(conversation.peer.id, '42');
    assert.equal(conversation.listings.length, 1);
    assert.equal(conversation.listings[0].id, listingId);
    assert.equal(conversation.listings[0].title, 'Телефон для чата');
    assert.match(conversation.listings[0].category, /Электроника/);
    assert.equal(conversation.listings[0].available, true);
    assert.equal(conversation.listings[0].isSold, false);
    assert.equal(conversation.listings[0].coverUrl, null);

    const list = await app.inject({ method: 'GET', url: '/api/chats', headers: launch(43) });
    assert.equal(list.statusCode, 200);
    assert.equal(list.json().conversations.length, 1);
    assert.equal(list.json().unreadTotal, 0);
  });

  await t.test('seller cannot start a chat with own listing and strangers cannot read a chat', async () => {
    const selfChat = await app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: launch(42),
      payload: { listingId },
    });
    assert.equal(selfChat.statusCode, 400);
    assert.equal(selfChat.json().code, 'chat.self');

    const otherChat = await app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: launch(44),
      payload: { listingId },
    });
    assert.equal(otherChat.statusCode, 200);

    const forbidden = await app.inject({
      method: 'GET',
      url: `/api/chats/${buyerConversationId}/messages`,
      headers: launch(44),
    });
    assert.equal(forbidden.statusCode, 404);
    assert.equal(forbidden.json().code, 'chat.not_found');
  });

  await t.test('messages update unread counts, mark read and notify peer via VK', async () => {
    const sent = await app.inject({
      method: 'POST',
      url: `/api/chats/${buyerConversationId}/messages`,
      headers: launch(43),
      payload: { text: '   Здравствуйте, объявление ещё актуально?  ' },
    });
    assert.equal(sent.statusCode, 201);
    const message = sent.json().message;
    assert.equal(message.body, 'Здравствуйте, объявление ещё актуально?');
    assert.equal(message.senderId, '43');

    const sellerUnread = await app.inject({
      method: 'GET',
      url: '/api/chats/unread-count',
      headers: launch(42),
    });
    assert.equal(sellerUnread.json().unread, 1);

    const sellerMessages = await app.inject({
      method: 'GET',
      url: `/api/chats/${buyerConversationId}/messages`,
      headers: launch(42),
    });
    assert.equal(sellerMessages.statusCode, 200);
    assert.equal(sellerMessages.json().messages.length, 1);
    assert.equal(sellerMessages.json().messages[0].body, message.body);

    const sellerUnreadAfter = await app.inject({
      method: 'GET',
      url: '/api/chats/unread-count',
      headers: launch(42),
    });
    assert.equal(sellerUnreadAfter.json().unread, 0);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(
      sentMessages.some(
        (item) => String(item.userId) === '42' && item.message.includes('Здравствуйте, объявление')
      )
    );

    const reply = await app.inject({
      method: 'POST',
      url: `/api/chats/${buyerConversationId}/messages`,
      headers: launch(42),
      payload: { text: 'Да, актуально' },
    });
    assert.equal(reply.statusCode, 201);

    const buyerPoll = await app.inject({
      method: 'GET',
      url: `/api/chats/${buyerConversationId}/messages?after=${message.id}`,
      headers: launch(43),
    });
    assert.equal(buyerPoll.statusCode, 200);
    assert.equal(buyerPoll.json().messages.length, 1);
    assert.equal(buyerPoll.json().messages[0].body, 'Да, актуально');
    assert.equal(buyerPoll.json().messages[0].senderId, '42');
  });

  await t.test('one chat per pair: another listing is attached to the same conversation', async () => {
    const secondListing = await app.inject({
      method: 'POST',
      url: '/api/listings',
      headers: launch(42),
      payload: listingPayload({ title: 'Второе объявление', clientRequestId: crypto.randomUUID() }),
    });
    assert.equal(secondListing.statusCode, 202);
    const secondId = secondListing.json().id;

    const created = await app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: launch(43),
      payload: { listingId: secondId },
    });
    assert.equal(created.statusCode, 200);
    const conversation = created.json().conversation;
    assert.equal(conversation.id, buyerConversationId);
    assert.equal(conversation.listings.length, 2);
    assert.deepEqual(
      conversation.listings.map((item) => item.id).sort((a, b) => a - b),
      [listingId, secondId].sort((a, b) => a - b)
    );

    const direct = await app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: launch(43),
      payload: { peerId: '42' },
    });
    assert.equal(direct.statusCode, 200);
    assert.equal(direct.json().conversation.id, buyerConversationId);
  });

  await t.test('admin and moderator see all conversations and messages', async () => {
    const chats = await app.inject({
      method: 'GET',
      url: '/api/admin/chats',
      headers: adminAuth,
    });
    assert.equal(chats.statusCode, 200);
    const conversations = chats.json().conversations;
    assert.ok(conversations.length >= 2);
    const target = conversations.find((item) => item.id === buyerConversationId);
    assert.ok(target);
    assert.equal(target.messageCount, 2);
    assert.ok(target.participants.some((item) => item.id === '42'));
    assert.ok(target.participants.some((item) => item.id === '43'));

    const messages = await app.inject({
      method: 'GET',
      url: `/api/admin/chats/${buyerConversationId}/messages`,
      headers: adminAuth,
    });
    assert.equal(messages.statusCode, 200);
    assert.equal(messages.json().messages.length, 2);

    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/chats',
      headers: launch(43),
    });
    assert.equal(forbidden.statusCode, 403);
  });

  await t.test('conversation is visible to seller with unread and peer info', async () => {
    await app.inject({
      method: 'POST',
      url: `/api/chats/${buyerConversationId}/messages`,
      headers: launch(43),
      payload: { text: 'Последнее сообщение' },
    });
    const list = await app.inject({ method: 'GET', url: '/api/chats', headers: launch(42) });
    assert.equal(list.statusCode, 200);
    const conversation = list.json().conversations.find((item) => item.id === buyerConversationId);
    assert.ok(conversation);
    assert.equal(conversation.peer.id, '43');
    assert.equal(conversation.unreadCount, 1);
    assert.equal(conversation.lastMessage.body, 'Последнее сообщение');
  });

  await t.test('hidden and deleted listings stay in chat as unavailable snapshots', async () => {
    await pool.query("UPDATE listings SET status = 'hidden' WHERE id = $1", [listingId]);
    const hidden = await app.inject({
      method: 'GET',
      url: `/api/chats/${buyerConversationId}`,
      headers: launch(43),
    });
    const hiddenListing = hidden
      .json()
      .conversation.listings.find((item) => item.id === listingId);
    assert.equal(hiddenListing.status, 'hidden');
    assert.equal(hiddenListing.available, false);

    await pool.query('DELETE FROM listings WHERE id = $1', [listingId]);
    const deleted = await app.inject({
      method: 'GET',
      url: `/api/chats/${buyerConversationId}`,
      headers: launch(43),
    });
    const deletedListing = deleted
      .json()
      .conversation.listings.find((item) => item.title === 'Телефон для чата');
    assert.ok(deletedListing);
    assert.equal(deletedListing.id, null);
    assert.equal(deletedListing.available, false);
    assert.match(deletedListing.category, /Электроника/);
  });
});

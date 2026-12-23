import test from 'node:test';
import assert from 'node:assert/strict';
import {
  enqueueActionTasks,
  enqueuePublishTasks,
  evaluateCompletion,
  resolveVkPublishToken,
} from '../src/publish-queue.js';
import { buildVkPostText } from '../src/publish.js';

function fakeDb() {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      return { rows: [], rowCount: 0 };
    },
  };
}

test('a listing is removed only after all platform delete tasks are done', () => {
  assert.equal(evaluateCompletion({ done: 0, failed: 1, total: 2 }), 'failed');
  assert.equal(evaluateCompletion({ done: 1, failed: 0, total: 2 }), 'pending');
  assert.equal(evaluateCompletion({ done: 2, failed: 0, total: 2 }), 'complete');
  assert.equal(evaluateCompletion({ done: 1, failed: 0, total: 1 }), 'complete');
});

test('publish tasks include MAX only when cross-posting is enabled', async () => {
  const db = fakeDb();
  await enqueuePublishTasks(db, 7, { maxCrosspostEnabled: true });
  assert.deepEqual(
    db.calls.map((call) => call.params[1]),
    ['vk', 'max']
  );

  const vkOnly = fakeDb();
  await enqueuePublishTasks(vkOnly, 8, { maxCrosspostEnabled: false });
  assert.deepEqual(
    vkOnly.calls.map((call) => call.params[1]),
    ['vk']
  );
});

test('VK wall publish can be disabled, leaving only MAX tasks or publishing in-app', async () => {
  const maxOnly = fakeDb();
  await enqueuePublishTasks(maxOnly, 9, {
    vkWallPublishEnabled: false,
    maxCrosspostEnabled: true,
  });
  assert.deepEqual(
    maxOnly.calls.map((call) => call.params[1]),
    ['max']
  );

  const noPlatforms = fakeDb();
  await enqueuePublishTasks(noPlatforms, 10, {
    vkWallPublishEnabled: false,
    maxCrosspostEnabled: false,
  });
  assert.equal(noPlatforms.calls.length, 1);
  assert.match(noPlatforms.calls[0].sql, /status = 'published'/);
  assert.deepEqual(noPlatforms.calls[0].params, [10]);
});

test('delete tasks are created only for platforms that actually have posts', async () => {
  const db = fakeDb();
  await enqueueActionTasks(
    db,
    { id: 1, vk_post_id: '10', max_message_id: 'mid-1' },
    'delete',
    'remove',
    { maxCrosspostEnabled: true }
  );
  assert.deepEqual(
    db.calls.map((call) => call.params.slice(1, 3)),
    [
      ['vk', 'delete'],
      ['max', 'delete'],
    ]
  );
  assert.equal(db.calls[0].params[3], 'remove');

  const vkOnly = fakeDb();
  await enqueueActionTasks(
    vkOnly,
    { id: 2, vk_post_id: '11', max_message_id: 'mid-2' },
    'hide',
    'preserve',
    { maxCrosspostEnabled: false }
  );
  assert.deepEqual(
    vkOnly.calls.map((call) => call.params.slice(1, 3)),
    [['vk', 'hide']]
  );
  assert.equal(vkOnly.calls[0].params[3], 'preserve');
});

test('VK ID user token takes priority over VK_ACCESS_TOKEN fallback', async () => {
  const withUserToken = await resolveVkPublishToken({
    vkId: { getValidToken: async () => 'vk-id-user-token' },
    config: { vkAccessToken: 'community-token' },
  });
  assert.equal(withUserToken, 'vk-id-user-token');

  const fallback = await resolveVkPublishToken({
    vkId: { getValidToken: async () => null },
    config: { vkAccessToken: 'community-token' },
  });
  assert.equal(fallback, 'community-token');

  const disabledOauth = await resolveVkPublishToken({
    vkId: { configured: false, getValidToken: async () => null },
    config: { vkAccessToken: 'community-token' },
  });
  assert.equal(disabledOauth, 'community-token');

  const noOauth = await resolveVkPublishToken({
    config: { vkAccessToken: 'community-token' },
  });
  assert.equal(noOauth, 'community-token');
});

test('configured VK ID does not silently fall back to community token', async () => {
  await assert.rejects(
    () =>
      resolveVkPublishToken({
        vkId: {
          configured: true,
          getValidToken: async () => null,
          getStatus: async () => ({ configured: true, connected: false, status: 'disconnected' }),
        },
        config: { vkAccessToken: 'community-token' },
      }),
    (error) => error.permanent === true && /not connected/.test(error.message)
  );

  await assert.rejects(
    () =>
      resolveVkPublishToken({
        vkId: {
          configured: true,
          getValidToken: async () => {
            const error = new Error('VK ID connection requires reconnect');
            error.permanent = true;
            error.code = 'vk_id_reconnect_required';
            throw error;
          },
        },
        config: { vkAccessToken: 'community-token' },
      }),
    (error) => error.permanent === true && error.code === 'vk_id_reconnect_required'
  );
});

test('buildVkPostText highlights title and fields with emoji labels', () => {
  const text = buildVkPostText({
    title: 'Чау-чау',
    description: 'Кабель с хорошей родословной',
    price: 1000000,
    category_label: 'Животные',
    subcategory_label: 'Собаки',
    phone: '89999999999',
    seller_username: 'id573238112',
    age_rating: '0+',
  });
  assert.match(text, /^📌 Чау-чау\n\nКабель с хорошей родословной\n\n/);
  assert.match(text, /💰 Цена: 1\s000\s000 ₽/);
  assert.match(text, /📂 Категория: Животные \/ Собаки/);
  assert.match(text, /📞 Телефон: 89999999999/);
  assert.match(text, /👤 Продавец: id573238112/);
  assert.match(text, /🔹 Возрастная маркировка: 0\+/);
});

test('no delete tasks are created for a listing without publications', async () => {
  const db = fakeDb();
  const platforms = await enqueueActionTasks(
    db,
    { id: 3, vk_post_id: null, max_message_id: null },
    'delete',
    'remove',
    { maxCrosspostEnabled: true }
  );
  assert.deepEqual(platforms, []);
  assert.equal(db.calls.length, 0);
});
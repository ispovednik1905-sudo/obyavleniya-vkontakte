import test from 'node:test';
import assert from 'node:assert/strict';
import {
  enqueueActionTasks,
  enqueuePublishTasks,
  evaluateCompletion,
} from '../src/publish-queue.js';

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
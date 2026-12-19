import test from 'node:test';
import assert from 'node:assert/strict';
import { createVkClient } from '../src/vk.js';

const noLimit = async () => {};

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function clientWith(fetchImpl) {
  return createVkClient({
    apiUrl: 'https://vk.example/method',
    fetchImpl,
    waitForRateLimit: noLimit,
  });
}

test('wallPost publishes from the community with attachments and guid', async () => {
  const calls = [];
  const vk = clientWith(async (url, options) => {
    calls.push({ url: String(url), body: options.body });
    return json({ response: { post_id: 99 } });
  });

  const result = await vk.wallPost(
    {
      groupId: 777,
      message: 'Hello',
      attachments: ['photo1_2', 'photo3_4'],
      guid: 'obyavlenie5',
    },
    'token'
  );

  assert.equal(result.postId, '99');
  const params = calls[0].body;
  assert.equal(calls[0].url.endsWith('/wall.post'), true);
  assert.equal(params.get('owner_id'), '-777');
  assert.equal(params.get('from_group'), '1');
  assert.equal(params.get('attachments'), 'photo1_2,photo3_4');
  assert.equal(params.get('guid'), 'obyavlenie5');
});

test('wallDelete treats VK error 15 as an already deleted post', async () => {
  const vk = clientWith(async () =>
    json({ error: { error_code: 15, error_msg: 'Access denied' } })
  );
  assert.equal(await vk.wallDelete({ groupId: 777, postId: '1' }, 'token'), true);
});

test('groupsIsMember converts the VK response to boolean', async () => {
  const vk = clientWith(async () => json({ response: 1 }));
  assert.equal(await vk.groupsIsMember(777, 42, 'token'), true);
});

test('usersGet returns the VK profile list', async () => {
  const calls = [];
  const vk = clientWith(async (url, options) => {
    calls.push(options.body);
    return json({ response: [{ id: 42, first_name: 'Ivan', screen_name: 'seller' }] });
  });
  const [profile] = await vk.usersGet(['42'], 'token');
  assert.equal(profile.first_name, 'Ivan');
  assert.equal(calls[0].get('fields').includes('screen_name'), true);
});

test('VK API errors are mapped to HTTP-like statuses', async () => {
  const vk = clientWith(async () =>
    json({ error: { error_code: 6, error_msg: 'Too many requests per second' } })
  );
  await assert.rejects(vk.wallDelete({ groupId: 1, postId: '1' }, 'token'), (error) => {
    assert.equal(error.status, 429);
    return true;
  });
});

test('wallPost refuses an empty message', async () => {
  const vk = clientWith(async () => json({ response: { post_id: 1 } }));
  await assert.rejects(vk.wallPost({ groupId: 1, message: '' }, 'token'), /empty/);
});
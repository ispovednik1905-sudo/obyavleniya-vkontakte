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

function wallDeleteClient({ deleteCode, getByIdResponse, getByIdError = false }) {
  const calls = [];
  const vk = clientWith(async (url, options) => {
    const method = String(url).split('/').pop();
    calls.push({ method, params: options.body });
    if (method === 'wall.delete') {
      return json({ error: { error_code: deleteCode, error_msg: 'Access denied' } });
    }
    if (method === 'wall.getById') {
      if (getByIdError) {
        return json({ error: { error_code: 10, error_msg: 'Internal server error' } });
      }
      return json({ response: getByIdResponse });
    }
    throw new Error(`Unexpected VK method: ${method}`);
  });
  return { vk, calls };
}

for (const deleteCode of [15, 100]) {
  test(`wallDelete succeeds on VK error ${deleteCode} when wall.getById returns no post`, async () => {
    const { vk, calls } = wallDeleteClient({ deleteCode, getByIdResponse: [] });
    assert.equal(await vk.wallDelete({ groupId: 777, postId: '1' }, 'token'), true);
    assert.deepEqual(
      calls.map((call) => call.method),
      ['wall.delete', 'wall.getById']
    );
    assert.equal(calls[1].params.get('posts'), '-777_1');
  });

  test(`wallDelete rethrows VK error ${deleteCode} when the post still exists`, async () => {
    const { vk } = wallDeleteClient({
      deleteCode,
      getByIdResponse: [{ id: 1, owner_id: -777 }],
    });
    await assert.rejects(vk.wallDelete({ groupId: 777, postId: '1' }, 'token'), (error) => {
      assert.equal(error.vkCode, deleteCode);
      return true;
    });
  });

  test(`wallDelete rethrows VK error ${deleteCode} when wall.getById fails`, async () => {
    const { vk } = wallDeleteClient({
      deleteCode,
      getByIdResponse: [],
      getByIdError: true,
    });
    await assert.rejects(vk.wallDelete({ groupId: 777, postId: '1' }, 'token'), (error) => {
      assert.equal(error.vkCode, deleteCode);
      return true;
    });
  });
}

test('wallDelete treats an empty wall.getById items envelope as deleted', async () => {
  const { vk } = wallDeleteClient({ deleteCode: 15, getByIdResponse: { items: [] } });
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
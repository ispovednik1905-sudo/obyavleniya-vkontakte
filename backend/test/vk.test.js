import test from 'node:test';
import assert from 'node:assert/strict';
import { createVkClient, isRetryableVkError } from '../src/vk.js';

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
    calls.push({ url: String(url), body: options.body, headers: options.headers });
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
  assert.equal(params.get('access_token'), null);
  assert.equal(params.get('v'), '5.199');
  assert.equal(calls[0].headers.Authorization, 'Bearer token');
});

test('messagesSend sends peer_id, random_id and Bearer token', async () => {
  const calls = [];
  const vk = clientWith(async (url, options) => {
    calls.push({ url: String(url), body: options.body, headers: options.headers });
    return json({ response: 1 });
  });
  await vk.messagesSend({ userId: '42', message: 'hello', randomId: 777 }, 'token');
  assert.equal(calls[0].url.endsWith('/messages.send'), true);
  assert.equal(calls[0].body.get('peer_id'), '42');
  assert.equal(calls[0].body.get('message'), 'hello');
  assert.equal(calls[0].body.get('random_id'), '777');
  assert.equal(calls[0].headers.Authorization, 'Bearer token');
});

test('VK client calls api.vk.ru by default and counts API calls', async () => {
  const urls = [];
  const counted = [];
  const vk = createVkClient({
    waitForRateLimit: noLimit,
    onCall: (method) => counted.push(method),
    fetchImpl: async (url) => {
      urls.push(String(url));
      return json({ response: [{ id: 42, first_name: 'Ivan' }] });
    },
  });
  await vk.usersGet(['42'], 'token');
  assert.equal(urls[0], 'https://api.vk.ru/method/users.get');
  assert.deepEqual(counted, ['users.get']);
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

for (const deleteCode of [15, 100, 104]) {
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

test('wallDelete uses verifyToken for wall.getById and the main token for wall.delete', async () => {
  const calls = [];
  const vk = clientWith(async (url, options) => {
    const method = String(url).split('/').pop();
    calls.push({ method, auth: options.headers.Authorization });
    if (method === 'wall.delete') {
      return json({ error: { error_code: 15, error_msg: 'Access denied' } });
    }
    if (method === 'wall.getById') return json({ response: [] });
    throw new Error(`Unexpected VK method: ${method}`);
  });
  assert.equal(
    await vk.wallDelete({ groupId: 777, postId: '1' }, 'community-token', {
      verifyToken: 'service-token',
    }),
    true
  );
  assert.deepEqual(calls, [
    { method: 'wall.delete', auth: 'Bearer community-token' },
    { method: 'wall.getById', auth: 'Bearer service-token' },
  ]);
});

test('uploadWallPhotos requests one upload server and saves every photo', async () => {
  let uploadServerCalls = 0;
  let saveCalls = 0;
  let uploadCalls = 0;
  let nextPhoto = 100;
  const vk = clientWith(async (url) => {
    const rawUrl = String(url);
    if (rawUrl.endsWith('/photos.getWallUploadServer')) {
      uploadServerCalls += 1;
      return json({ response: { upload_url: 'https://upload.example/u1' } });
    }
    if (rawUrl === 'https://upload.example/u1') {
      uploadCalls += 1;
      return json({ server: 1, photo: 'uploaded', hash: 'hash' });
    }
    if (rawUrl.endsWith('/photos.saveWallPhoto')) {
      saveCalls += 1;
      nextPhoto += 1;
      return json({ response: [{ owner_id: -777, id: nextPhoto }] });
    }
    throw new Error(`Unexpected VK URL: ${rawUrl}`);
  });
  const attachments = await vk.uploadWallPhotos(
    [
      { buffer: Buffer.from('a'), mimeType: 'image/jpeg', filename: 'a.jpg' },
      { buffer: Buffer.from('b'), mimeType: 'image/jpeg', filename: 'b.jpg' },
    ],
    777,
    'token'
  );
  assert.deepEqual(attachments, ['photo-777_101', 'photo-777_102']);
  assert.equal(uploadServerCalls, 1);
  assert.equal(uploadCalls, 2);
  assert.equal(saveCalls, 2);
});

test('VK error classification separates transient and permanent failures', async () => {
  const transient = clientWith(async () =>
    json({ error: { error_code: 10, error_msg: 'Internal error' } })
  );
  await assert.rejects(transient.wallPost({ groupId: 1, message: 'x' }, 'token'), (error) => {
    assert.equal(error.retryable, true);
    assert.equal(isRetryableVkError(error), true);
    return true;
  });
  const permanent = clientWith(async () =>
    json({ error: { error_code: 15, error_msg: 'Access denied' } })
  );
  await assert.rejects(permanent.wallPost({ groupId: 1, message: 'x' }, 'token'), (error) => {
    assert.equal(error.permanent, true);
    assert.equal(error.retryable, false);
    assert.equal(isRetryableVkError(error), false);
    return true;
  });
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
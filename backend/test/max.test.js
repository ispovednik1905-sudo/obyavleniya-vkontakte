import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_TEXT_LIMIT,
  buildMaxAttachments,
  buildMaxPostText,
  escapeHtml,
  miniAppListingUrl,
  miniAppProfileUrl,
  publishMaxMessage,
  uploadImage,
  vkWallPostUrl,
} from '../src/max.js';

const noLimiter = async () => {};

function jsonResponse(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

test('escapes HTML special characters', () => {
  assert.equal(escapeHtml('<b>&"\''), '&lt;b&gt;&amp;&quot;&#39;');
});

test('builds an HTML post with a bold title and escaped user content', () => {
  const text = buildMaxPostText({
    title: 'Телефон <iPhone>',
    description: 'Состояние & хорошее',
    price: 1000,
    category_label: 'Электроника',
    subcategory_label: 'Телефоны',
    phone: '+7 999 000-00-00',
    seller_username: 'seller',
    age_rating: '16+',
    vk_url: 'https://vk.ru/wall-240920529_3',
  });
  assert.match(
    text,
    /^<b>Объявление из ВКонтакте<\/b>\n<b>📌 Телефон &lt;iPhone&gt;<\/b>\nСостояние &amp; хорошее/
  );
  assert.match(text, /💰 Цена: 1\s000 ₽/);
  assert.match(text, /📂 Категория: Электроника \/ Телефоны/);
  assert.match(text, /📞 Телефон: \+7 999 000-00-00/);
  assert.match(text, /👤 Продавец: seller/);
  assert.match(text, /🔹 Возрастная маркировка: 16\+/);
  assert.match(text, /Открыть объявление во ВКонтакте: https:\/\/vk\.ru\/wall-240920529_3/);
  assert.ok(text.length <= MAX_TEXT_LIMIT);
});

test('keeps the final HTML payload within 4000 characters even after escaping', () => {
  const text = buildMaxPostText({
    title: 'Очень длинное объявление',
    description: '<&>"'.repeat(1000),
    price: null,
    category_label: 'Категория',
    phone: '+7 000 000-00-00',
    seller_first_name: 'Иван',
    age_rating: '0+',
  });
  assert.ok(text.length <= MAX_TEXT_LIMIT, `length ${text.length}`);
  assert.match(text, /^<b>Объявление из ВКонтакте<\/b>\n<b>📌 Очень длинное объявление<\/b>/);
  assert.match(text, /&lt;&amp;&gt;&quot;/);
});

test('attachments use link buttons for VK listing, profile and mini app', () => {
  const attachments = buildMaxAttachments({
    imageTokens: ['token-1', 'token-2'],
    listingUrl: 'https://vk.ru/wall-240920529_3',
    sellerUrl: 'https://vk.com/id42',
    miniAppUrl: 'https://vk.com/app123456',
  });
  assert.equal(attachments.length, 3);
  assert.deepEqual(
    attachments.slice(0, 2).map((item) => item.payload.token),
    ['token-1', 'token-2']
  );
  const keyboard = attachments[2];
  assert.deepEqual(
    keyboard.payload.buttons.map((row) => row.map((button) => [button.type, button.text, button.url])),
    [
      [['link', 'Открыть объявление во ВКонтакте', 'https://vk.ru/wall-240920529_3']],
      [['link', 'Профиль продавца во ВКонтакте', 'https://vk.com/id42']],
      [['link', 'Подать объявление во ВКонтакте', 'https://vk.com/app123456']],
    ]
  );
});

test('MINI app and VK wall URL helpers build deep links', () => {
  assert.equal(
    miniAppListingUrl('https://vk.ru/app54980185#user=1', '5'),
    'https://vk.ru/app54980185#listing=5'
  );
  assert.equal(vkWallPostUrl('240920529', '3'), 'https://vk.ru/wall-240920529_3');
  assert.equal(vkWallPostUrl('', '3'), '');
  assert.equal(miniAppListingUrl('', '5'), '');
});

test('miniAppProfileUrl points the seller button to the VK mini app profile hash', () => {
  assert.equal(
    miniAppProfileUrl('https://vk.com/app123456', '42'),
    'https://vk.com/app123456#user=42'
  );
  assert.equal(
    miniAppProfileUrl('https://vk.com/app123456#user=1', '42'),
    'https://vk.com/app123456#user=42'
  );
  assert.equal(miniAppProfileUrl('', '42'), '');
  assert.equal(miniAppProfileUrl('https://vk.com/app123456', ''), '');
});

test('publishMaxMessage sends chat_id in the body and uses HTML format', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    return jsonResponse({ message: { mid: 'mid-1' } });
  };

  const result = await publishMaxMessage(
    { chatId: '123', text: 'hello' },
    'token',
    'https://platform.example/messages',
    { fetchImpl, limiter: noLimiter }
  );

  assert.equal(result.mid, 'mid-1');
  const requestUrl = new URL(calls[0].url);
  assert.equal(requestUrl.origin + requestUrl.pathname, 'https://platform.example/messages');
  assert.equal(requestUrl.searchParams.get('chat_id'), '123');
  const body = JSON.parse(calls[0].options.body);
  assert.equal('chat_id' in body, false);
  assert.equal(body.format, 'html');
});

test('publishMaxMessage reads message id from message.body.mid', async () => {
  const fetchImpl = async () => jsonResponse({ message: { body: { mid: 'mid-body-1' } } });
  const result = await publishMaxMessage(
    { chatId: '123', text: 'hello' },
    'token',
    'https://platform.example/messages',
    { fetchImpl, limiter: noLimiter }
  );
  assert.equal(result.mid, 'mid-body-1');
});

test('publishMaxMessage treats success:false as an error even with HTTP 200', async () => {
  const fetchImpl = async () =>
    jsonResponse({ success: false, code: 'message.invalid', message: 'Bad payload' });
  await assert.rejects(
    publishMaxMessage(
      { chatId: '1', text: 'text' },
      'token',
      'https://platform.example/messages',
      { fetchImpl, limiter: noLimiter }
    ),
    /MAX post: message.invalid/
  );
});

test('publishMaxMessage parses Retry-After safely', async () => {
  const fetchImpl = async () =>
    jsonResponse({ success: false, code: 'rate.limit', message: 'slow down' }, 429, {
      'retry-after': '2',
    });
  await assert.rejects(
    publishMaxMessage(
      { chatId: '1', text: 'text' },
      'token',
      'https://platform.example/messages',
      { fetchImpl, limiter: noLimiter }
    ),
    (error) => {
      assert.equal(error.status, 429);
      assert.equal(error.retryAfterMs, 2000);
      return true;
    }
  );
});

test('publishMaxMessage retries attachment.not.ready responses', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    if (attempts === 1) return jsonResponse({ code: 'attachment.not.ready' }, 400);
    return jsonResponse({ message: { mid: 'mid-2' } });
  };

  const result = await publishMaxMessage(
    { chatId: '1', text: 'text' },
    'token',
    'https://platform.example/messages',
    { fetchImpl, limiter: noLimiter, retryDelays: [0] }
  );
  assert.equal(result.mid, 'mid-2');
  assert.equal(attempts, 2);
});

test('uploadImage reads token from photos map in MAX upload response', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (calls.length === 1) return jsonResponse({ url: 'https://upload.example/u1' });
    return jsonResponse({ photos: { '0': { token: 'photo-token-1' } } });
  };
  const token = await uploadImage(
    Buffer.from('image'),
    'photo.jpg',
    'image/jpeg',
    'bot-token',
    'https://platform.example/uploads?type=image',
    { fetchImpl, limiter: noLimiter }
  );
  assert.equal(token, 'photo-token-1');
  assert.equal(calls[0].options.headers.Authorization, 'bot-token');
  assert.equal(calls[1].url, 'https://upload.example/u1');
});

test('rejects text above the MAX limit', async () => {
  await assert.rejects(
    publishMaxMessage(
      { chatId: '1', text: 'x'.repeat(MAX_TEXT_LIMIT + 1) },
      'token',
      'https://platform.example/messages',
      { limiter: noLimiter }
    ),
    /exceeds/
  );
});
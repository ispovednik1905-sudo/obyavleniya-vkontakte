import crypto from 'node:crypto';
import { waitForMaxRateLimit } from './rate-limiter.js';
import { backendMessages } from './i18n/ru.js';

export const MAX_TEXT_LIMIT = 4000;
export const MAX_DESCRIPTION_LIMIT = 3000;
export const MAX_TITLE_LIMIT = 200;
export const MAX_IMAGES = 10;
const MAX_PLAIN_BUDGET = 3900;

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildMaxPostText(listing) {
  const title = String(listing.title || '').slice(0, MAX_TITLE_LIMIT);
  const description = String(listing.description || '').slice(0, MAX_DESCRIPTION_LIMIT);
  const sellerName =
    listing.seller_username || listing.seller_first_name || listing.first_name || 'Продавец';

  function assemble(descriptionText) {
    const sourceHtml = `<b>${escapeHtml(backendMessages.post.sourceLine)}</b>`;
    const titleHtml = `<b>${escapeHtml(backendMessages.post.vkTitleLine(title))}</b>`;
    const parts = [];
    if (descriptionText) parts.push(escapeHtml(descriptionText));
    const meta = [
      backendMessages.post.vkPriceLine(listing.price),
      backendMessages.post.vkCategoryLine(
        listing.category_label || listing.category_code || '',
        listing.subcategory_label || null
      ),
      backendMessages.post.vkPhoneLine(listing.phone),
      backendMessages.post.vkSellerLine(sellerName),
      backendMessages.post.vkAgeLine(listing.age_rating || '0+'),
    ].map((line) => escapeHtml(line));
    const linkLines = listing.vk_url
      ? [escapeHtml(backendMessages.post.vkLinkLine(listing.vk_url))]
      : [];
    return [sourceHtml, titleHtml, ...parts, ...meta, ...linkLines].join('\n');
  }

  let text = assemble(description);
  if (text.length <= MAX_TEXT_LIMIT) return text;

  // Truncate the description before escaping so HTML entities and tags stay intact
  // and the final payload never exceeds the MAX limit.
  let low = 0;
  let high = description.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (assemble(description.slice(0, middle)).length <= MAX_TEXT_LIMIT) low = middle;
    else high = middle - 1;
  }
  text = assemble(description.slice(0, low));
  if (text.length > MAX_TEXT_LIMIT) {
    // Extreme edge case (huge HTML escaping expansion in metadata): fall back to plain slice.
    text = escapeHtml(text.slice(0, MAX_PLAIN_BUDGET)).slice(0, MAX_TEXT_LIMIT);
  }
  return text;
}

export function buildMaxSoldText(listing) {
  const title = String(listing.title || '').slice(0, MAX_TITLE_LIMIT);
  return [
    `<b>${escapeHtml(backendMessages.post.soldLine)}</b>`,
    escapeHtml(title),
    escapeHtml(backendMessages.post.vkPriceLine(listing.price)),
  ].join('\n');
}

export function buildMaxAttachments({
  imageTokens = [],
  miniAppUrl = '',
  sellerUrl = '',
  listingUrl = '',
} = {}) {
  const attachments = imageTokens
    .filter(Boolean)
    .slice(0, MAX_IMAGES)
    .map((token) => ({ type: 'image', payload: { token } }));

  const rows = [];
  if (listingUrl) {
    rows.push([
      {
        type: 'link',
        text: backendMessages.buttons.openListing,
        url: listingUrl,
      },
    ]);
  }
  if (sellerUrl) {
    rows.push([
      {
        type: 'link',
        text: backendMessages.buttons.sellerProfile,
        url: sellerUrl,
      },
    ]);
  }
  if (miniAppUrl) {
    rows.push([
      {
        type: 'link',
        text: backendMessages.buttons.openApp,
        url: miniAppUrl,
      },
    ]);
  }
  if (rows.length) {
    attachments.push({ type: 'inline_keyboard', payload: { buttons: rows } });
  }
  return attachments;
}

export function assertMaxText(text) {
  if (typeof text !== 'string' || text.length > MAX_TEXT_LIMIT) {
    const error = new Error(`MAX message exceeds ${MAX_TEXT_LIMIT} characters`);
    error.code = 'max.text_too_long';
    throw error;
  }
}

function authHeader(token) {
  if (!token) return {};
  const scheme = process.env.MAX_API_AUTH_SCHEME;
  return { Authorization: scheme ? `${scheme} ${token}` : token };
}

function isAttachmentNotReady(status, bodyText) {
  return status === 400 && /attachment\.not\.ready/i.test(bodyText || '');
}

function retryAfterMs(headers) {
  const raw = headers?.get?.('retry-after');
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 15 * 60_000);
  return 0;
}

export async function publishMaxMessage(
  { chatId, text, attachments = [], format = 'html' },
  token,
  messagesUrl,
  options = {}
) {
  if (!token || !chatId) throw new Error('MAX_BOT_TOKEN and target chat ID are required');
  const {
    fetchImpl = fetch,
    limiter = waitForMaxRateLimit,
    retryDelays = [500, 1000, 2000, 4000, 8000],
  } = options;
  assertMaxText(text);

  const body = JSON.stringify({ text, attachments, format });
  const targetUrl = new URL(messagesUrl);
  targetUrl.searchParams.set('chat_id', String(chatId));
  await limiter(chatId);

  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    const response = await fetchImpl(targetUrl, {
      method: 'POST',
      headers: { ...authHeader(token), 'Content-Type': 'application/json' },
      body,
    });
    const responseText = await response.text();
    let result;
    try {
      result = responseText ? JSON.parse(responseText) : null;
    } catch {
      result = null;
    }

    if (response.ok && result?.success !== false) {
      const midRaw = result?.message?.body?.mid ?? result?.message?.mid ?? result?.mid;
      return {
        result,
        message: result?.message ?? null,
        mid: midRaw ? String(midRaw) : null,
      };
    }

    if (attempt < retryDelays.length && isAttachmentNotReady(response.status, responseText)) {
      await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
      continue;
    }

    const code = result?.code || result?.error?.code || result?.error || `http_${response.status}`;
    const message = result?.message || result?.error?.message || responseText.slice(0, 500);
    const error = new Error(`MAX post: ${code} — ${message}`);
    error.status = response.status;
    error.maxCode = result?.code || result?.error?.code;
    const wait = retryAfterMs(response.headers);
    if (wait) error.retryAfterMs = wait;
    throw error;
  }

  throw new Error('MAX publish failed');
}

export async function uploadImage(buffer, filename, mimeType, token, uploadUrl, options = {}) {
  const { fetchImpl = fetch, limiter = waitForMaxRateLimit } = options;
  if (!token) throw new Error('MAX_BOT_TOKEN is required');
  if (!filename) throw new Error('Filename is required');
  await limiter('uploads');
  const prepared = await fetchImpl(uploadUrl, {
    method: 'POST',
    headers: authHeader(token),
  });
  if (!prepared.ok) {
    const error = new Error(`MAX upload preparation failed: ${prepared.status}`);
    error.status = prepared.status;
    throw error;
  }
  const data = await prepared.json();
  if (!data.url) throw new Error('MAX upload preparation returned no URL');

  const form = new FormData();
  form.append('data', new Blob([buffer], { type: mimeType }), filename);
  const uploaded = await fetchImpl(data.url, { method: 'POST', body: form });
  if (!uploaded.ok) {
    const error = new Error(`MAX image upload failed: ${uploaded.status}`);
    error.status = uploaded.status;
    throw error;
  }
  const result = await uploaded.json();
  const uploadToken = extractUploadToken(result);
  if (!uploadToken) throw new Error('MAX image upload returned no token');
  return uploadToken;
}

function extractUploadToken(result) {
  if (typeof result?.token === 'string' && result.token) return result.token;
  const photos = result?.photos;
  if (Array.isArray(photos)) {
    for (const item of photos) {
      if (typeof item?.token === 'string' && item.token) return item.token;
    }
  } else if (photos && typeof photos === 'object') {
    for (const key of Object.keys(photos)) {
      const token = photos[key]?.token;
      if (typeof token === 'string' && token) return token;
    }
  }
  if (typeof result?.file?.token === 'string' && result.file.token) return result.file.token;
  return '';
}

export async function editMaxMessage(
  { messageId, text, attachments = [], format = 'html', chatId },
  token,
  messagesUrl,
  options = {}
) {
  const { fetchImpl = fetch, limiter = waitForMaxRateLimit } = options;
  if (!token || !messageId) throw new Error('MAX_BOT_TOKEN and message ID are required');
  assertMaxText(text);
  const url = new URL(messagesUrl);
  url.searchParams.set('message_id', String(messageId));
  if (chatId) url.searchParams.set('chat_id', String(chatId));
  await limiter(chatId || messageId);
  const response = await fetchImpl(url, {
    method: 'PUT',
    headers: { ...authHeader(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, attachments, format }),
  });
  const responseText = await response.text();
  let result;
  try {
    result = responseText ? JSON.parse(responseText) : null;
  } catch {
    result = null;
  }
  if (!response.ok || result?.success === false) {
    const error = new Error(
      `MAX message edit failed: ${response.status} ${result?.message || responseText.slice(0, 300)}`
    );
    error.status = response.status;
    throw error;
  }
  return result;
}

export async function deleteMaxMessage(messageId, token, messagesUrl, options = {}) {
  const { fetchImpl = fetch } = options;
  const url = new URL(messagesUrl);
  url.searchParams.set('message_id', String(messageId));
  const response = await fetchImpl(url, {
    method: 'DELETE',
    headers: authHeader(token),
  });
  if (!response.ok && response.status !== 404) {
    const error = new Error(`MAX message delete failed: ${response.status} ${await response.text()}`);
    error.status = response.status;
    throw error;
  }
  return true;
}

export function createMaxClient({
  botToken,
  messagesUrl,
  uploadUrl,
  fetchImpl = fetch,
  limiter = waitForMaxRateLimit,
  getConfig = null,
} = {}) {
  function currentConfig() {
    const override = typeof getConfig === 'function' ? getConfig() || {} : {};
    return {
      botToken: override.botToken ?? override.maxBotToken ?? botToken,
      messagesUrl: override.messagesUrl || messagesUrl,
      uploadUrl: override.uploadUrl || uploadUrl,
      chatId: override.chatId ?? override.maxPublishChatId,
    };
  }
  return {
    get enabled() {
      const current = currentConfig();
      return Boolean(current.botToken && current.messagesUrl);
    },
    async publish({ chatId, text, attachments, format = 'html' }) {
      const current = currentConfig();
      return publishMaxMessage(
        { chatId: chatId || current.chatId, text, attachments, format },
        current.botToken,
        current.messagesUrl,
        { fetchImpl, limiter }
      );
    },
    async edit({ messageId, text, attachments, format = 'html', chatId }) {
      const current = currentConfig();
      return editMaxMessage(
        { messageId, text, attachments, format, chatId },
        current.botToken,
        current.messagesUrl,
        { fetchImpl, limiter }
      );
    },
    async delete(messageId) {
      const current = currentConfig();
      return deleteMaxMessage(messageId, current.botToken, current.messagesUrl, { fetchImpl });
    },
    async upload(buffer, filename, mimeType) {
      const current = currentConfig();
      return uploadImage(buffer, filename, mimeType, current.botToken, current.uploadUrl, {
        fetchImpl,
        limiter,
      });
    },
  };
}

export function maxProfileUrl(userId) {
  return userId ? `https://vk.com/id${String(userId).replace(/[^\d]/g, '')}` : '';
}

export function miniAppProfileUrl(miniAppUrl, userId) {
  if (!miniAppUrl || !userId) return '';
  const cleanId = String(userId).replace(/[^\d]/g, '');
  if (!cleanId) return '';
  return `${String(miniAppUrl).replace(/#.*$/, '')}#user=${cleanId}`;
}

export function miniAppListingUrl(miniAppUrl, listingId) {
  if (!miniAppUrl || !listingId) return '';
  const cleanId = String(listingId).replace(/[^\d]/g, '');
  if (!cleanId) return '';
  return `${String(miniAppUrl).replace(/#.*$/, '')}#listing=${cleanId}`;
}

export function vkWallPostUrl(groupId, postId) {
  if (!groupId || !postId) return '';
  const cleanGroup = String(groupId).replace(/[^\d]/g, '');
  const cleanPost = String(postId).replace(/[^\d]/g, '');
  if (!cleanGroup || !cleanPost) return '';
  return `https://vk.ru/wall-${cleanGroup}_${cleanPost}`;
}

export function randomGuid() {
  return crypto.randomUUID();
}


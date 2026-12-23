import { waitForTargetRateLimit } from './rate-limiter.js';

const VK_IMAGE_HOSTS = ['vk.com', 'vk.ru', 'vkuserphoto.ru', 'userapi.com'];
export const VK_IMAGE_BYTES_LIMIT = 10 * 1024 * 1024;
export const VK_TEXT_LIMIT = 16_000;
export const VK_MAX_ATTACHMENTS = 10;

const VK_TRANSIENT_ERROR_CODES = new Set([1, 6, 9, 10]);
const VK_PERMANENT_ERROR_CODES = new Set([
  5, 7, 14, 15, 20, 21, 23, 27, 28, 100, 104, 113, 203, 210, 703,
]);

function permanentError(message) {
  const error = new Error(message);
  error.permanent = true;
  error.retryable = false;
  return error;
}

function vkError(method, result) {
  const error = new Error(`VK ${method} error ${result.error_code}: ${result.error_msg}`);
  if (result.error_code === 5 || result.error_code === 27) error.status = 403;
  else if (result.error_code === 6 || result.error_code === 9) {
    error.status = 429;
    error.retryAfter = 1;
  } else error.status = 400;
  error.vkCode = result.error_code;
  if (VK_TRANSIENT_ERROR_CODES.has(result.error_code)) {
    error.retryable = true;
  } else if (VK_PERMANENT_ERROR_CODES.has(result.error_code)) {
    error.retryable = false;
    error.permanent = true;
  }
  return error;
}

export function isRetryableVkError(error) {
  if (!error) return true;
  if (typeof error.retryable === 'boolean') return error.retryable;
  if (error.permanent === true) return false;
  if (typeof error.vkCode === 'number') {
    if (VK_TRANSIENT_ERROR_CODES.has(error.vkCode)) return true;
    if (VK_PERMANENT_ERROR_CODES.has(error.vkCode)) return false;
  }
  if (typeof error.status === 'number') {
    return error.status >= 500 || error.status === 429 || error.status === 408;
  }
  return true;
}

export function createVkClient({
  apiUrl = 'https://api.vk.ru/method',
  apiVersion = '5.199',
  fetchImpl = fetch,
  waitForRateLimit = waitForTargetRateLimit,
  onCall = null,
} = {}) {
  async function call(method, params, token, { rateLimitKey = 'global', skipRateLimit = false } = {}) {
    if (!token) throw permanentError('VK access token is required');
    if (!skipRateLimit) await waitForRateLimit('vk', rateLimitKey);
    if (typeof onCall === 'function') {
      try {
        void Promise.resolve(onCall(method)).catch(() => {});
      } catch {
        // Usage accounting must not break API calls.
      }
    }
    const body = new URLSearchParams({
      ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
      v: apiVersion,
    });
    const response = await fetchImpl(`${apiUrl}/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Bearer ${token}`,
      },
      body,
    });
    if (!response.ok) {
      const error = new Error(`VK ${method} HTTP error: ${response.status}`);
      error.status = response.status;
      error.retryable = response.status >= 500 || response.status === 429 || response.status === 408;
      if (!error.retryable) error.permanent = true;
      throw error;
    }
    const result = await response.json();
    if (result.error) throw vkError(method, result.error);
    return result.response;
  }

  async function usersGet(userIds, token) {
    if (!Array.isArray(userIds) || userIds.length === 0) return [];
    return call(
      'users.get',
      { user_ids: userIds.join(','), fields: 'screen_name,photo_200,photo_100,first_name,last_name' },
      token,
      { skipRateLimit: true }
    );
  }

  async function groupsIsMember(groupId, userId, token) {
    const result = await call(
      'groups.isMember',
      { group_id: groupId, user_id: userId },
      token,
      { rateLimitKey: `group-${groupId}` }
    );
    return Number(result) === 1;
  }

  async function messagesSend({ userId, message, randomId }, token) {
    if (!token || !userId) {
      throw permanentError('VK access token and user ID are required for messages.send');
    }
    if (typeof message !== 'string' || !message.trim()) {
      throw permanentError('VK message text is empty');
    }
    const params = {
      peer_id: String(userId),
      message: message.slice(0, 4000),
      random_id: String(randomId ?? Math.floor(Math.random() * 2_000_000_000)),
    };
    return call('messages.send', params, token, { rateLimitKey: `user-${userId}` });
  }

  async function uploadWallPhotos(items, groupId, token) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const server = await call('photos.getWallUploadServer', { group_id: groupId }, token, {
      rateLimitKey: `group-${groupId}`,
    });
    if (!server?.upload_url) throw permanentError('VK returned no wall photo upload URL');

    const attachments = [];
    for (const item of items) {
      const form = new FormData();
      form.append('photo', new Blob([item.buffer], { type: item.mimeType }), item.filename);
      const uploadedResponse = await fetchImpl(server.upload_url, { method: 'POST', body: form });
      if (!uploadedResponse.ok) {
        const error = new Error(`VK photo upload failed: ${uploadedResponse.status}`);
        error.status = uploadedResponse.status;
        error.retryable =
          uploadedResponse.status >= 500 ||
          uploadedResponse.status === 429 ||
          uploadedResponse.status === 408;
        if (!error.retryable) error.permanent = true;
        throw error;
      }
      const uploaded = await uploadedResponse.json();
      if (!uploaded.server || !uploaded.photo || !uploaded.hash) {
        throw new Error('VK photo upload returned incomplete data');
      }

      const saved = await call(
        'photos.saveWallPhoto',
        {
          group_id: groupId,
          server: uploaded.server,
          photo: uploaded.photo,
          hash: uploaded.hash,
        },
        token,
        { rateLimitKey: `group-${groupId}` }
      );
      const photo = saved?.[0];
      if (!photo?.owner_id || !photo?.id) throw new Error('VK did not save uploaded wall photo');
      attachments.push(`photo${photo.owner_id}_${photo.id}`);
    }
    return attachments;
  }

  async function uploadWallPhoto(buffer, mimeType, filename, groupId, token) {
    const [attachment] = await uploadWallPhotos([{ buffer, mimeType, filename }], groupId, token);
    return attachment;
  }

  async function wallPost({ groupId, message, attachments = [], guid }, token) {
    if (!token || !groupId) throw permanentError('VK access token and group ID are required');
    if (typeof message !== 'string' || message.length === 0) {
      throw permanentError('VK post text is empty');
    }
    if (message.length > VK_TEXT_LIMIT) {
      throw permanentError(`VK post exceeds ${VK_TEXT_LIMIT} characters`);
    }
    const params = {
      owner_id: -Math.abs(Number(groupId)),
      from_group: 1,
      message,
      attachments: attachments.slice(0, VK_MAX_ATTACHMENTS).join(','),
    };
    if (guid) params.guid = String(guid).slice(0, 64);
    const result = await call('wall.post', params, token, { rateLimitKey: `group-${groupId}` });
    if (!result?.post_id) throw new Error('VK wall.post returned no post_id');
    return { postId: String(result.post_id) };
  }

  async function wallEdit({ groupId, postId, message }, token) {
    if (!token || !groupId || !postId) {
      throw permanentError('VK access token, group ID and post ID are required');
    }
    if (typeof message !== 'string' || !message.trim()) {
      throw permanentError('VK post text is empty');
    }
    await call(
      'wall.edit',
      {
        owner_id: -Math.abs(Number(groupId)),
        post_id: Number(postId),
        message: message.slice(0, VK_TEXT_LIMIT),
      },
      token,
      { rateLimitKey: `group-${groupId}` }
    );
    return true;
  }

  async function wallDelete({ groupId, postId }, token, { verifyToken = token } = {}) {
    if (!token || !groupId || !postId) {
      throw permanentError('VK group ID and post ID are required');
    }
    const ownerId = -Math.abs(Number(groupId));
    try {
      await call(
        'wall.delete',
        { owner_id: ownerId, post_id: postId },
        token,
        { rateLimitKey: `group-${groupId}` }
      );
      return true;
    } catch (error) {
      if (![15, 100, 104].includes(error.vkCode)) throw error;
      let existing;
      try {
        existing = await call(
          'wall.getById',
          { posts: `${ownerId}_${postId}` },
          verifyToken,
          { rateLimitKey: `group-${groupId}` }
        );
      } catch {
        throw error;
      }
      const gone = Array.isArray(existing)
        ? existing.length === 0
        : Array.isArray(existing?.items)
          ? existing.items.length === 0
          : !existing;
      if (gone) return true;
      throw error;
    }
  }

  function isAllowedImageUrl(rawUrl) {
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      return false;
    }
    return (
      url.protocol === 'https:' &&
      VK_IMAGE_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))
    );
  }

  async function downloadImage(rawUrl) {
    if (!isAllowedImageUrl(rawUrl)) throw permanentError('VK image URL host is not allowed');
    const response = await fetchImpl(rawUrl, { redirect: 'error' });
    if (!response.ok) {
      const error = new Error(`VK image download failed: ${response.status}`);
      error.status = response.status;
      throw error;
    }
    const mimeType = response.headers.get('content-type')?.split(';')[0] || '';
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mimeType)) {
      throw new Error('VK attachment is not a supported image');
    }
    const length = Number(response.headers.get('content-length') || 0);
    if (length > VK_IMAGE_BYTES_LIMIT) throw new Error('VK image exceeds 10 MB limit');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > VK_IMAGE_BYTES_LIMIT) throw new Error('VK image exceeds 10 MB limit');
    return { buffer, mimeType };
  }

  return {
    call,
    usersGet,
    groupsIsMember,
    messagesSend,
    uploadWallPhoto,
    uploadWallPhotos,
    wallPost,
    wallEdit,
    wallDelete,
    downloadImage,
    isAllowedImageUrl,
  };
}

export { VK_IMAGE_HOSTS, VK_PERMANENT_ERROR_CODES, VK_TRANSIENT_ERROR_CODES };

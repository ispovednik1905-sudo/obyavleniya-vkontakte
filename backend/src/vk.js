import { waitForTargetRateLimit } from './rate-limiter.js';

const VK_IMAGE_HOSTS = ['vk.com', 'vkuserphoto.ru', 'userapi.com'];
export const VK_IMAGE_BYTES_LIMIT = 10 * 1024 * 1024;
export const VK_TEXT_LIMIT = 16_000;
export const VK_MAX_ATTACHMENTS = 10;

function vkError(method, result) {
  const error = new Error(`VK ${method} error ${result.error_code}: ${result.error_msg}`);
  if (result.error_code === 5 || result.error_code === 27) error.status = 403;
  else if (result.error_code === 6 || result.error_code === 9) {
    error.status = 429;
    error.retryAfter = 1;
  } else error.status = 400;
  error.vkCode = result.error_code;
  return error;
}

export function createVkClient({
  apiUrl = 'https://api.vk.com/method',
  apiVersion = '5.199',
  fetchImpl = fetch,
  waitForRateLimit = waitForTargetRateLimit,
} = {}) {
  async function call(method, params, token, { rateLimitKey = 'global', skipRateLimit = false } = {}) {
    if (!token) throw new Error('VK access token is required');
    if (!skipRateLimit) await waitForRateLimit('vk', rateLimitKey);
    const body = new URLSearchParams({
      ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
      access_token: token,
      v: apiVersion,
    });
    const response = await fetchImpl(`${apiUrl}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!response.ok) {
      const error = new Error(`VK ${method} HTTP error: ${response.status}`);
      error.status = response.status;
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

  async function uploadWallPhoto(buffer, mimeType, filename, groupId, token) {
    const server = await call('photos.getWallUploadServer', { group_id: groupId }, token, {
      rateLimitKey: `group-${groupId}`,
    });
    if (!server?.upload_url) throw new Error('VK returned no wall photo upload URL');

    const form = new FormData();
    form.append('photo', new Blob([buffer], { type: mimeType }), filename);
    const uploadedResponse = await fetchImpl(server.upload_url, { method: 'POST', body: form });
    if (!uploadedResponse.ok) {
      const error = new Error(`VK photo upload failed: ${uploadedResponse.status}`);
      error.status = uploadedResponse.status;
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
    return `photo${photo.owner_id}_${photo.id}`;
  }

  async function wallPost({ groupId, message, attachments = [], guid }, token) {
    if (!token || !groupId) throw new Error('VK access token and group ID are required');
    if (typeof message !== 'string' || message.length === 0) throw new Error('VK post text is empty');
    if (message.length > VK_TEXT_LIMIT) throw new Error(`VK post exceeds ${VK_TEXT_LIMIT} characters`);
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

  async function wallDelete({ groupId, postId }, token) {
    if (!token || !groupId || !postId) throw new Error('VK group ID and post ID are required');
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
      if (error.vkCode !== 15 && error.vkCode !== 100) throw error;
      let existing;
      try {
        existing = await call(
          'wall.getById',
          { posts: `${ownerId}_${postId}` },
          token,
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
    if (!isAllowedImageUrl(rawUrl)) throw new Error('VK image URL host is not allowed');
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

  return { call, usersGet, groupsIsMember, uploadWallPhoto, wallPost, wallDelete, downloadImage, isAllowedImageUrl };
}

export { VK_IMAGE_HOSTS };
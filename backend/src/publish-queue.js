import fs from 'node:fs/promises';
import path from 'node:path';
import { loadListingMedia } from './listing-media.js';
import { buildVkPostText, buildVkSoldText, loadListingForPublish } from './publish.js';
import {
  buildMaxAttachments,
  buildMaxPostText,
  buildMaxSoldText,
  miniAppListingUrl,
  miniAppProfileUrl,
  vkWallPostUrl,
} from './max.js';
import { isRetryableVkError } from './vk.js';
import { backendMessages } from './i18n/ru.js';
import { getPublicationWindow } from './settings.js';
import { isWithinPublicationWindow, nextPublicationWindowOpen } from './publication-window.js';

export const VK_GUID_TTL_MS = 60 * 60 * 1000;

function permanentFailure(message) {
  const error = new Error(message);
  error.permanent = true;
  error.retryable = false;
  return error;
}

function isGuidWindowExceeded(job, now = Date.now()) {
  if (job.action !== 'publish' || job.platform !== 'vk' || !job.created_at) return false;
  const createdAt = new Date(job.created_at).getTime();
  if (!Number.isFinite(createdAt)) return false;
  return now - createdAt >= VK_GUID_TTL_MS;
}

export async function resolveVkPublishToken(ctx) {
  const vkId = ctx.vkId;
  if (vkId && typeof vkId.getValidToken === 'function' && vkId.configured !== false) {
    if (vkId.configured === true) {
      const token = await vkId.getValidToken();
      if (token) return token;
      const status = typeof vkId.getStatus === 'function' ? await vkId.getStatus() : null;
      if (status?.configured) {
        if (status.connected || status.status === 'reconnect_required') {
          throw permanentFailure('VK ID connection requires reconnect in the admin panel');
        }
        throw permanentFailure('VK ID is not connected; connect VK ID in the admin panel');
      }
      return '';
    }
    try {
      const token = await vkId.getValidToken();
      if (token) return token;
    } catch (error) {
      throw permanentFailure(String(error?.message || error));
    }
  }
  return ctx.config.vkAccessToken || '';
}

export const QUEUE_STATUS = {
  pending: 'pending',
  processing: 'processing',
  done: 'done',
  failed: 'failed',
};

export async function enqueuePublishTasks(db, listingId, config) {
  const platforms = [];
  if (config.vkWallPublishEnabled !== false) platforms.push('vk');
  if (config.maxCrosspostEnabled) platforms.push('max');
  if (!platforms.length) {
    await db.query(
      `UPDATE listings
       SET status = 'published', sync_status = 'published', published_at = COALESCE(published_at, NOW())
       WHERE id = $1 AND status = 'pending' AND moderation_status = 'approved'`,
      [listingId]
    );
    return;
  }
  for (const platform of platforms) {
    await db.query(
      `INSERT INTO publish_queue (listing_id, platform, action, on_complete)
       VALUES ($1, $2, 'publish', 'preserve')
       ON CONFLICT (listing_id, platform, action) WHERE status = 'pending' DO NOTHING`,
      [listingId, platform]
    );
  }
}

export async function enqueueActionTasks(db, listing, action, onComplete, config) {
  const platforms = [];
  const vkEnabled = config.vkWallPublishEnabled !== false;
  if (listing.vk_post_id && vkEnabled) platforms.push('vk');
  if (listing.max_message_id && config.maxCrosspostEnabled) platforms.push('max');
  for (const platform of platforms) {
    await db.query(
      `INSERT INTO publish_queue (listing_id, platform, action, on_complete)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (listing_id, platform, action) WHERE status = 'pending' DO NOTHING`,
      [listing.id, platform, action, onComplete]
    );
  }
  return platforms;
}

export async function enqueueUpdateTasks(db, listing, config) {
  const platforms = [];
  if (listing.max_message_id && config.maxCrosspostEnabled) platforms.push('max');
  if (listing.vk_post_id) platforms.push('vk');
  for (const platform of platforms) {
    await db.query(
      `INSERT INTO publish_queue (listing_id, platform, action, on_complete)
       VALUES ($1, $2, 'update', 'preserve')
       ON CONFLICT (listing_id, platform, action) WHERE status = 'pending' DO NOTHING`,
      [listing.id, platform]
    );
  }
  return platforms;
}

export function evaluateCompletion({ done, failed, total }) {
  if (failed > 0) return 'failed';
  if (total > 0 && done === total) return 'complete';
  return 'pending';
}

async function recordLog(pool, { sourceId, targetPlatform, targetId, status, error }) {
  try {
    await pool.query(
      `INSERT INTO sync_logs (source_platform, source_id, target_platform, target_id, status, error_message)
       VALUES ('vk', $1, $2, $3, $4, $5)`,
      [sourceId ? String(sourceId) : null, targetPlatform, targetId ? String(targetId) : null, status, error || null]
    );
  } catch {
    // Logging must not break the queue.
  }
}

async function publishToVk(job, ctx) {
  const { pool, config, vk } = ctx;
  const listing = await loadListingForPublish(pool, job.listing_id);
  if (!listing) return { skipped: 'missing' };
  if (listing.vk_post_id) return { skipped: 'already_published' };
  if (!['pending', 'failed', 'published'].includes(listing.status)) {
    return { skipped: `status_${listing.status}` };
  }
  if (listing.moderation_status !== 'approved') return { skipped: 'moderation_not_approved' };
  if (config.vkWallPublishEnabled === false) return { skipped: 'vk_publish_disabled' };
  const vkToken = await resolveVkPublishToken(ctx);
  if (!vkToken) {
    throw permanentFailure('VK user token (VK ID OAuth) or VK_ACCESS_TOKEN is required for publication');
  }
  if (!config.vkGroupId) throw permanentFailure('VK_GROUP_ID is required for publication');
  if (isGuidWindowExceeded(job)) {
    throw permanentFailure('VK wall.post guid window of 1 hour exceeded; manual republish required');
  }

  const media = await loadListingMedia(pool, config.mediaDirectory, listing.id);
  const items = [];
  for (const item of media) {
    items.push({
      buffer: await fs.readFile(item.file_path),
      mimeType: item.mime_type,
      filename: path.basename(item.original_name || 'photo.jpg'),
    });
  }
  let attachments = [];
  if (items.length) {
    if (typeof vk.uploadWallPhotos === 'function') {
      attachments = await vk.uploadWallPhotos(items, config.vkGroupId, vkToken);
    } else {
      for (const item of items) {
        attachments.push(
          await vk.uploadWallPhoto(
            item.buffer,
            item.mimeType,
            item.filename,
            config.vkGroupId,
            vkToken
          )
        );
      }
    }
  }

  const text = buildVkPostText(listing);
  const published = await vk.wallPost(
    {
      groupId: config.vkGroupId,
      message: text,
      attachments,
      guid: `obyavlenie${listing.id}`,
    },
    vkToken
  );

  await pool.query(
    `UPDATE listings
     SET vk_post_id = $2, status = 'published', published_at = COALESCE(published_at, NOW()),
         publish_error = NULL, sync_status = 'published'
     WHERE id = $1`,
    [listing.id, published.postId]
  );
  await recordLog(pool, {
    sourceId: listing.id,
    targetPlatform: 'vk',
    targetId: published.postId,
    status: 'success',
  });
  return { postId: published.postId };
}

async function publishToMax(job, ctx) {
  const { pool, config, max } = ctx;
  if (!config.maxCrosspostEnabled || !max) return { skipped: 'max_disabled' };
  const listing = await loadListingForPublish(pool, job.listing_id);
  if (!listing) return { skipped: 'missing' };
  if (listing.max_message_id) return { skipped: 'already_published' };
  if (!['pending', 'published', 'failed'].includes(listing.status)) {
    return { skipped: `status_${listing.status}` };
  }
  if (listing.moderation_status !== 'approved') return { skipped: 'moderation_not_approved' };

  const media = await loadListingMedia(pool, config.mediaDirectory, listing.id);
  const tokens = [];
  for (const item of media) {
    const buffer = await fs.readFile(item.file_path);
    tokens.push(
      await max.upload(buffer, path.basename(item.original_name || 'photo.jpg'), item.mime_type)
    );
  }

  const listingUrl =
    vkWallPostUrl(config.vkGroupId, listing.vk_post_id) ||
    miniAppListingUrl(config.vkMiniAppUrl, listing.id);
  const text = buildMaxPostText({
    ...listing,
    category_label: listing.category_label || listing.category_code || '',
    vk_url: listingUrl,
  });
  const attachments = buildMaxAttachments({
    imageTokens: tokens,
    miniAppUrl: config.vkMiniAppUrl,
    sellerUrl: miniAppProfileUrl(config.vkMiniAppUrl, listing.user_id),
    listingUrl,
  });
  const published = await max.publish({
    chatId: config.maxPublishChatId,
    text,
    attachments,
    format: 'html',
  });
  if (!published.mid) throw new Error('MAX messages API returned no message ID');

  await pool.query(
    `UPDATE listings
     SET max_message_id = $2,
         status = CASE
           WHEN status IN ('pending', 'failed') AND vk_post_id IS NULL THEN 'published'
           ELSE status
         END,
         sync_status = CASE
           WHEN status IN ('pending', 'failed') AND vk_post_id IS NULL THEN 'published'
           ELSE sync_status
         END,
         published_at = COALESCE(published_at, NOW())
     WHERE id = $1`,
    [listing.id, published.mid]
  );
  await recordLog(pool, {
    sourceId: listing.id,
    targetPlatform: 'max',
    targetId: published.mid,
    status: 'success',
  });
  return { mid: published.mid };
}

async function updatePlatformPost(job, ctx) {
  const { pool, config, max, vk } = ctx;
  const listing = await loadListingForPublish(pool, job.listing_id);
  if (!listing) return { skipped: 'missing' };
  if (['deleting', 'hidden', 'blocked'].includes(listing.status)) {
    return { skipped: `status_${listing.status}` };
  }

  if (job.platform === 'max') {
    if (!listing.max_message_id) return { skipped: 'no_post' };
    if (!config.maxCrosspostEnabled || !max) {
      throw permanentFailure('MAX credentials are required to update the publication');
    }
    if (typeof max.edit !== 'function') {
      throw permanentFailure('MAX message editing is not supported');
    }
    const media = await loadListingMedia(pool, config.mediaDirectory, listing.id);
    const tokens = [];
    for (const item of media) {
      const buffer = await fs.readFile(item.file_path);
      tokens.push(
        await max.upload(buffer, path.basename(item.original_name || 'photo.jpg'), item.mime_type)
      );
    }
    const listingUrl =
      vkWallPostUrl(config.vkGroupId, listing.vk_post_id) ||
      miniAppListingUrl(config.vkMiniAppUrl, listing.id);
    const text = listing.is_sold
      ? buildMaxSoldText(listing)
      : buildMaxPostText({
          ...listing,
          category_label: listing.category_label || listing.category_code || '',
          vk_url: listingUrl,
        });
    const attachments = listing.is_sold
      ? tokens.filter(Boolean).map((token) => ({ type: 'image', payload: { token } }))
      : buildMaxAttachments({
          imageTokens: tokens,
          miniAppUrl: config.vkMiniAppUrl,
          sellerUrl: miniAppProfileUrl(config.vkMiniAppUrl, listing.user_id),
          listingUrl,
        });
    await max.edit({
      messageId: listing.max_message_id,
      chatId: config.maxPublishChatId,
      text,
      attachments,
      format: 'html',
    });
    await recordLog(pool, {
      sourceId: listing.id,
      targetPlatform: 'max',
      targetId: listing.max_message_id,
      status: 'success',
    });
    return { updated: listing.max_message_id };
  }

  if (job.platform === 'vk') {
    if (!listing.vk_post_id) return { skipped: 'no_post' };
    const token = await resolveVkPublishToken(ctx);
    if (!token || !config.vkGroupId) {
      throw permanentFailure('VK credentials are required to update the publication');
    }
    if (typeof vk.wallEdit !== 'function') {
      throw permanentFailure('VK wall editing is not supported');
    }
    const text = listing.is_sold ? buildVkSoldText(listing) : buildVkPostText(listing);
    await vk.wallEdit(
      { groupId: config.vkGroupId, postId: listing.vk_post_id, message: text },
      token
    );
    await recordLog(pool, {
      sourceId: listing.id,
      targetPlatform: 'vk',
      targetId: listing.vk_post_id,
      status: 'success',
    });
    return { updated: String(listing.vk_post_id) };
  }

  throw permanentFailure(`Unknown platform: ${job.platform}`);
}

async function deletePlatformPost(job, ctx) {
  const { pool, config, vk, max } = ctx;
  const listing = await loadListingForPublish(pool, job.listing_id);
  if (!listing) return { skipped: 'missing' };

  if (job.platform === 'vk') {
    if (!listing.vk_post_id) return { skipped: 'no_post' };
    const vkToken = await resolveVkPublishToken(ctx);
    if (!vkToken || !config.vkGroupId) {
      throw permanentFailure('VK credentials are required to delete the publication');
    }
    await vk.wallDelete(
      { groupId: config.vkGroupId, postId: listing.vk_post_id },
      vkToken,
      { verifyToken: config.vkGetByIdToken || config.vkAccessToken || vkToken }
    );
    await pool.query('UPDATE listings SET vk_post_id = NULL WHERE id = $1', [listing.id]);
    return { deleted: String(listing.vk_post_id) };
  }

  if (job.platform === 'max') {
    if (!listing.max_message_id) return { skipped: 'no_post' };
    if (!config.maxCrosspostEnabled || !max) {
      throw permanentFailure('MAX credentials are required to delete the publication');
    }
    await max.delete(listing.max_message_id);
    await pool.query('UPDATE listings SET max_message_id = NULL WHERE id = $1', [listing.id]);
    return { deleted: String(listing.max_message_id) };
  }

  throw permanentFailure(`Unknown platform: ${job.platform}`);
}

async function setPendingActionSyncState(pool, listingId) {
  await pool.query(
    "UPDATE listings SET sync_status = 'deleting' WHERE id = $1 AND status = 'deleting'",
    [listingId]
  );
  await pool.query(
    "UPDATE listings SET sync_status = 'hidden' WHERE id = $1 AND status IN ('hidden', 'blocked')",
    [listingId]
  );
}

async function afterComplete(job, ctx) {
  if (job.action === 'publish' || job.action === 'update') return;
  const { pool, config } = ctx;
  const stats = await pool.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status = 'done')::int AS done,
            COUNT(*) FILTER (WHERE status = 'failed')::int AS failed
     FROM publish_queue
     WHERE listing_id = $1 AND action = $2`,
    [job.listing_id, job.action]
  );
  const { total, done, failed } = stats.rows[0];
  const outcome = evaluateCompletion({ done, failed, total });

  if (outcome === 'failed') {
    await setPendingActionSyncState(pool, job.listing_id);
    return;
  }

  if (outcome !== 'complete') return;

  if (job.on_complete === 'remove') {
    const maxCrosspostEnabled = Boolean(config?.maxCrosspostEnabled);
    const deleted = await pool.query(
      `DELETE FROM listings l
       WHERE l.id = $1
         AND l.status = 'deleting'
         AND l.vk_post_id IS NULL
         AND (l.max_message_id IS NULL OR $2::boolean = FALSE)
         AND NOT EXISTS (
           SELECT 1 FROM publish_queue q
           WHERE q.listing_id = l.id AND q.action = 'delete' AND q.status <> 'done'
         )
       RETURNING l.id`,
      [job.listing_id, maxCrosspostEnabled]
    );
    if (!deleted.rows.length) {
      await setPendingActionSyncState(pool, job.listing_id);
    }
    return;
  }

  await pool.query(
    `UPDATE listings
     SET sync_status = CASE WHEN status = 'deleting' THEN 'deleting' ELSE 'hidden' END,
         status = CASE WHEN status IN ('blocked', 'deleting') THEN status ELSE 'hidden' END
     WHERE id = $1`,
    [job.listing_id]
  );
}

function retryDelay(job, config, error) {
  if (Number.isFinite(error?.retryAfterMs) && error.retryAfterMs > 0) {
    return Math.min(error.retryAfterMs, config.queue.retryMaxMs);
  }
  const attempt = Math.max(1, Number(job.attempts) || 1);
  return Math.min(config.queue.retryBaseMs * 2 ** (attempt - 1), config.queue.retryMaxMs);
}

async function failJob(job, error, ctx) {
  const { pool, config } = ctx;
  const isPublish = job.action === 'publish';
  const maxAttempts = isPublish ? config.queue.maxAttempts : config.queue.maxDeleteAttempts;
  const delay = retryDelay(job, config, error);
  const guidWindowExceeded =
    isPublish &&
    job.platform === 'vk' &&
    job.created_at &&
    Date.now() - new Date(job.created_at).getTime() + delay >= VK_GUID_TTL_MS;
  const permanent = !isRetryableVkError(error) || guidWindowExceeded;
  const terminal = permanent || Number(job.attempts) >= maxAttempts;
  const message = String(error?.message || error).slice(0, 2000);
  const errorText = `${job.platform}: ${message}`;
  const storedError = permanent ? `permanent: ${errorText}` : errorText;

  await pool.query(
    `UPDATE publish_queue
     SET status = $2, last_error = $3, updated_at = NOW(),
         next_retry_at = NOW() + ($4 * INTERVAL '1 millisecond')
     WHERE id = $1`,
    [job.id, terminal ? 'failed' : 'pending', storedError, delay]
  );

  await recordLog(pool, {
    sourceId: job.listing_id,
    targetPlatform: job.platform,
    status: 'error',
    error: `${job.action}: ${message}${permanent ? ' (permanent)' : ''}`,
  });

  if (job.action === 'delete' || job.action === 'hide') {
    await setPendingActionSyncState(pool, job.listing_id);
  }

  if (!terminal) return;

  if (permanent) {
    try {
      await pool.query(
        `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
         VALUES ('system', 'queue.permanent_failure', 'listing', $1, $2)`,
        [
          String(job.listing_id),
          JSON.stringify({
            platform: job.platform,
            action: job.action,
            error: message.slice(0, 500),
            guid_window_exceeded: Boolean(guidWindowExceeded),
          }),
        ]
      );
    } catch {
      // Audit logging must not break queue failure handling.
    }
  }

  if (isPublish && job.platform === 'vk') {
    await pool.query(
      `UPDATE listings
       SET publish_error = $2,
           status = CASE WHEN max_message_id IS NULL THEN 'failed' ELSE 'published' END,
           sync_status = CASE WHEN max_message_id IS NULL THEN sync_status ELSE 'published' END
       WHERE id = $1 AND vk_post_id IS NULL AND status IN ('pending', 'published', 'failed')`,
      [job.listing_id, message]
    );
  }

  if (job.action === 'delete' || job.action === 'hide') {
    const reason = `${job.platform}_${job.action}_failed`;
    await recordLog(pool, {
      sourceId: job.listing_id,
      targetPlatform: job.platform,
      status: 'error',
      error: `${reason}: ${message}${permanent ? ' (permanent)' : ''}`,
    });
  }
}

async function handleJob(job, ctx) {
  if (job.action === 'publish') {
    return job.platform === 'vk' ? publishToVk(job, ctx) : publishToMax(job, ctx);
  }
  if (job.action === 'update') {
    return updatePlatformPost(job, ctx);
  }
  if (job.action === 'delete' || job.action === 'hide') {
    return deletePlatformPost(job, ctx);
  }
  throw new Error(`Unknown queue action: ${job.action}`);
}

export async function processNextJob(ctx) {
  const { pool } = ctx;
  const window = await getPublicationWindow(pool);
  if (window.enabled) {
    const now = new Date();
    if (!isWithinPublicationWindow(now, window)) {
      const nextOpen = nextPublicationWindowOpen(now, window);
      await pool.query(
        `UPDATE publish_queue
         SET next_retry_at = $2, updated_at = NOW()
         WHERE id IN (
           SELECT id FROM publish_queue
           WHERE status = 'pending' AND action = 'publish' AND next_retry_at <= NOW()
           ORDER BY id
           LIMIT 50
         )`,
        [nextOpen.toISOString()]
      );
    }
  }
  const claimed = await pool.query(
    `WITH next AS (
       SELECT id FROM publish_queue
       WHERE status = 'pending' AND next_retry_at <= NOW()
       ORDER BY id
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE publish_queue q
     SET status = 'processing', attempts = q.attempts + 1, updated_at = NOW()
     FROM next
     WHERE q.id = next.id
     RETURNING q.*`
  );
  if (!claimed.rows.length) return false;
  const job = claimed.rows[0];

  try {
    await handleJob(job, ctx);
    await pool.query(
      "UPDATE publish_queue SET status = 'done', last_error = NULL, updated_at = NOW() WHERE id = $1",
      [job.id]
    );
    await afterComplete(job, ctx);
  } catch (error) {
    await failJob(job, error, ctx);
  }
  return true;
}

export async function processPublishQueue(ctx, { limit = 20 } = {}) {
  let processed = 0;
  while (processed < limit) {
    if (!(await processNextJob(ctx))) break;
    processed += 1;
  }
  return processed;
}

export async function cleanupPublishQueue(ctx) {
  const { pool, config } = ctx;
  const maxCrosspostEnabled = Boolean(config?.maxCrosspostEnabled);
  const actionConfig = { ...(config || {}), maxCrosspostEnabled };
  let reconciled = 0;
  let recovered = 0;

  await pool.query(
    `UPDATE publish_queue
     SET status = 'pending', updated_at = NOW()
     WHERE status = 'processing' AND updated_at < NOW() - INTERVAL '15 minutes'`
  );

  const failed = await pool.query(
    `SELECT q.id, q.listing_id, q.platform, q.action, q.last_error
     FROM publish_queue q
     JOIN listings l ON l.id = q.listing_id
     WHERE q.status = 'failed'
       AND q.action IN ('delete', 'hide')
       AND (l.sync_status IN ('deleting', 'hidden') OR l.status IN ('deleting', 'hidden', 'blocked'))
       AND ($1::boolean OR q.platform <> 'max')
       AND COALESCE(q.last_error, '') NOT LIKE 'permanent:%'
       AND q.updated_at < NOW() - INTERVAL '1 hour'
     LIMIT 50`,
    [maxCrosspostEnabled]
  );
  for (const row of failed.rows) {
    await recordLog(pool, {
      sourceId: row.listing_id,
      targetPlatform: row.platform,
      status: 'error',
      error: `cron_retry_${row.platform}_${row.action}_failed: ${row.last_error || 'unknown error'}`,
    });
    await pool.query(
      `UPDATE publish_queue q
       SET status = 'pending', attempts = 0, next_retry_at = NOW(), updated_at = NOW()
       WHERE q.id = $1
         AND NOT EXISTS (
           SELECT 1 FROM publish_queue other
           WHERE other.listing_id = q.listing_id
             AND other.platform = q.platform
             AND other.action = q.action
             AND other.status = 'pending'
         )`,
      [row.id]
    );
  }

  const missingPublish = await pool.query(
    `SELECT l.id
     FROM listings l
     WHERE l.status = 'pending'
       AND l.moderation_status = 'approved'
       AND l.vk_post_id IS NULL
       AND l.created_at < NOW() - INTERVAL '2 minutes'
       AND NOT EXISTS (
         SELECT 1 FROM publish_queue q
         WHERE q.listing_id = l.id AND q.action = 'publish' AND q.status <> 'done'
       )
     LIMIT 100`
  );
  for (const row of missingPublish.rows) {
    await enqueuePublishTasks(pool, row.id, actionConfig);
    reconciled += 1;
  }

  const hidden = await pool.query(
    `SELECT l.id, l.vk_post_id, l.max_message_id
     FROM listings l
     WHERE l.status = 'hidden'
       AND (l.vk_post_id IS NOT NULL OR ($1::boolean AND l.max_message_id IS NOT NULL))
       AND NOT EXISTS (
         SELECT 1 FROM publish_queue q
         WHERE q.listing_id = l.id
           AND q.action IN ('hide', 'delete')
           AND q.status <> 'done'
           AND ($1::boolean OR q.platform <> 'max')
       )
     LIMIT 100`,
    [maxCrosspostEnabled]
  );
  for (const row of hidden.rows) {
    await enqueueActionTasks(pool, row, 'hide', 'preserve', actionConfig);
    reconciled += 1;
  }

  const deleting = await pool.query(
    `SELECT l.id, l.vk_post_id, l.max_message_id
     FROM listings l
     WHERE l.status = 'deleting'
     ORDER BY l.id
     LIMIT 200`
  );
  const deletingIds = deleting.rows.map((row) => String(row.id));
  const tasksByListing = new Map();
  if (deletingIds.length) {
    const taskRows = await pool.query(
      `SELECT listing_id, platform, status
       FROM publish_queue
       WHERE listing_id = ANY($1::bigint[]) AND action = 'delete'`,
      [deletingIds]
    );
    for (const task of taskRows.rows) {
      const key = String(task.listing_id);
      const list = tasksByListing.get(key) || [];
      list.push(task);
      tasksByListing.set(key, list);
    }
  }

  for (const row of deleting.rows) {
    const tasks = (tasksByListing.get(String(row.id)) || []).filter(
      (task) => maxCrosspostEnabled || task.platform !== 'max'
    );
    const postsPresent =
      Boolean(row.vk_post_id) || (maxCrosspostEnabled && Boolean(row.max_message_id));
    const hasUnfinishedTask = tasks.some((task) => task.status !== 'done');

    if (postsPresent) {
      const hasActiveTask = tasks.some((task) =>
        ['pending', 'processing', 'failed'].includes(task.status)
      );
      if (!hasActiveTask) {
        await enqueueActionTasks(pool, row, 'delete', 'remove', actionConfig);
        reconciled += 1;
      }
      continue;
    }

    if (hasUnfinishedTask) continue;
    const removed = await pool.query(
      `DELETE FROM listings l
       WHERE l.id = $1
         AND l.status = 'deleting'
         AND l.vk_post_id IS NULL
         AND (l.max_message_id IS NULL OR $2::boolean = FALSE)
         AND NOT EXISTS (
           SELECT 1 FROM publish_queue q
           WHERE q.listing_id = l.id
             AND q.action = 'delete'
             AND q.status <> 'done'
             AND ($2::boolean OR q.platform <> 'max')
         )
       RETURNING l.id`,
      [row.id, maxCrosspostEnabled]
    );
    if (removed.rows.length) {
      recovered += 1;
      await recordLog(pool, {
        sourceId: row.id,
        targetPlatform: 'vk',
        status: 'error',
        error: 'cron_delete_recovered: all platform deletes finished, removing record',
      });
    }
  }

  await pool.query("DELETE FROM publish_queue WHERE status = 'done' AND updated_at < NOW() - INTERVAL '7 days'");

  return { recovered, retried: failed.rowCount, reconciled };
}

export async function queueStats(pool) {
  const result = await pool.query(
    `SELECT status, COUNT(*)::int AS count FROM publish_queue GROUP BY status`
  );
  const stats = { pending: 0, processing: 0, done: 0, failed: 0 };
  for (const row of result.rows) stats[row.status] = row.count;
  return stats;
}

export { backendMessages };

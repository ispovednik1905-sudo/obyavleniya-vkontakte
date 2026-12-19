import fs from 'node:fs/promises';
import path from 'node:path';
import { loadListingMedia } from './listing-media.js';
import { buildVkPostText, loadListingForPublish } from './publish.js';
import { buildMaxAttachments, buildMaxPostText, maxProfileUrl } from './max.js';
import { backendMessages } from './i18n/ru.js';

export const QUEUE_STATUS = {
  pending: 'pending',
  processing: 'processing',
  done: 'done',
  failed: 'failed',
};

export async function enqueuePublishTasks(db, listingId, config) {
  const platforms = ['vk'];
  if (config.maxCrosspostEnabled) platforms.push('max');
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
  if (listing.vk_post_id) platforms.push('vk');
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
  if (!config.vkAccessToken) throw new Error('VK_ACCESS_TOKEN is required for publication');
  if (!config.vkGroupId) throw new Error('VK_GROUP_ID is required for publication');

  const media = await loadListingMedia(pool, config.mediaDirectory, listing.id);
  const attachments = [];
  for (const item of media) {
    const buffer = await fs.readFile(item.file_path);
    const attachment = await vk.uploadWallPhoto(
      buffer,
      item.mime_type,
      path.basename(item.original_name || 'photo.jpg'),
      config.vkGroupId,
      config.vkAccessToken
    );
    attachments.push(attachment);
  }

  const text = buildVkPostText(listing);
  const published = await vk.wallPost(
    {
      groupId: config.vkGroupId,
      message: text,
      attachments,
      guid: `obyavlenie${listing.id}`,
    },
    config.vkAccessToken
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

  const text = buildMaxPostText({
    ...listing,
    category_label: listing.category_label || listing.category_code || '',
  });
  const attachments = buildMaxAttachments({
    imageTokens: tokens,
    miniAppUrl: config.vkMiniAppUrl,
    sellerUrl: maxProfileUrl(listing.user_id),
  });
  const published = await max.publish({
    chatId: config.maxPublishChatId,
    text,
    attachments,
    format: 'html',
  });
  if (!published.mid) throw new Error('MAX messages API returned no message ID');

  await pool.query('UPDATE listings SET max_message_id = $2 WHERE id = $1', [
    listing.id,
    published.mid,
  ]);
  await recordLog(pool, {
    sourceId: listing.id,
    targetPlatform: 'max',
    targetId: published.mid,
    status: 'success',
  });
  return { mid: published.mid };
}

async function deletePlatformPost(job, ctx) {
  const { pool, config, vk, max } = ctx;
  const listing = await loadListingForPublish(pool, job.listing_id);
  if (!listing) return { skipped: 'missing' };

  if (job.platform === 'vk') {
    if (!listing.vk_post_id) return { skipped: 'no_post' };
    if (!config.vkAccessToken || !config.vkGroupId) {
      throw new Error('VK credentials are required to delete the publication');
    }
    await vk.wallDelete(
      { groupId: config.vkGroupId, postId: listing.vk_post_id },
      config.vkAccessToken
    );
    await pool.query('UPDATE listings SET vk_post_id = NULL WHERE id = $1', [listing.id]);
    return { deleted: String(listing.vk_post_id) };
  }

  if (job.platform === 'max') {
    if (!listing.max_message_id) return { skipped: 'no_post' };
    if (!config.maxCrosspostEnabled || !max) {
      throw new Error('MAX credentials are required to delete the publication');
    }
    await max.delete(listing.max_message_id);
    await pool.query('UPDATE listings SET max_message_id = NULL WHERE id = $1', [listing.id]);
    return { deleted: String(listing.max_message_id) };
  }

  throw new Error(`Unknown platform: ${job.platform}`);
}

async function afterComplete(job, ctx) {
  if (job.action === 'publish') return;
  const { pool } = ctx;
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
    await pool.query("UPDATE listings SET sync_status = 'deleting' WHERE id = $1 AND status = 'deleting'", [
      job.listing_id,
    ]);
    await pool.query("UPDATE listings SET sync_status = 'hidden' WHERE id = $1 AND status = 'hidden'", [
      job.listing_id,
    ]);
    return;
  }

  if (outcome !== 'complete') return;

  if (job.on_complete === 'remove') {
    await pool.query('DELETE FROM listings WHERE id = $1', [job.listing_id]);
    return;
  }

  await pool.query("UPDATE listings SET status = 'hidden', sync_status = 'hidden' WHERE id = $1", [
    job.listing_id,
  ]);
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
  const terminal = Number(job.attempts) >= maxAttempts;
  const delay = retryDelay(job, config, error);
  const message = String(error?.message || error).slice(0, 2000);

  await pool.query(
    `UPDATE publish_queue
     SET status = $2, last_error = $3, updated_at = NOW(),
         next_retry_at = NOW() + ($4 * INTERVAL '1 millisecond')
     WHERE id = $1`,
    [job.id, terminal ? 'failed' : 'pending', `${job.platform}: ${message}`, delay]
  );

  await recordLog(pool, {
    sourceId: job.listing_id,
    targetPlatform: job.platform,
    status: 'error',
    error: `${job.action}: ${message}`,
  });

  if (!terminal) return;

  if (isPublish && job.platform === 'vk') {
    await pool.query(
      `UPDATE listings SET status = 'failed', publish_error = $2
       WHERE id = $1 AND vk_post_id IS NULL AND status IN ('pending', 'published')`,
      [job.listing_id, message]
    );
  }

  if (job.action === 'delete' || job.action === 'hide') {
    const reason = `${job.platform}_${job.action}_failed`;
    await recordLog(pool, {
      sourceId: job.listing_id,
      targetPlatform: job.platform,
      status: 'error',
      error: `${reason}: ${message}`,
    });
    await pool.query("UPDATE listings SET sync_status = 'deleting' WHERE id = $1 AND status = 'deleting'", [
      job.listing_id,
    ]);
    await pool.query("UPDATE listings SET sync_status = 'hidden' WHERE id = $1 AND status = 'hidden'", [
      job.listing_id,
    ]);
  }
}

async function handleJob(job, ctx) {
  if (job.action === 'publish') {
    return job.platform === 'vk' ? publishToVk(job, ctx) : publishToMax(job, ctx);
  }
  if (job.action === 'delete' || job.action === 'hide') {
    return deletePlatformPost(job, ctx);
  }
  throw new Error(`Unknown queue action: ${job.action}`);
}

export async function processNextJob(ctx) {
  const { pool } = ctx;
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
  const { pool } = ctx;

  await pool.query(
    `UPDATE publish_queue
     SET status = 'pending', updated_at = NOW()
     WHERE status = 'processing' AND updated_at < NOW() - INTERVAL '15 minutes'`
  );

  const orphaned = await pool.query(
    `SELECT l.id FROM listings l
     WHERE l.sync_status = 'deleting'
       AND NOT EXISTS (
         SELECT 1 FROM publish_queue q
         WHERE q.listing_id = l.id AND q.action = 'delete' AND q.status <> 'done'
       )`
  );
  for (const row of orphaned.rows) {
    await recordLog(pool, {
      sourceId: row.id,
      targetPlatform: 'vk',
      status: 'error',
      error: 'cron_delete_recovered: all platform deletes finished, removing record',
    });
    await pool.query('DELETE FROM listings WHERE id = $1', [row.id]);
  }

  const failed = await pool.query(
    `SELECT q.id, q.listing_id, q.platform, q.action, q.last_error
     FROM publish_queue q
     JOIN listings l ON l.id = q.listing_id
     WHERE q.status = 'failed'
       AND q.action IN ('delete', 'hide')
       AND l.sync_status IN ('deleting', 'hidden')
       AND q.updated_at < NOW() - INTERVAL '1 hour'
     LIMIT 50`
  );
  for (const row of failed.rows) {
    await recordLog(pool, {
      sourceId: row.listing_id,
      targetPlatform: row.platform,
      status: 'error',
      error: `cron_retry_${row.platform}_${row.action}_failed: ${row.last_error || 'unknown error'}`,
    });
    await pool.query(
      `UPDATE publish_queue
       SET status = 'pending', attempts = 0, next_retry_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [row.id]
    );
  }

  await pool.query("DELETE FROM publish_queue WHERE status = 'done' AND updated_at < NOW() - INTERVAL '7 days'");

  return { recovered: orphaned.rowCount, retried: failed.rowCount };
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

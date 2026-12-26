import { appErrors, isAppError } from '../errors.js';
import { consumeListingQuota, consumeUploadQuota, releaseUploadQuota } from '../quotas.js';
import { evaluateListingModeration } from '../moderation.js';
import { normalizePhone } from '../phone.js';
import { LISTING_SELECT, mapListingRow } from '../listing-view.js';
import { createMediaSigner } from '../media-url.js';
import { enqueueActionTasks, enqueuePublishTasks, enqueueUpdateTasks } from '../publish-queue.js';
import {
  getEffectiveAutoModerationEnabled,
  getPublicationWindow,
  withRuntimeConfig,
} from '../settings.js';
import { expectedPublicationAt } from '../publication-window.js';
import { createListingBodySchema } from '../schemas.js';

const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function idParamsSchema() {
  return {
    type: 'object',
    properties: { id: { type: 'string', pattern: '^\\d{1,18}$' } },
    required: ['id'],
  };
}

export function registerListingRoutes(app, ctx) {
  const { pool, config, auth, storage } = ctx;
  const signMedia = createMediaSigner(config);

  async function requireVkUser(request) {
    const info = await auth.requireUser(request);
    if (!(await auth.requireGroupMembership(request, info.vkUser))) {
      throw appErrors.groupMembershipRequired();
    }
    request.authInfo = info;
    request.platform = 'vk';
    request.userId = info.vkUser.id;
    return info;
  }

  function rateLimit(max) {
    return {
      max,
      timeWindow: '1 minute',
      hook: 'preHandler',
      keyGenerator: (request) => `${request.platform || 'anon'}:${request.userId || request.ip}`,
    };
  }

  app.post(
    '/api/listings',
    {
      preValidation: requireVkUser,
      config: { rateLimit: rateLimit(config.quotas.listingsPerMinute) },
      schema: {
        body: createListingBodySchema,
        response: {
          202: {
            type: 'object',
            properties: {
              id: { type: 'integer' },
              status: { type: 'string' },
              moderation_status: { type: 'string' },
            },
            required: ['id', 'status'],
          },
          200: {
            type: 'object',
            properties: {
              id: { type: 'integer' },
              status: { type: 'string' },
              moderation_status: { type: 'string' },
            },
            required: ['id', 'status'],
          },
        },
      },
    },
    async (request, reply) => {
      const { vkUser } = request.authInfo;
      const body = request.body;
      const title = String(body.title).trim();
      const description = String(body.description).trim();
      if (!title || !description) {
        throw appErrors.validationField('listing', 'Title and description are required');
      }
      if (body.phoneConsent !== true) {
        throw appErrors.validationField('phone_consent', 'Phone publishing consent is required');
      }
      if (body.privacyVersion !== config.privacyVersion) {
        throw appErrors.validationField('privacy_version', 'Privacy policy version mismatch');
      }
      const phone = String(body.phone).trim();
      const phoneNormalized = normalizePhone(phone);
      if (!phoneNormalized) throw appErrors.validationField('phone', 'Invalid phone number');

      const categoryResult = await pool.query(
        'SELECT * FROM categories WHERE code = $1 AND enabled = TRUE',
        [body.categoryCode]
      );
      const category = categoryResult.rows[0];
      if (!category || category.parent_code) throw appErrors.categoryNotFound();

      let subcategory = null;
      if (body.subcategoryCode) {
        const subResult = await pool.query(
          'SELECT * FROM categories WHERE code = $1 AND enabled = TRUE AND parent_code = $2',
          [body.subcategoryCode, category.code]
        );
        subcategory = subResult.rows[0] || null;
        if (!subcategory) throw appErrors.validationField('category', 'Unknown subcategory');
      }

      const runtimeConfig = await withRuntimeConfig(pool, config);
      const autoModerationEnabled = await getEffectiveAutoModerationEnabled(pool, config);
      const existing = await pool.query(
        `SELECT id, status, moderation_status, category_code, vk_post_id FROM listings
         WHERE user_id = $1 AND client_request_id = $2`,
        [vkUser.id, body.clientRequestId]
      );
      if (existing.rows.length) {
        const row = existing.rows[0];
        const retryable =
          (row.status === 'pending' || row.status === 'failed') &&
          !row.vk_post_id &&
          !['rejected', 'hidden'].includes(row.moderation_status);
        if (retryable && row.moderation_status === 'approved') {
          if (row.status === 'failed') {
            const reset = await pool.query(
              `UPDATE listings SET status = 'pending', publish_error = NULL
               WHERE id = $1 AND status = 'failed' RETURNING status`,
              [row.id]
            );
            if (reset.rows.length) row.status = 'pending';
          }
          await enqueuePublishTasks(pool, row.id, runtimeConfig);
        }
        return reply.code(200).send({
          id: Number(row.id),
          status: row.status,
          moderation_status: row.moderation_status,
        });
      }

      const imageAssetIds = Array.isArray(body.imageAssetIds) ? body.imageAssetIds : [];
      if (imageAssetIds.some((id) => !UUID_PATTERN.test(id))) {
        throw appErrors.validationField('images', 'Invalid image asset id');
      }

      const moderation = await evaluateListingModeration(pool, {
        title,
        description,
        category_code: category.code,
        phone_normalized: phoneNormalized,
      });

      if (moderation.decision === 'reject') {
        await pool.query(
          `INSERT INTO listings
             (user_id, title, description, price, phone, phone_normalized, category_code, subcategory_code,
              client_request_id, status, moderation_status, moderation_reason, age_rating,
              phone_consent_at, phone_consent_version, platform)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'blocked', 'rejected', $10, $11, NOW(), $12, 'vk')`,
          [
            vkUser.id,
            title,
            description,
            body.price ?? null,
            phone,
            phoneNormalized,
            category.code,
            subcategory?.code || null,
            body.clientRequestId,
            moderation.reason,
            category.age_rating,
            config.privacyVersion,
          ]
        );
        throw appErrors.listingRejected(moderation.reason);
      }

      const moderationStatus = autoModerationEnabled
        ? 'approved'
        : moderation.decision === 'review' || category.moderation_mode === 'strict'
          ? 'pending'
          : 'approved';

      const client = await pool.connect();
      let listingId;
      try {
        await client.query('BEGIN');
        await consumeListingQuota(client, vkUser.id, config.quotas.listingsPerDay);

        const inserted = await client.query(
          `INSERT INTO listings
             (user_id, title, description, price, phone, phone_normalized, category_code, subcategory_code,
              client_request_id, status, moderation_status, moderation_reason, age_rating,
              phone_consent_at, phone_consent_version, platform)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', $10, $11, $12, NOW(), $13, 'vk')
           RETURNING id, status`,
          [
            vkUser.id,
            title,
            description,
            body.price ?? null,
            phone,
            phoneNormalized,
            category.code,
            subcategory?.code || null,
            body.clientRequestId,
            moderationStatus,
            moderation.decision === 'review' ? moderation.reason : null,
            category.age_rating,
            config.privacyVersion,
          ]
        );
        listingId = inserted.rows[0].id;

        if (imageAssetIds.length) {
          const assets = await client.query(
            'SELECT id FROM media_assets WHERE user_id = $1 AND id = ANY($2::uuid[])',
            [vkUser.id, imageAssetIds]
          );
          if (assets.rows.length !== imageAssetIds.length) {
            throw appErrors.validationField('images', 'Images do not belong to this user');
          }
          for (const [position, assetId] of imageAssetIds.entries()) {
            await client.query(
              'INSERT INTO listing_media (listing_id, asset_id, position) VALUES ($1, $2, $3)',
              [listingId, assetId, position]
            );
          }
        }
        if (moderationStatus === 'approved') {
          await enqueuePublishTasks(client, listingId, runtimeConfig);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error?.code === '23505' && String(error.constraint || '').includes('client_request')) {
          const duplicate = await pool.query(
            'SELECT id, status, moderation_status FROM listings WHERE user_id = $1 AND client_request_id = $2',
            [vkUser.id, body.clientRequestId]
          );
          if (duplicate.rows.length) {
            return reply.code(200).send({
              id: Number(duplicate.rows[0].id),
              status: duplicate.rows[0].status,
              moderation_status: duplicate.rows[0].moderation_status,
            });
          }
        }
        throw error;
      } finally {
        client.release();
      }

      return reply.code(202).send({
        id: Number(listingId),
        status: 'pending',
        moderation_status: moderationStatus,
      });
    }
  );

  app.post(
    '/api/upload',
    {
      preValidation: requireVkUser,
      config: { rateLimit: rateLimit(config.quotas.uploadsPerMinute) },
    },
    async (request) => {
      const { vkUser } = request.authInfo;
      await consumeUploadQuota(pool, vkUser.id, config.quotas.uploadsPerDay);

      let processed = null;
      try {
        const part = await request.file();
        if (!part) throw appErrors.validationField('file', 'File is required');
        processed = await storage.processImage(part.file);
        await pool.query(
          `INSERT INTO media_assets (id, user_id, file_path, mime_type, original_name, width, height, bytes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            processed.id,
            vkUser.id,
            processed.filePath,
            processed.mimeType,
            String(part.filename || 'photo').slice(0, 255),
            processed.width,
            processed.height,
            processed.bytes,
          ]
        );
        return { assetId: processed.id, width: processed.width, height: processed.height };
      } catch (error) {
        await releaseUploadQuota(pool, vkUser.id).catch(() => {});
        if (processed?.filePath) await storage.removeFile(processed.filePath).catch(() => {});
        if (isAppError(error)) throw error;
        if (error?.code === 'FST_REQ_FILE_TOO_LARGE' || error?.code === 'FST_FILES_LIMIT') {
          throw appErrors.mediaSize();
        }
        throw error;
      }
    }
  );

  app.patch(
    '/api/listings/:id/sold',
    {
      preValidation: requireVkUser,
      schema: { params: idParamsSchema() },
    },
    async (request, reply) => {
      const { vkUser } = request.authInfo;
      const isSold = request.body?.isSold === undefined ? true : request.body.isSold;
      if (typeof isSold !== 'boolean') {
        throw appErrors.validationField('sold', 'isSold must be a boolean');
      }
      const runtimeConfig = await withRuntimeConfig(pool, config);
      const client = await pool.connect();
      let listingId;
      try {
        await client.query('BEGIN');
        const existing = await client.query(
          `SELECT id, user_id, status, vk_post_id, max_message_id
           FROM listings WHERE id = $1 FOR UPDATE`,
          [request.params.id]
        );
        const listing = existing.rows[0];
        if (!listing) throw appErrors.listingNotFound();
        if (String(listing.user_id) !== String(vkUser.id) && !auth.isAdminToken(request)) {
          throw appErrors.listingForbidden();
        }
        await client.query('UPDATE listings SET is_sold = $2 WHERE id = $1', [
          listing.id,
          isSold,
        ]);
        if (!['deleting', 'hidden', 'blocked'].includes(listing.status)) {
          await enqueueUpdateTasks(
            client,
            { id: listing.id, vk_post_id: listing.vk_post_id, max_message_id: listing.max_message_id },
            runtimeConfig
          );
        }
        await client.query('COMMIT');
        listingId = listing.id;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      const row = await pool.query(`${LISTING_SELECT} WHERE l.id = $1`, [listingId]);
      return reply
        .code(202)
        .send({ listing: mapListingRow(row.rows[0], { signedMedia: signMedia }) });
    }
  );

  app.get(
    '/api/listings/:id/status',
    {
      preValidation: requireVkUser,
      schema: { params: idParamsSchema() },
    },
    async (request) => {
      const { vkUser } = request.authInfo;
      const result = await pool.query(
        `SELECT id, status, sync_status, moderation_status, moderation_reason, vk_post_id, max_message_id
         FROM listings WHERE id = $1 AND user_id = $2`,
        [request.params.id, vkUser.id]
      );
      if (!result.rows.length) throw appErrors.listingNotFound();
      const row = result.rows[0];
      const window = await getPublicationWindow(pool);
      const scheduled = expectedPublicationAt(
        {
          ...row,
          max_message_id: row.vk_post_id || row.max_message_id,
          scheduled_publish_at: null,
        },
        new Date(),
        window
      );
      return {
        id: Number(row.id),
        status: row.status,
        sync_status: row.sync_status,
        moderation_status: row.moderation_status,
        moderation_reason: row.moderation_reason || null,
        published: Boolean(row.vk_post_id),
        max_published: Boolean(row.max_message_id),
        scheduled_publish_at: scheduled ? scheduled.toISOString() : null,
      };
    }
  );

  app.post(
    '/api/listings/:id/hide',
    {
      preValidation: requireVkUser,
      schema: { params: idParamsSchema() },
    },
    async (request, reply) => {
      const { vkUser } = request.authInfo;
      const runtimeConfig = await withRuntimeConfig(pool, config);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query(
          `SELECT id, user_id, status, vk_post_id, max_message_id
           FROM listings WHERE id = $1 FOR UPDATE`,
          [request.params.id]
        );
        const listing = result.rows[0];
        if (!listing) throw appErrors.listingNotFound();
        if (listing.user_id !== vkUser.id && !auth.isAdminToken(request)) {
          throw appErrors.listingForbidden();
        }
        if (listing.status === 'hidden' || listing.status === 'deleting') {
          await client.query('ROLLBACK');
          return reply.code(200).send({ ok: true, status: listing.status });
        }

        await client.query(
          `UPDATE listings
           SET status = 'hidden', sync_status = 'hidden', moderation_status = 'hidden'
           WHERE id = $1`,
          [listing.id]
        );
        const platforms = await enqueueActionTasks(client, listing, 'hide', 'preserve', runtimeConfig);
        if (!platforms.length) {
          await client.query("UPDATE listings SET sync_status = 'hidden' WHERE id = $1", [
            listing.id,
          ]);
        }
        await client.query('COMMIT');
        return reply.code(202).send({ ok: true, status: 'hidden', pending_tasks: platforms.length });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
  );

  app.delete(
    '/api/listings/:id',
    {
      preValidation: requireVkUser,
      schema: { params: idParamsSchema() },
    },
    async (request, reply) => {
      const { vkUser } = request.authInfo;
      const runtimeConfig = await withRuntimeConfig(pool, config);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query(
          `SELECT id, user_id, status, sync_status, vk_post_id, max_message_id
           FROM listings WHERE id = $1 FOR UPDATE`,
          [request.params.id]
        );
        const listing = result.rows[0];
        if (!listing) throw appErrors.listingNotFound();
        if (listing.user_id !== vkUser.id && !auth.isAdminToken(request)) {
          throw appErrors.listingForbidden();
        }
        if (listing.status === 'deleting') {
          await client.query('ROLLBACK');
          return reply.code(202).send({ ok: true, status: 'deleting' });
        }

        const platforms = await enqueueActionTasks(client, listing, 'delete', 'remove', runtimeConfig);
        if (!platforms.length) {
          await client.query('DELETE FROM listings WHERE id = $1', [listing.id]);
          await client.query('COMMIT');
          return reply.code(204).send();
        }

        await client.query(
          "UPDATE listings SET status = 'deleting', sync_status = 'deleting' WHERE id = $1",
          [listing.id]
        );
        await client.query('COMMIT');
        return reply
          .code(202)
          .send({ ok: true, status: 'deleting', pending_tasks: platforms.length });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
  );
}
import { appErrors } from '../errors.js';
import { LISTING_SELECT, mapListingDetail } from '../listing-view.js';
import { createMediaSigner } from '../media-url.js';
import { enqueueActionTasks, enqueuePublishTasks } from '../publish-queue.js';
import { withRuntimeConfig } from '../settings.js';
import { moderationReasonSchema } from '../schemas.js';

export function registerModerationRoutes(app, ctx) {
  const { pool, config, auth } = ctx;
  const signMedia = createMediaSigner(config);

  async function moderator(request) {
    return auth.requireRole(request, ['admin', 'moderator']);
  }

  async function logAction(authInfo, action, listingId, payload = {}) {
    await pool
      .query(
        `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
         VALUES ($1, $2, 'listing', $3, $4)`,
        [authInfo.vkUserId || 'admin-token', action, String(listingId), JSON.stringify(payload)]
      )
      .catch(() => {});
  }

  app.get('/api/moderation/queue', async (request) => {
    await moderator(request);
    const result = await pool.query(
      `${LISTING_SELECT}
       WHERE l.moderation_status = 'pending'
       ORDER BY l.created_at
       LIMIT 100`
    );
    return { listings: result.rows.map((row) => mapListingDetail(row, { signedMedia: signMedia })) };
  });

  app.post(
    '/api/moderation/:id/approve',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', pattern: '^\\d{1,18}$' } },
          required: ['id'],
        },
      },
    },
    async (request, reply) => {
      const authInfo = await moderator(request);
      const runtimeConfig = await withRuntimeConfig(pool, config);
      const client = await pool.connect();
      let publishQueued = false;
      let listingId;
      try {
        await client.query('BEGIN');
        const listingResult = await client.query(
          'SELECT id, status, vk_post_id FROM listings WHERE id = $1 FOR UPDATE',
          [request.params.id]
        );
        const listing = listingResult.rows[0];
        if (!listing) throw appErrors.listingNotFound();
        listingId = listing.id;

        await client.query(
          `UPDATE listings
           SET moderation_status = 'approved', moderation_reason = NULL,
               moderated_by = $2, moderated_at = NOW()
           WHERE id = $1`,
          [listing.id, authInfo.vkUserId || 'admin-token']
        );

        if (['pending', 'failed'].includes(listing.status) && !listing.vk_post_id) {
          if (listing.status === 'failed') {
            await client.query(
              "UPDATE listings SET status = 'pending', publish_error = NULL WHERE id = $1 AND status = 'failed'",
              [listing.id]
            );
          }
          await enqueuePublishTasks(client, listing.id, runtimeConfig);
          publishQueued = true;
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }

      await logAction(authInfo, 'listing.approved', listingId, { publishQueued });
      return reply.code(202).send({ ok: true, publish_queued: publishQueued });
    }
  );

  app.post(
    '/api/moderation/:id/reject',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', pattern: '^\\d{1,18}$' } },
          required: ['id'],
        },
        body: moderationReasonSchema,
      },
    },
    async (request, reply) => {
      const authInfo = await moderator(request);
      const runtimeConfig = await withRuntimeConfig(pool, config);
      const client = await pool.connect();
      let listing;
      try {
        await client.query('BEGIN');
        const existing = await client.query(
          'SELECT id, status, vk_post_id, max_message_id FROM listings WHERE id = $1 FOR UPDATE',
          [request.params.id]
        );
        listing = existing.rows[0];
        if (!listing) throw appErrors.listingNotFound();

        const result = await client.query(
          `UPDATE listings
           SET moderation_status = 'rejected', moderation_reason = $2, status = 'blocked',
               sync_status = 'hidden', moderated_by = $3, moderated_at = NOW()
           WHERE id = $1
           RETURNING id, status, vk_post_id, max_message_id`,
          [request.params.id, request.body?.reason || 'manual_reject', authInfo.vkUserId || 'admin-token']
        );
        listing = result.rows[0];
        if (listing.vk_post_id || listing.max_message_id) {
          await enqueueActionTasks(client, listing, 'hide', 'preserve', runtimeConfig);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }

      await logAction(authInfo, 'listing.rejected', listing.id, {
        reason: request.body?.reason || null,
      });
      return reply.code(202).send({ ok: true });
    }
  );

  app.post(
    '/api/moderation/:id/hide',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', pattern: '^\\d{1,18}$' } },
          required: ['id'],
        },
      },
    },
    async (request, reply) => {
      const authInfo = await moderator(request);
      const runtimeConfig = await withRuntimeConfig(pool, config);
      const client = await pool.connect();
      let listing;
      try {
        await client.query('BEGIN');
        const existing = await client.query(
          'SELECT id, status, vk_post_id, max_message_id FROM listings WHERE id = $1 FOR UPDATE',
          [request.params.id]
        );
        listing = existing.rows[0];
        if (!listing) throw appErrors.listingNotFound();

        const result = await client.query(
          `UPDATE listings
           SET moderation_status = 'hidden', status = 'hidden', sync_status = 'hidden',
               moderated_by = $2, moderated_at = NOW()
           WHERE id = $1
           RETURNING id, status, vk_post_id, max_message_id`,
          [request.params.id, authInfo.vkUserId || 'admin-token']
        );
        listing = result.rows[0];
        if (listing.vk_post_id || listing.max_message_id) {
          await enqueueActionTasks(client, listing, 'hide', 'preserve', runtimeConfig);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }

      await logAction(authInfo, 'listing.hidden', listing.id);
      return reply.code(202).send({ ok: true });
    }
  );
}

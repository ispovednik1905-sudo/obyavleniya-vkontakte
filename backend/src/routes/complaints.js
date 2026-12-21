import { appErrors } from '../errors.js';
import { backendMessages } from '../i18n/ru.js';
import { complaintBodySchema } from '../schemas.js';

export function registerComplaintRoutes(app, ctx) {
  const { pool, config, auth, vk } = ctx;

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

  app.post(
    '/api/complaints',
    {
      preValidation: requireVkUser,
      config: {
        rateLimit: {
          max: config.quotas.complaintsPerMinute,
          timeWindow: '1 minute',
          hook: 'preHandler',
          keyGenerator: (request) => `${request.platform || 'anon'}:${request.userId || request.ip}`,
        },
      },
      schema: { body: complaintBodySchema },
    },
    async (request, reply) => {
      const { vkUser } = request.authInfo;
      const { listingId, reason } = request.body;

      const listingResult = await pool.query(
        `SELECT id, title FROM listings
         WHERE id = $1 AND status = 'published' AND moderation_status = 'approved'`,
        [listingId]
      );
      if (!listingResult.rows.length) throw appErrors.complaintNotFound();
      const listing = listingResult.rows[0];

      const inserted = await pool.query(
        `INSERT INTO complaints (listing_id, reporter_platform, reporter_id, reason)
         VALUES ($1, 'vk', $2, $3)
         ON CONFLICT (listing_id, reporter_platform, reporter_id) DO NOTHING
         RETURNING id`,
        [listingId, vkUser.id, reason]
      );

      const countResult = await pool.query(
        'SELECT COUNT(*)::int AS count FROM complaints WHERE listing_id = $1',
        [listingId]
      );
      const count = countResult.rows[0]?.count || 0;
      const thresholdReached = count >= config.complaintReviewThreshold;
      if (thresholdReached) {
        await pool.query(
          `UPDATE listings
           SET moderation_status = CASE WHEN moderation_status = 'approved' THEN 'pending' ELSE moderation_status END,
               moderation_reason = COALESCE(moderation_reason, 'complaints_threshold')
           WHERE id = $1`,
          [listingId]
        );
      }

      if (inserted.rows.length && vk && typeof vk.messagesSend === 'function' && config.vkAccessToken) {
        try {
          const admins = await pool.query(
            "SELECT max_user_id FROM admin_users WHERE role = 'admin' ORDER BY created_at"
          );
          const reporterName = [vkUser.first_name, vkUser.last_name].filter(Boolean).join(' ').trim();
          const message = backendMessages.adminNotifications.complaint({
            listingId: listing.id,
            title: listing.title,
            reporterId: vkUser.id,
            reporterName: reporterName || vkUser.username || '',
            reason,
            count,
            thresholdReached,
          });
          for (const admin of admins.rows) {
            try {
              await vk.messagesSend({ userId: admin.max_user_id, message }, config.vkAccessToken);
            } catch (error) {
              request.log?.warn?.(
                { err: error, adminId: admin.max_user_id },
                'complaint admin notification failed'
              );
            }
          }
        } catch (error) {
          request.log?.warn?.({ err: error }, 'complaint admin notification failed');
        }
      }

      return reply.code(inserted.rows.length ? 201 : 200).send({
        ok: true,
        duplicate: inserted.rows.length === 0,
        complaints: count,
      });
    }
  );
}
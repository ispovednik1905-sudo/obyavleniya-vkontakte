import { appErrors } from '../errors.js';
import { invalidateCategoriesCache } from './public.js';
import { queueStats } from '../publish-queue.js';
import { getVkApiUsageMonth } from '../vk-usage.js';
import {
  adminSettingsPatchSchema,
  adminUserBodySchema,
  categoryBodySchema,
  categoryPatchSchema,
  moderationRuleBodySchema,
  moderationRulePatchSchema,
} from '../schemas.js';
import {
  getAdminSettings,
  getEffectiveMaxSettings,
  SETTING_KEYS,
  setPublicationWindow,
  writeSecretSetting,
  writeSetting,
} from '../settings.js';
import { isValidTimeZone } from '../publication-window.js';

function categoryResponse(row) {
  return {
    code: row.code,
    label: row.label,
    parentCode: row.parent_code,
    sort: row.sort,
    enabled: row.enabled,
    moderationMode: row.moderation_mode,
    ageRating: row.age_rating,
    updatedAt: row.updated_at,
  };
}

function moderationRuleResponse(row) {
  return {
    id: Number(row.id),
    code: row.code,
    kind: row.kind,
    value: row.value,
    action: row.action,
    enabled: row.enabled,
    version: row.version,
    updatedAt: row.updated_at,
  };
}

export function registerAdminRoutes(app, ctx) {
  const { pool, auth } = ctx;

  async function admin(request) {
    return auth.requireRole(request, ['admin']);
  }

  async function logAction(authInfo, action, entity, entityId, payload = {}) {
    await pool
      .query(
        `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
         VALUES ($1, $2, $3, $4, $5)`,
        [authInfo.vkUserId || 'admin-token', action, entity, entityId || null, JSON.stringify(payload)]
      )
      .catch(() => {});
  }

  app.get('/api/admin/me', async (request) => {
    const info = await auth.currentRole(request);
    if (!info) throw appErrors.authInvalid();
    return info;
  });

  app.get('/api/admin/stats', async (request) => {
    await admin(request);
    const [listings, complaints, queue, vkApiCallsMonth, settings] = await Promise.all([
      pool.query(
        `SELECT status, COUNT(*)::int AS count FROM listings GROUP BY status`
      ),
      pool.query('SELECT COUNT(*)::int AS count FROM complaints'),
      queueStats(pool),
      getVkApiUsageMonth(pool),
      getAdminSettings(pool, ctx.config),
    ]);
    const byStatus = {};
    for (const row of listings.rows) byStatus[row.status] = row.count;
    return {
      listings: byStatus,
      complaints: complaints.rows[0]?.count || 0,
      queue,
      vkApiCallsMonth,
      vkApiMonthlyLimit: ctx.config.vkApiMonthlyLimit,
      maxCrosspostEnabled: settings.maxCrosspost.enabled,
      maxCrosspostConfigured: settings.maxCrosspost.configured,
      autoModerationEnabled: settings.autoModeration.enabled,
    };
  });

  app.get('/api/admin/settings', async (request) => {
    await admin(request);
    return getAdminSettings(pool, ctx.config);
  });

  app.get('/api/admin/vk-id/status', async (request) => {
    await admin(request);
    return ctx.vkId.getStatus();
  });

  app.post('/api/admin/vk-id/start', async (request) => {
    const authInfo = await admin(request);
    const initiatedBy = authInfo.vkUserId || (authInfo.via === 'token' ? 'admin-token' : '');
    const result = await ctx.vkId.startAuth({ initiatedBy });
    await logAction(authInfo, 'vk_id.oauth_started', 'vk_id', '1', { initiatedBy });
    return result;
  });

  app.post('/api/admin/vk-id/disconnect', async (request) => {
    const authInfo = await admin(request);
    await ctx.vkId.disconnect();
    await logAction(authInfo, 'vk_id.disconnected', 'vk_id', '1');
    return ctx.vkId.getStatus();
  });

  app.patch(
    '/api/admin/settings',
    { schema: { body: adminSettingsPatchSchema } },
    async (request) => {
      const authInfo = await admin(request);
      const body = request.body;
      const audit = {};
      if (body.maxBotToken !== undefined) {
        const token = String(body.maxBotToken).trim();
        if (token.length >= 10) {
          await writeSecretSetting(pool, SETTING_KEYS.maxBotToken, token, ctx.config);
          audit.maxBotToken = 'updated';
        }
      }
      if (body.maxPublishChatId !== undefined) {
        const chatId = String(body.maxPublishChatId).trim();
        if (chatId) {
          if (!/^-?\d{1,30}$/.test(chatId)) {
            throw appErrors.validationField(
              'max_chat',
              'MAX chat ID must be a numeric value'
            );
          }
          await writeSetting(pool, SETTING_KEYS.maxPublishChatId, chatId);
          audit.maxPublishChatId = chatId;
        }
      }
      if (body.maxCrosspostEnabled !== undefined) {
        if (body.maxCrosspostEnabled) {
          const effective = await getEffectiveMaxSettings(pool, ctx.config);
          if (!effective.configured) {
            throw appErrors.validationField(
              'max_crosspost',
              'MAX bot token and chat ID are required to enable MAX crosspost'
            );
          }
        }
        await writeSetting(pool, SETTING_KEYS.maxCrosspostEnabled, body.maxCrosspostEnabled);
        audit.maxCrosspostEnabled = body.maxCrosspostEnabled;
      }
      if (body.autoModerationEnabled !== undefined) {
        await writeSetting(
          pool,
          SETTING_KEYS.autoModerationEnabled,
          body.autoModerationEnabled
        );
        audit.autoModerationEnabled = body.autoModerationEnabled;
      }
      if (body.publicationWindow !== undefined) {
        if (!isValidTimeZone(body.publicationWindow.timezone)) {
          throw appErrors.validationField('timezone', 'Invalid timezone');
        }
        audit.publicationWindow = await setPublicationWindow(pool, body.publicationWindow);
      }
      await logAction(authInfo, 'settings.updated', 'settings', 'app', audit);
      return getAdminSettings(pool, ctx.config);
    }
  );

  app.get('/api/admin/actions', async (request) => {
    await admin(request);
    const result = await pool.query(
      `SELECT id, actor_id, action, entity, entity_id, payload, created_at
       FROM admin_actions ORDER BY created_at DESC LIMIT 100`
    );
    return { actions: result.rows };
  });

  app.get('/api/admin/complaints', async (request) => {
    await admin(request);
    const result = await pool.query(
      `SELECT c.id, c.listing_id, c.reporter_platform, c.reporter_id, c.reason, c.created_at,
              l.title, l.status, l.moderation_status
       FROM complaints c
       JOIN listings l ON l.id = c.listing_id
       ORDER BY c.created_at DESC
       LIMIT 100`
    );
    return { complaints: result.rows };
  });

  app.get('/api/admin/categories', async (request) => {
    await admin(request);
    const result = await pool.query(
      'SELECT * FROM categories ORDER BY parent_code NULLS FIRST, sort, code'
    );
    return { categories: result.rows.map(categoryResponse) };
  });

  app.post(
    '/api/admin/categories',
    { schema: { body: categoryBodySchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const body = request.body;
      if (body.parentCode) {
        const parent = await pool.query('SELECT code, parent_code FROM categories WHERE code = $1', [
          body.parentCode,
        ]);
        if (!parent.rows.length || parent.rows[0].parent_code) {
          throw appErrors.validationField('category', 'Parent category must exist and be top-level');
        }
      }
      try {
        const result = await pool.query(
          `INSERT INTO categories (code, label, parent_code, sort, enabled, moderation_mode, age_rating)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
          [
            body.code,
            body.label,
            body.parentCode || null,
            body.sort ?? 0,
            body.enabled ?? true,
            body.moderationMode || 'normal',
            body.ageRating || '0+',
          ]
        );
        invalidateCategoriesCache();
        await logAction(authInfo, 'category.created', 'category', body.code);
        return reply.code(201).send({ category: categoryResponse(result.rows[0]) });
      } catch (error) {
        if (error.code === '23505') {
          return reply.code(409).send({ code: 'validation.duplicate', message: 'Category already exists' });
        }
        throw error;
      }
    }
  );

  app.patch(
    '/api/admin/categories/:code',
    { schema: { body: categoryPatchSchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const code = String(request.params.code);
      const body = request.body;
      if (body.parentCode === code) {
        throw appErrors.validationField('category', 'Category cannot be its own parent');
      }
      if (body.parentCode) {
        const parent = await pool.query('SELECT code, parent_code FROM categories WHERE code = $1', [
          body.parentCode,
        ]);
        if (!parent.rows.length || parent.rows[0].parent_code) {
          throw appErrors.validationField('category', 'Parent category must exist and be top-level');
        }
      }
      const fields = [];
      const values = [];
      const add = (name, value) => {
        values.push(value);
        fields.push(`${name} = $${values.length}`);
      };
      if (body.label !== undefined) add('label', body.label);
      if (body.parentCode !== undefined) add('parent_code', body.parentCode);
      if (body.sort !== undefined) add('sort', body.sort);
      if (body.enabled !== undefined) add('enabled', body.enabled);
      if (body.moderationMode !== undefined) add('moderation_mode', body.moderationMode);
      if (body.ageRating !== undefined) add('age_rating', body.ageRating);
      if (!fields.length) throw appErrors.validation('Nothing to update');
      fields.push('updated_at = NOW()');
      values.push(code);
      const result = await pool.query(
        `UPDATE categories SET ${fields.join(', ')} WHERE code = $${values.length} RETURNING *`,
        values
      );
      if (!result.rows.length) {
        return reply.code(404).send({ code: 'category.not_found', message: 'Category not found' });
      }
      invalidateCategoriesCache();
      await logAction(authInfo, 'category.updated', 'category', code, {
        fields: Object.keys(body),
      });
      return { category: categoryResponse(result.rows[0]) };
    }
  );

  app.delete('/api/admin/categories/:code', async (request, reply) => {
    const authInfo = await admin(request);
    const code = String(request.params.code);
    const used = await pool.query(
      `SELECT 1 FROM listings WHERE category_code = $1 OR subcategory_code = $1 LIMIT 1`,
      [code]
    );
    if (used.rows.length) {
      return reply.code(409).send({
        code: 'category.in_use',
        message: 'Category has listings; disable it instead',
      });
    }
    let result;
    try {
      result = await pool.query('DELETE FROM categories WHERE code = $1 RETURNING code', [code]);
    } catch (error) {
      if (error.code === '23503') {
        return reply.code(409).send({
          code: 'category.in_use',
          message: 'Category has subcategories; disable it instead',
        });
      }
      throw error;
    }
    if (!result.rows.length) {
      return reply.code(404).send({ code: 'category.not_found', message: 'Category not found' });
    }
    invalidateCategoriesCache();
    await logAction(authInfo, 'category.deleted', 'category', code);
    return reply.code(204).send();
  });

  app.get('/api/admin/moderation-rules', async (request) => {
    await admin(request);
    const result = await pool.query('SELECT * FROM moderation_rules ORDER BY id');
    return { rules: result.rows.map(moderationRuleResponse) };
  });

  app.post(
    '/api/admin/moderation-rules',
    { schema: { body: moderationRuleBodySchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const body = request.body;
      try {
        const result = await pool.query(
          `INSERT INTO moderation_rules (code, kind, value, action, enabled)
           VALUES ($1, $2, $3, $4, $5) RETURNING *`,
          [body.code, body.kind, body.value, body.action, body.enabled ?? true]
        );
        await logAction(authInfo, 'moderation_rule.created', 'moderation_rule', body.code);
        return reply.code(201).send({ rule: moderationRuleResponse(result.rows[0]) });
      } catch (error) {
        if (error.code === '23505') {
          return reply.code(409).send({ code: 'validation.duplicate', message: 'Rule already exists' });
        }
        throw error;
      }
    }
  );

  app.patch(
    '/api/admin/moderation-rules/:id',
    { schema: { body: moderationRulePatchSchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const body = request.body;
      const fields = [];
      const values = [];
      const add = (name, value) => {
        values.push(value);
        fields.push(`${name} = $${values.length}`);
      };
      if (body.kind !== undefined) add('kind', body.kind);
      if (body.value !== undefined) add('value', body.value);
      if (body.action !== undefined) add('action', body.action);
      if (body.enabled !== undefined) add('enabled', body.enabled);
      if (!fields.length) throw appErrors.validation('Nothing to update');
      fields.push('version = version + 1', 'updated_at = NOW()');
      values.push(request.params.id);
      const result = await pool.query(
        `UPDATE moderation_rules SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
        values
      );
      if (!result.rows.length) {
        return reply.code(404).send({ code: 'moderation_rule.not_found', message: 'Rule not found' });
      }
      await logAction(authInfo, 'moderation_rule.updated', 'moderation_rule', result.rows[0].code, {
        fields: Object.keys(body),
      });
      return { rule: moderationRuleResponse(result.rows[0]) };
    }
  );

  app.delete('/api/admin/moderation-rules/:id', async (request, reply) => {
    const authInfo = await admin(request);
    const result = await pool.query('DELETE FROM moderation_rules WHERE id = $1 RETURNING code', [
      request.params.id,
    ]);
    if (!result.rows.length) {
      return reply.code(404).send({ code: 'moderation_rule.not_found', message: 'Rule not found' });
    }
    await logAction(authInfo, 'moderation_rule.deleted', 'moderation_rule', result.rows[0].code);
    return reply.code(204).send();
  });

  app.get('/api/admin/users', async (request) => {
    await admin(request);
    const result = await pool.query(
      `SELECT max_user_id, role, added_by, created_at FROM admin_users ORDER BY created_at`
    );
    return {
      users: result.rows.map((row) => ({
        vkUserId: row.max_user_id,
        role: row.role,
        addedBy: row.added_by,
        createdAt: row.created_at,
      })),
    };
  });

  app.post('/api/admin/users', { schema: { body: adminUserBodySchema } }, async (request, reply) => {
    const authInfo = await admin(request);
    const body = request.body;
    const client = await pool.connect();
    let result;
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('admin_users_roles'))");
      const existing = await client.query('SELECT role FROM admin_users WHERE max_user_id = $1', [
        body.vkUserId,
      ]);
      if (existing.rows[0]?.role === 'admin' && body.role !== 'admin') {
        const admins = await client.query(
          "SELECT COUNT(*)::int AS count FROM admin_users WHERE role = 'admin'"
        );
        if (Number(admins.rows[0].count) <= 1) {
          await client.query('ROLLBACK');
          return reply.code(409).send({
            code: 'admin_user.last_admin',
            message: 'Cannot demote the last administrator',
          });
        }
      }
      result = await client.query(
        `INSERT INTO admin_users (max_user_id, role, added_by) VALUES ($1, $2, $3)
         ON CONFLICT (max_user_id) DO UPDATE SET role = EXCLUDED.role
         RETURNING *`,
        [body.vkUserId, body.role, authInfo.vkUserId || 'admin-token']
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    await logAction(authInfo, 'admin_user.upserted', 'admin_user', body.vkUserId, {
      role: body.role,
    });
    return reply.code(201).send({
      user: { vkUserId: result.rows[0].max_user_id, role: result.rows[0].role },
    });
  });

  app.delete('/api/admin/users/:vkUserId', async (request, reply) => {
    const authInfo = await admin(request);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('admin_users_roles'))");
      const target = await client.query(
        'SELECT role FROM admin_users WHERE max_user_id = $1 OR max_user_id = $1',
        [request.params.vkUserId]
      );
      if (!target.rows.length) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ code: 'admin_user.not_found', message: 'User not found' });
      }
      if (target.rows[0].role === 'admin') {
        const admins = await client.query(
          "SELECT COUNT(*)::int AS count FROM admin_users WHERE role = 'admin'"
        );
        if (Number(admins.rows[0].count) <= 1) {
          await client.query('ROLLBACK');
          return reply.code(409).send({
            code: 'admin_user.last_admin',
            message: 'Cannot delete the last administrator',
          });
        }
      }
      await client.query('DELETE FROM admin_users WHERE max_user_id = $1', [
        request.params.vkUserId,
      ]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    await logAction(authInfo, 'admin_user.deleted', 'admin_user', request.params.vkUserId);
    return reply.code(204).send();
  });
}

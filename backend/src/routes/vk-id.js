export function registerVkIdRoutes(app, ctx) {
  const { vkId, pool } = ctx;

  async function logEvent(actorId, action, payload) {
    if (!pool) return;
    await pool
      .query(
        `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
         VALUES ($1, $2, 'vk_id', '1', $3)`,
        [actorId || 'system', action, JSON.stringify(payload)]
      )
      .catch(() => {});
  }

  app.get('/api/auth/vk/callback', async (request, reply) => {
    const {
      code,
      state,
      device_id: deviceId,
      error,
      error_description: errorDescription,
    } = request.query || {};
    if (error) {
      await logEvent('system', 'vk_id.authorization_denied', {
        error: String(error).slice(0, 100),
        description: errorDescription ? String(errorDescription).slice(0, 300) : '',
      });
      return reply.redirect('/?vk_id=denied');
    }
    if (!code || !state) return reply.redirect('/?vk_id=error');
    try {
      const result = await vkId.handleCallback({
        code: String(code),
        state: String(state),
        deviceId: deviceId ? String(deviceId) : '',
      });
      await logEvent(result.initiatedBy || 'system', 'vk_id.connected', {
        vkUserId: result.vkUserId,
        scope: result.scope,
        missingScopes: result.missingScopes || [],
      });
      return reply.redirect('/?vk_id=connected');
    } catch (callbackError) {
      request.log?.warn?.({ err: callbackError }, 'VK ID callback failed');
      await logEvent('system', 'vk_id.callback_failed', {
        error: String(callbackError?.message || callbackError).slice(0, 500),
        code: callbackError?.code || '',
      });
      return reply.redirect('/?vk_id=error');
    }
  });
}

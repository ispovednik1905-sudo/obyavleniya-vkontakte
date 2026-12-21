export function registerVkIdRoutes(app, ctx) {
  const { vkId } = ctx;

  app.get('/api/auth/vk/callback', async (request, reply) => {
    const { code, state, device_id: deviceId } = request.query || {};
    if (!code || !state) return reply.redirect('/?vk_id=error');
    try {
      await vkId.handleCallback({
        code: String(code),
        state: String(state),
        deviceId: deviceId ? String(deviceId) : '',
      });
      return reply.redirect('/?vk_id=connected');
    } catch (error) {
      request.log?.warn?.({ err: error }, 'VK ID callback failed');
      return reply.redirect('/?vk_id=error');
    }
  });
}

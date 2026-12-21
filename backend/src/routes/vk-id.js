export function parseVkIdPayload(raw) {
  if (!raw || typeof raw !== 'string') return {};
  const candidates = [raw];
  try {
    const decoded = decodeURIComponent(raw);
    if (decoded !== raw) candidates.push(decoded);
  } catch {
    // Ignore malformed percent-encoding; raw candidate is still tried.
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // Try next candidate.
    }
  }
  return {};
}

export function extractVkIdCallbackParams(query = {}) {
  const payload = parseVkIdPayload(query.payload);
  const code = query.code ?? payload.code;
  const state = query.state ?? payload.state;
  const deviceId = query.device_id ?? payload.device_id;
  const error = query.error ?? payload.error;
  const errorDescription = query.error_description ?? payload.error_description;
  return {
    code: code ? String(code) : '',
    state: state ? String(state) : '',
    deviceId: deviceId ? String(deviceId) : '',
    error: error ? String(error) : '',
    errorDescription: errorDescription ? String(errorDescription) : '',
  };
}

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
    const { code, state, deviceId, error, errorDescription } = extractVkIdCallbackParams(
      request.query || {}
    );
    if (error) {
      await logEvent('system', 'vk_id.authorization_denied', {
        error: error.slice(0, 100),
        description: errorDescription.slice(0, 300),
      });
      return reply.redirect('/?vk_id=denied');
    }
    if (!code || !state) return reply.redirect('/?vk_id=error');
    try {
      const result = await vkId.handleCallback({ code, state, deviceId });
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

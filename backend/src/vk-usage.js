const warned = new Set();

function monthKey(date = new Date()) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function warnOnVkApiQuota(monthCalls, limit, method) {
  if (!Number.isFinite(limit) || limit <= 0) return;
  if (monthCalls >= limit) {
    const key = `limit:${monthKey()}`;
    if (!warned.has(key)) {
      warned.add(key);
      console.warn(
        `VK API monthly limit reached or exceeded: ${monthCalls}/${limit} calls (last method: ${method || 'unknown'})`
      );
    }
    return;
  }
  const threshold = Math.floor(limit * 0.8);
  if (monthCalls >= threshold) {
    const key = `warn:${monthKey()}`;
    if (!warned.has(key)) {
      warned.add(key);
      console.warn(
        `VK API monthly usage above 80%: ${monthCalls}/${limit} calls (last method: ${method || 'unknown'})`
      );
    }
  }
}

export async function recordVkApiCall(pool, config, method) {
  try {
    const result = await pool.query(
      `WITH upserted AS (
         INSERT INTO vk_api_usage_daily (day, calls, updated_at)
         VALUES (CURRENT_DATE, 1, NOW())
         ON CONFLICT (day) DO UPDATE
           SET calls = vk_api_usage_daily.calls + 1,
               updated_at = NOW()
         RETURNING calls
       )
       SELECT (SELECT calls FROM upserted)::int AS day_calls,
              (SELECT COALESCE(SUM(calls), 0)
                 FROM vk_api_usage_daily
                WHERE day >= date_trunc('month', CURRENT_DATE)::date)::int AS month_calls`
    );
    const monthCalls = Number(result.rows?.[0]?.month_calls || 0);
    warnOnVkApiQuota(monthCalls, Number(config?.vkApiMonthlyLimit) || 10_000, method);
  } catch {
    // Usage accounting must never break VK API calls.
  }
}

export async function getVkApiUsageMonth(pool) {
  const result = await pool.query(
    `SELECT COALESCE(SUM(calls), 0)::int AS calls
       FROM vk_api_usage_daily
      WHERE day >= date_trunc('month', CURRENT_DATE)::date`
  );
  return Number(result.rows?.[0]?.calls || 0);
}

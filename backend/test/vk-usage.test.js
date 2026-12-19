import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { getVkApiUsageMonth, recordVkApiCall, warnOnVkApiQuota } from '../src/vk-usage.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

test('VK API usage counters are recorded per month', { skip, timeout: 15_000 }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  t.after(async () => {
    await pool.query('DELETE FROM vk_api_usage_daily').catch(() => {});
    await pool.end();
  });

  await pool.query('DELETE FROM vk_api_usage_daily');
  await recordVkApiCall(pool, { vkApiMonthlyLimit: 10000 }, 'wall.post');
  await recordVkApiCall(pool, { vkApiMonthlyLimit: 10000 }, 'users.get');
  assert.equal(await getVkApiUsageMonth(pool), 2);

  assert.doesNotThrow(() => warnOnVkApiQuota(8000, 10000, 'wall.post'));
  assert.doesNotThrow(() => warnOnVkApiQuota(10000, 10000, 'wall.post'));
});

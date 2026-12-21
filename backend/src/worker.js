import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { createVkClient } from './vk.js';
import { createMaxClient } from './max.js';
import { createMediaStorage } from './upload.js';
import { cleanupPublishQueue, processPublishQueue } from './publish-queue.js';
import { cleanupOrphanMedia, runRetention } from './maintenance.js';
import { recordVkApiCall } from './vk-usage.js';
import { withRuntimeConfig } from './settings.js';
import { createVkIdService } from './vk-id.js';

const config = loadConfig();
const pool = createPool(config);
const vk = createVkClient({
  apiUrl: config.vkApiUrl,
  apiVersion: config.vkApiVersion,
  onCall: (method) => recordVkApiCall(pool, config, method),
});
const runtimeState = {
  ...config,
  botToken: config.maxBotToken,
  chatId: config.maxPublishChatId,
};
const max = createMaxClient({
  botToken: config.maxBotToken,
  messagesUrl: config.maxMessagesUrl,
  uploadUrl: config.maxUploadUrl,
  getConfig: () => runtimeState,
});
const storage = createMediaStorage({ config });
const vkId = createVkIdService({ pool, config });

const ctx = { pool, config, vk, max, storage, vkId };

async function refreshRuntimeConfig() {
  const next = await withRuntimeConfig(pool, config);
  ctx.config = next;
  runtimeState.maxCrosspostEnabled = next.maxCrosspostEnabled;
  runtimeState.maxBotToken = next.maxBotToken;
  runtimeState.maxPublishChatId = next.maxPublishChatId;
  runtimeState.botToken = next.maxBotToken;
  runtimeState.chatId = next.maxPublishChatId;
  return next;
}

let stopping = false;
let currentWork = Promise.resolve();
const running = new Set();

function runTask(key, name, task) {
  if (stopping || running.has(key)) return;
  running.add(key);
  currentWork = currentWork.then(async () => {
    try {
      if (!stopping) await task();
    } catch (error) {
      console.error(`${name} error:`, error?.message || error);
    } finally {
      running.delete(key);
    }
  });
}

const timers = [
  setInterval(
    () =>
      runTask('queue', 'Publish queue', async () => {
        await refreshRuntimeConfig();
        await processPublishQueue(ctx);
      }),
    config.queue.pollIntervalMs
  ),
  setInterval(
    () =>
      runTask('cleanup', 'Publish queue cleanup', async () => {
        await refreshRuntimeConfig();
        const result = await cleanupPublishQueue(ctx);
        if (result.recovered || result.retried || result.reconciled) {
          console.log('Publish queue cleanup:', result);
        }
      }),
    config.queue.cleanupIntervalMs
  ),
  setInterval(
    () =>
      runTask('media', 'Media cleanup', async () => {
        const result = await cleanupOrphanMedia(ctx);
        if (result.removedAssets || result.removedFiles) {
          console.log('Media cleanup:', result);
        }
      }),
    config.maintenance.mediaCleanupIntervalMs
  ),
  setInterval(
    () =>
      runTask('retention', 'Retention', async () => {
        const result = await runRetention(ctx);
        if (result.syncLogs || result.webhookEvents || result.usageDaily || result.adminActions) {
          console.log('Retention cleanup:', result);
        }
      }),
    config.maintenance.retentionIntervalMs
  ),
];

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  stopping = true;
  console.log(`Worker received ${signal}, shutting down`);
  for (const timer of timers) clearInterval(timer);
  try {
    await currentWork;
    await pool.end();
  } finally {
    process.exit(0);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

console.log(
  `Publish worker started (maxCrosspost=${config.maxCrosspostEnabled}, poll=${config.queue.pollIntervalMs}ms)`
);
runTask('queue', 'Publish queue', async () => {
  await refreshRuntimeConfig();
  await processPublishQueue(ctx);
});

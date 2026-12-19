import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { createVkClient } from './vk.js';
import { createMaxClient } from './max.js';
import { createMediaStorage } from './upload.js';
import { cleanupPublishQueue, processPublishQueue } from './publish-queue.js';

const config = loadConfig();
const pool = createPool(config);
const vk = createVkClient({ apiUrl: config.vkApiUrl, apiVersion: config.vkApiVersion });
const max = createMaxClient({
  botToken: config.maxBotToken,
  messagesUrl: config.maxMessagesUrl,
  uploadUrl: config.maxUploadUrl,
});
const storage = createMediaStorage({ config });

const ctx = { pool, config, vk, max, storage };

let running = false;
let stopping = false;
let cleanupTimer = null;

async function tick() {
  if (running || stopping) return;
  running = true;
  try {
    await processPublishQueue(ctx);
  } catch (error) {
    console.error('Publish queue error:', error?.message || error);
  } finally {
    running = false;
  }
}

async function cleanup() {
  if (stopping) return;
  try {
    const result = await cleanupPublishQueue(ctx);
    if (result.recovered || result.retried) {
      console.log('Publish queue cleanup:', result);
    }
  } catch (error) {
    console.error('Publish queue cleanup error:', error?.message || error);
  }
}

const loop = setInterval(tick, config.queue.pollIntervalMs);
cleanupTimer = setInterval(cleanup, config.queue.cleanupIntervalMs);

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  stopping = true;
  console.log(`Worker received ${signal}, shutting down`);
  clearInterval(loop);
  clearInterval(cleanupTimer);
  try {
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
void tick();
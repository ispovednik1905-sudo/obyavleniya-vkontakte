import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import compress from '@fastify/compress';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { createAuthService } from './auth.js';
import { createMediaStorage } from './upload.js';
import { createVkClient } from './vk.js';
import { createMaxClient } from './max.js';
import { appErrorBody, isAppError } from './errors.js';
import { createSlidingWindowLimiter } from './rate-limiter.js';
import { recordVkApiCall } from './vk-usage.js';
import { createVkIdService } from './vk-id.js';
import { registerVkIdRoutes } from './routes/vk-id.js';
import { registerPublicRoutes } from './routes/public.js';
import { registerMediaRoutes } from './routes/media.js';
import { registerListingRoutes } from './routes/listings.js';
import { registerComplaintRoutes } from './routes/complaints.js';
import { registerChatRoutes } from './routes/chats.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerModerationRoutes } from './routes/moderation.js';

export async function buildApp({
  config,
  pool,
  logger = true,
  vk,
  max,
  storage,
  vkIdService = null,
} = {}) {
  const app = Fastify({
    logger: logger === false ? false : { level: config.logLevel },
    trustProxy: config.trustProxy,
    genReqId: () => crypto.randomUUID(),
    bodyLimit: 1024 * 1024,
  });

  await app.register(helmet, {
    xFrameOptions: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
      directives: {
        frameAncestors: [
          "'self'",
          'https://vk.com',
          'https://*.vk.com',
          'https://vk.ru',
          'https://*.vk.ru',
          'https://*.vk.me',
          'https://*.vk-apps.com',
        ],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: [
          "'self'",
          'data:',
          'blob:',
          'https://*.userapi.com',
          'https://*.vkuserphoto.ru',
          'https://*.vk.com',
          'https://vk.com',
          'https://vk.ru',
        ],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
      },
    },
  });
  await app.register(compress, { global: true });
  await app.register(cors, {
    origin: config.corsOrigins.length ? config.corsOrigins : false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-VK-Launch-Params', 'Authorization'],
    maxAge: 86400,
  });
  await app.register(multipart, {
    limits: {
      fileSize: config.mediaMaxBytes,
      files: 1,
      fields: 10,
      parts: 20,
    },
  });
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: () => ({
      statusCode: 429,
      code: 'quota.exceeded',
      message: 'Too many requests',
    }),
  });

  app.decorateRequest('platform', null);
  app.decorateRequest('userId', null);
  app.decorateRequest('authInfo', null);

  const ipLimiter = createSlidingWindowLimiter({
    limit: config.quotas.requestsPerMinute,
    windowMs: 60_000,
  });
  app.addHook('onRequest', async (request, reply) => {
    const pathname = request.url.split('?')[0];
    if (pathname === '/api/health' || pathname === '/api/ready') return;
    if (!ipLimiter.allow(request.ip || 'unknown')) {
      return reply.code(429).send({ code: 'quota.exceeded', message: 'Too many requests' });
    }
  });

  const vkClient =
    vk ||
    createVkClient({
      apiUrl: config.vkApiUrl,
      apiVersion: config.vkApiVersion,
      onCall: (method) => recordVkApiCall(pool, config, method),
    });
  const auth = createAuthService({ pool, config, vk: vkClient });
  const mediaStorage = storage || createMediaStorage({ config });
  const maxClient =
    max ||
    createMaxClient({
      botToken: config.maxBotToken,
      messagesUrl: config.maxMessagesUrl,
      uploadUrl: config.maxUploadUrl,
    });
  const vkId = vkIdService || createVkIdService({ pool, config });

  await mediaStorage.ensureDirectories();

  const ctx = {
    app,
    config,
    pool,
    auth,
    storage: mediaStorage,
    vk: vkClient,
    max: maxClient,
    vkId,
  };

  registerPublicRoutes(app, ctx);
  registerVkIdRoutes(app, ctx);
  registerMediaRoutes(app, ctx);
  registerListingRoutes(app, ctx);
  registerComplaintRoutes(app, ctx);
  registerChatRoutes(app, ctx);
  registerAdminRoutes(app, ctx);
  registerModerationRoutes(app, ctx);

  const staticRoot = path.resolve(config.staticDirectory);
  const hasStatic = fs.existsSync(path.join(staticRoot, 'index.html'));
  if (hasStatic) {
    await app.register(fastifyStatic, { root: staticRoot, prefix: '/', index: ['index.html'] });
  }

  app.setNotFoundHandler((request, reply) => {
    const pathname = request.url.split('?')[0];
    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    if (
      hasStatic &&
      (request.method === 'GET' || request.method === 'HEAD') &&
      !isApi
    ) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.code(404).send({ code: 'not_found', message: 'Route not found' });
  });

  app.setErrorHandler((error, request, reply) => {
    if (isAppError(error)) {
      return reply.code(error.statusCode).send(appErrorBody(error));
    }
    if (error.validation) {
      return reply.code(400).send({
        code: 'validation.invalid',
        message: 'Validation failed',
        details: error.validation.map((item) => ({
          path: item.instancePath,
          message: item.message,
        })),
      });
    }
    if (error.code === 'FST_REQ_FILE_TOO_LARGE' || error.code === 'FST_FILES_LIMIT') {
      return reply.code(413).send({ code: 'media.size', message: 'Image is too large' });
    }
    if (error.statusCode === 400) {
      return reply.code(400).send({ code: 'validation.invalid', message: 'Bad request' });
    }
    if (error.statusCode === 429) {
      return reply.code(429).send({ code: 'quota.exceeded', message: 'Too many requests' });
    }
    request.log.error({ err: error }, 'request failed');
    return reply.code(500).send({ code: 'server.error', message: 'Internal server error' });
  });

  return app;
}
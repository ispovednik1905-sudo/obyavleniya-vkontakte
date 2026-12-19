import crypto from 'node:crypto';
import { secureStringEqual } from './auth.js';

export const MEDIA_URL_DEFAULT_TTL_SECONDS = 3600;

function resolveSecret(config) {
  const source = config?.mediaUrlSecret || config?.vkAppSecret || '';
  if (!source) return '';
  return crypto.createHmac('sha256', source).update('media-url').digest();
}

function signatureFor(assetId, exp, secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${assetId}.${exp}`)
    .digest('base64url');
}

export function signMediaQuery(assetId, config, nowSeconds = Math.floor(Date.now() / 1000)) {
  const secret = resolveSecret(config);
  if (!secret) return '';
  const ttl = Number(config?.mediaUrlTtlSeconds) || MEDIA_URL_DEFAULT_TTL_SECONDS;
  const exp = nowSeconds + ttl;
  const sig = signatureFor(String(assetId), exp, secret);
  return `exp=${exp}&sig=${sig}`;
}

export function createMediaSigner(config) {
  return (assetId) => signMediaQuery(assetId, config);
}

export function verifyMediaQuery(assetId, { exp, sig }, config, nowSeconds = Math.floor(Date.now() / 1000)) {
  const secret = resolveSecret(config);
  if (!secret) return false;
  const expNumber = Number(exp);
  if (!Number.isInteger(expNumber) || expNumber <= nowSeconds) return false;
  if (typeof sig !== 'string' || !sig) return false;
  const expected = signatureFor(String(assetId), expNumber, secret);
  return secureStringEqual(sig, expected);
}

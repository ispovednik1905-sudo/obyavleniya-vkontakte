import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptSecret, encryptSecret } from '../src/settings.js';

test('encryptSecret/decryptSecret roundtrip with SECRETS_KEY', () => {
  const config = { secretsKey: 'primary-secrets-key-with-at-least-32-chars' };
  const encrypted = encryptSecret('vk-user-token', config);
  assert.ok(encrypted.startsWith('enc:'));
  assert.equal(encrypted.includes('vk-user-token'), false);
  assert.equal(decryptSecret(encrypted, config), 'vk-user-token');
  assert.equal(decryptSecret(encrypted, { secretsKey: 'another-secrets-key-with-at-least-32-ch' }), '');
});

test('decryptSecret falls back to legacy key for existing encrypted settings', () => {
  const legacyConfig = { mediaUrlSecret: 'media-secret', vkAppSecret: 'app-secret' };
  const legacyEncrypted = encryptSecret('legacy-value', legacyConfig);
  const config = { ...legacyConfig, secretsKey: 'new-secrets-key-with-at-least-32-characters' };
  assert.equal(decryptSecret(legacyEncrypted, config), 'legacy-value');
  const newEncrypted = encryptSecret('new-value', config);
  assert.equal(decryptSecret(newEncrypted, config), 'new-value');
});

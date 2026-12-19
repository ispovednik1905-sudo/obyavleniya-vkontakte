import test from 'node:test';
import assert from 'node:assert/strict';
import { createMediaSigner, signMediaQuery, verifyMediaQuery } from '../src/media-url.js';
import { mapListingRow } from '../src/listing-view.js';

const config = {
  mediaUrlSecret: 'test-media-secret',
  vkAppSecret: 'test-app-secret',
  mediaUrlTtlSeconds: 3600,
};
const assetId = '11111111-1111-4111-8111-111111111111';
const now = 1_700_000_000;

test('signed media query verifies before expiry and includes exp and sig', () => {
  const query = signMediaQuery(assetId, config, now);
  const params = new URLSearchParams(query);
  assert.equal(params.get('exp'), String(now + 3600));
  assert.ok(params.get('sig'));
  assert.equal(
    verifyMediaQuery(
      assetId,
      { exp: params.get('exp'), sig: params.get('sig') },
      config,
      now + 10
    ),
    true
  );
});

test('media signature is rejected after expiry or when fields are tampered with', () => {
  const query = signMediaQuery(assetId, config, now);
  const params = new URLSearchParams(query);
  const exp = params.get('exp');
  const sig = params.get('sig');
  assert.equal(verifyMediaQuery(assetId, { exp, sig }, config, now + 3600), false);
  assert.equal(
    verifyMediaQuery(assetId, { exp: String(Number(exp) + 60), sig }, config, now + 10),
    false
  );
  assert.equal(
    verifyMediaQuery('22222222-2222-4222-8222-222222222222', { exp, sig }, config, now + 10),
    false
  );
  assert.equal(
    verifyMediaQuery(assetId, { exp, sig: `${sig}x` }, config, now + 10),
    false
  );
  assert.equal(verifyMediaQuery(assetId, {}, config, now + 10), false);
});

test('media signing falls back to a key derived from VK_APP_SECRET', () => {
  const vkOnly = { vkAppSecret: 'secret-one', mediaUrlTtlSeconds: 3600 };
  const query = signMediaQuery(assetId, vkOnly, now);
  const params = new URLSearchParams(query);
  assert.equal(
    verifyMediaQuery(assetId, { exp: params.get('exp'), sig: params.get('sig') }, vkOnly, now + 5),
    true
  );
  const otherSecret = { vkAppSecret: 'secret-two', mediaUrlTtlSeconds: 3600 };
  assert.equal(
    verifyMediaQuery(
      assetId,
      { exp: params.get('exp'), sig: params.get('sig') },
      otherSecret,
      now + 5
    ),
    false
  );
  assert.equal(signMediaQuery(assetId, {}, now), '');
});

test('mapListingRow appends signed media queries only when signedMedia is provided', () => {
  const row = {
    id: 10,
    title: 'Phone',
    price: '1000',
    category_code: 'electronics',
    category_label: 'Электроника',
    subcategory_code: null,
    phone: '+7 900 000-00-00',
    images: [{ id: assetId }],
    is_sold: false,
    age_rating: '0+',
    created_at: new Date(now * 1000),
    user_id: '42',
    seller_username: 'seller',
    seller_first_name: 'Ivan',
    seller_photo_url: null,
  };
  const plain = mapListingRow(row);
  assert.equal(plain.images[0].url, `/api/media/${assetId}`);
  const signer = createMediaSigner(config);
  const signed = mapListingRow(row, { signedMedia: signer });
  assert.match(signed.images[0].url, new RegExp(`^/api/media/${assetId}\\?exp=\\d+&sig=`));
});

const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const UUID_PATTERN = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

export const imageSchema = {
  type: 'object',
  properties: { id: { type: 'string' }, url: { type: 'string' } },
  required: ['id', 'url'],
};

export const sellerSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    username: { type: 'string' },
    first_name: { type: 'string' },
    photo_url: nullable({ type: 'string' }),
  },
  required: ['id', 'username', 'first_name', 'photo_url'],
};

export const categoryRefSchema = {
  type: 'object',
  properties: { code: { type: 'string' }, label: { type: 'string' } },
  required: ['code', 'label'],
};

export const listingCardSchema = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    title: { type: 'string' },
    price: nullable({ type: 'number' }),
    category: categoryRefSchema,
    subcategory: nullable(categoryRefSchema),
    phone: { type: 'string' },
    images: { type: 'array', items: imageSchema },
    is_sold: { type: 'boolean' },
    age_rating: { type: 'string' },
    created_at: { type: 'string' },
    seller: sellerSchema,
  },
  required: [
    'id',
    'title',
    'price',
    'category',
    'subcategory',
    'phone',
    'images',
    'is_sold',
    'age_rating',
    'created_at',
    'seller',
  ],
};

export const listingDetailSchema = {
  type: 'object',
  properties: {
    ...listingCardSchema.properties,
    description: { type: 'string' },
    status: { type: 'string' },
    moderation_status: { type: 'string' },
    moderation_reason: nullable({ type: 'string' }),
  },
  required: [...listingCardSchema.required, 'description', 'status', 'moderation_status'],
};

export const listingListSchema = {
  type: 'object',
  properties: {
    listings: { type: 'array', items: listingCardSchema },
    page: { type: 'integer' },
    limit: { type: 'integer' },
    total: { type: 'integer' },
  },
  required: ['listings', 'page', 'limit', 'total'],
};

export const createListingBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'title',
    'description',
    'categoryCode',
    'phone',
    'phoneConsent',
    'privacyVersion',
    'clientRequestId',
  ],
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 200 },
    description: { type: 'string', minLength: 1, maxLength: 3000 },
    price: nullable({ type: 'number', minimum: 0 }),
    categoryCode: { type: 'string', minLength: 1, maxLength: 64 },
    subcategoryCode: nullable({ type: 'string', maxLength: 64 }),
    phone: { type: 'string', minLength: 5, maxLength: 32 },
    phoneConsent: { type: 'boolean' },
    privacyVersion: { type: 'string', minLength: 1, maxLength: 32 },
    clientRequestId: { type: 'string', pattern: UUID_PATTERN },
    imageAssetIds: {
      type: 'array',
      maxItems: 10,
      uniqueItems: true,
      items: { type: 'string', pattern: UUID_PATTERN },
    },
  },
};

export const listListingsQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    page: { type: 'integer', minimum: 1, maximum: 10000 },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
    categoryCode: { type: 'string', maxLength: 64 },
    category: { type: 'string', maxLength: 128 },
    subcategoryCode: { type: 'string', maxLength: 64 },
    subcategory: { type: 'string', maxLength: 128 },
    minPrice: { type: 'number', minimum: 0 },
    maxPrice: { type: 'number', minimum: 0 },
    search: { type: 'string', maxLength: 200 },
  },
};

export const complaintBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['listingId', 'reason'],
  properties: {
    listingId: { type: 'integer', minimum: 1 },
    reason: { type: 'string', minLength: 3, maxLength: 500 },
  },
};

export const categoryBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'label'],
  properties: {
    code: { type: 'string', pattern: '^[a-z0-9_-]{2,64}$' },
    label: { type: 'string', minLength: 1, maxLength: 120 },
    parentCode: nullable({ type: 'string', maxLength: 64 }),
    sort: { type: 'integer', minimum: 0, maximum: 100000 },
    enabled: { type: 'boolean' },
    moderationMode: { type: 'string', enum: ['normal', 'strict'] },
    ageRating: { type: 'string', enum: ['0+', '6+', '12+', '16+', '18+'] },
  },
};

export const categoryPatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    label: { type: 'string', minLength: 1, maxLength: 120 },
    parentCode: nullable({ type: 'string', maxLength: 64 }),
    sort: { type: 'integer', minimum: 0, maximum: 100000 },
    enabled: { type: 'boolean' },
    moderationMode: { type: 'string', enum: ['normal', 'strict'] },
    ageRating: { type: 'string', enum: ['0+', '6+', '12+', '16+', '18+'] },
  },
};

export const moderationRuleBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'kind', 'value', 'action'],
  properties: {
    code: { type: 'string', pattern: '^[a-z0-9_.-]{2,64}$' },
    kind: { type: 'string', enum: ['term', 'regex', 'category'] },
    value: { type: 'string', minLength: 1, maxLength: 500 },
    action: { type: 'string', enum: ['reject', 'review'] },
    enabled: { type: 'boolean' },
  },
};

export const moderationRulePatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    kind: { type: 'string', enum: ['term', 'regex', 'category'] },
    value: { type: 'string', minLength: 1, maxLength: 500 },
    action: { type: 'string', enum: ['reject', 'review'] },
    enabled: { type: 'boolean' },
  },
};

export const adminUserBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['vkUserId', 'role'],
  properties: {
    vkUserId: { type: 'string', pattern: '^\\d{1,30}$' },
    role: { type: 'string', enum: ['admin', 'moderator'] },
  },
};

export const adminSettingsPatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    maxCrosspostEnabled: { type: 'boolean' },
    autoModerationEnabled: { type: 'boolean' },
    maxBotToken: { type: 'string', maxLength: 2000 },
    maxPublishChatId: { type: 'string', maxLength: 128 },
    publicationWindow: {
      type: 'object',
      additionalProperties: false,
      required: ['enabled', 'start', 'end', 'timezone'],
      properties: {
        enabled: { type: 'boolean' },
        start: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
        end: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
        timezone: { type: 'string', minLength: 1, maxLength: 64 },
      },
    },
  },
};

export const moderationReasonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: { reason: { type: 'string', maxLength: 500 } },
};
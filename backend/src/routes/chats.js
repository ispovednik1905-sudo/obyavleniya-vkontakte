import { appErrors } from '../errors.js';
import { backendMessages } from '../i18n/ru.js';
import { createMediaSigner } from '../media-url.js';

const MAX_MESSAGE_LENGTH = 2000;

function canonicalPair(first, second) {
  const a = String(first);
  const b = String(second);
  return a < b ? [a, b] : [b, a];
}

function mapMessage(row) {
  return {
    id: Number(row.id),
    conversationId: Number(row.conversation_id),
    senderId: String(row.sender_id),
    body: row.body,
    createdAt: row.created_at,
    readAt: row.read_at || null,
  };
}

function mapListing(row, signMedia) {
  const listingId = row.listing_id ? Number(row.listing_id) : null;
  const status = row.status || '';
  const moderationStatus = row.moderation_status || '';
  const coverAssetId = row.cover_asset_id ? String(row.cover_asset_id) : '';
  const query =
    coverAssetId && typeof signMedia === 'function' ? signMedia(coverAssetId) : '';
  return {
    id: listingId,
    attachmentId: Number(row.attachment_id),
    title: row.title,
    price: row.price === null || row.price === undefined ? null : Number(row.price),
    category: row.category_label || '',
    status,
    moderationStatus,
    isSold: Boolean(row.is_sold),
    available: Boolean(row.exists_now) && status === 'published' && moderationStatus === 'approved',
    coverUrl: coverAssetId ? `/api/media/${coverAssetId}${query ? `?${query}` : ''}` : null,
  };
}

const CONVERSATION_SELECT = `
  SELECT c.id, c.user_a, c.user_b, c.created_at, c.updated_at, c.last_message_at,
         CASE WHEN c.user_a = $1 THEN c.user_b ELSE c.user_a END AS peer_id,
         u.username AS peer_username,
         u.first_name AS peer_first_name,
         u.last_name AS peer_last_name,
         u.photo_url AS peer_photo_url,
         (SELECT COUNT(*)::int FROM chat_messages m
          WHERE m.conversation_id = c.id AND m.sender_id <> $1 AND m.read_at IS NULL) AS unread_count,
         lm.id AS last_message_id,
         lm.body AS last_message_body,
         lm.sender_id AS last_message_sender_id,
         lm.created_at AS last_message_created_at
  FROM conversations c
  LEFT JOIN users u ON u.user_id = CASE WHEN c.user_a = $1 THEN c.user_b ELSE c.user_a END
  LEFT JOIN LATERAL (
    SELECT id, body, sender_id, created_at
    FROM chat_messages
    WHERE conversation_id = c.id
    ORDER BY id DESC
    LIMIT 1
  ) lm ON TRUE
`;

async function loadListingsByConversation(pool, conversationIds, signMedia) {
  const map = new Map();
  if (!conversationIds.length) return map;
  const result = await pool.query(
    `SELECT cl.conversation_id,
            cl.listing_id,
            cl.id AS attachment_id,
            COALESCE(l.title, cl.snapshot_title) AS title,
            COALESCE(l.price, cl.snapshot_price) AS price,
            COALESCE(sc.label || ' / ' || c.label, c.label, cl.snapshot_category) AS category_label,
            COALESCE(l.status, cl.snapshot_status) AS status,
            COALESCE(l.moderation_status, cl.snapshot_moderation_status) AS moderation_status,
            COALESCE(l.is_sold, cl.snapshot_is_sold) AS is_sold,
            COALESCE((
              SELECT m.id
              FROM listing_media lm
              JOIN media_assets m ON m.id = lm.asset_id
              WHERE lm.listing_id = l.id
              ORDER BY lm.position
              LIMIT 1
            ), cl.snapshot_cover_asset_id) AS cover_asset_id,
            (l.id IS NOT NULL) AS exists_now
     FROM conversation_listings cl
     LEFT JOIN listings l ON l.id = cl.listing_id
     LEFT JOIN categories c ON c.code = l.category_code
     LEFT JOIN categories sc ON sc.code = l.subcategory_code
     WHERE cl.conversation_id = ANY($1::bigint[])
     ORDER BY cl.created_at, cl.id`,
    [conversationIds]
  );
  for (const row of result.rows) {
    const key = String(row.conversation_id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(mapListing(row, signMedia));
  }
  return map;
}

function serializeConversation(row, listings = []) {
  return {
    id: Number(row.id),
    peer: {
      id: row.peer_id ? String(row.peer_id) : '',
      username: row.peer_username || '',
      first_name: row.peer_first_name || '',
      last_name: row.peer_last_name || '',
      photo_url: row.peer_photo_url || null,
    },
    listings,
    lastMessage: row.last_message_id
      ? {
          id: Number(row.last_message_id),
          senderId: String(row.last_message_sender_id),
          body: row.last_message_body,
          createdAt: row.last_message_created_at,
        }
      : null,
    unreadCount: Number(row.unread_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function registerChatRoutes(app, ctx) {
  const { pool, config, auth, vk } = ctx;
  const signMedia = createMediaSigner(config);

  async function requireVkUser(request) {
    const info = await auth.requireUser(request);
    if (!(await auth.requireGroupMembership(request, info.vkUser))) {
      throw appErrors.groupMembershipRequired();
    }
    request.authInfo = info;
    request.platform = 'vk';
    request.userId = info.vkUser.id;
    return info;
  }

  async function requireParticipant(conversationId, userId) {
    if (!/^\d{1,18}$/.test(String(conversationId))) throw appErrors.chatNotFound();
    const result = await pool.query(
      `SELECT id, user_a, user_b FROM conversations
       WHERE id = $1 AND (user_a = $2 OR user_b = $2)`,
      [conversationId, userId]
    );
    if (!result.rows.length) throw appErrors.chatNotFound();
    return result.rows[0];
  }

  async function loadOneConversation(conversationId, userId) {
    const result = await pool.query(
      `${CONVERSATION_SELECT}
       WHERE c.id = $2 AND (c.user_a = $1 OR c.user_b = $1)`,
      [userId, conversationId]
    );
    if (!result.rows.length) throw appErrors.chatNotFound();
    const listings = await loadListingsByConversation(pool, [conversationId], signMedia);
    return serializeConversation(
      result.rows[0],
      listings.get(String(conversationId)) || []
    );
  }

  app.get('/api/chats', async (request) => {
    const { vkUser } = await requireVkUser(request);
    const result = await pool.query(
      `${CONVERSATION_SELECT}
       WHERE c.user_a = $1 OR c.user_b = $1
       ORDER BY COALESCE(lm.created_at, c.created_at) DESC
       LIMIT 100`,
      [vkUser.id]
    );
    const listings = await loadListingsByConversation(
      pool,
      result.rows.map((row) => row.id),
      signMedia
    );
    const conversations = result.rows.map((row) =>
      serializeConversation(row, listings.get(String(row.id)) || [])
    );
    const unreadTotal = conversations.reduce((sum, item) => sum + item.unreadCount, 0);
    return { conversations, unreadTotal };
  });

  app.get('/api/chats/unread-count', async (request) => {
    const { vkUser } = await requireVkUser(request);
    const result = await pool.query(
      `SELECT COUNT(*)::int AS count
       FROM chat_messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE (c.user_a = $1 OR c.user_b = $1)
         AND m.sender_id <> $1
         AND m.read_at IS NULL`,
      [vkUser.id]
    );
    return { unread: Number(result.rows[0]?.count || 0) };
  });

  app.post('/api/chats', async (request, reply) => {
    const { vkUser } = await requireVkUser(request);
    const body = request.body || {};
    const listingId = body.listingId;
    const peerInput = body.peerId;
    let peerId;
    let attachListingId = null;

    if (listingId !== undefined && listingId !== null) {
      const parsedListingId = Number(listingId);
      if (!Number.isInteger(parsedListingId) || parsedListingId < 1) {
        throw appErrors.validationField('chat', 'Invalid listingId');
      }
      const listing = await pool.query(
        `SELECT id, user_id, status, moderation_status FROM listings WHERE id = $1`,
        [parsedListingId]
      );
      const row = listing.rows[0];
      if (!row || ['hidden', 'blocked', 'deleting'].includes(row.status) || row.moderation_status === 'rejected') {
        throw appErrors.listingNotFound();
      }
      if (String(row.user_id) === String(vkUser.id)) throw appErrors.chatSelf();
      peerId = String(row.user_id);
      attachListingId = parsedListingId;
    } else if (peerInput !== undefined && peerInput !== null && String(peerInput).trim() !== '') {
      const cleanPeer = String(peerInput).trim();
      if (!/^\d{1,30}$/.test(cleanPeer)) throw appErrors.validationField('peer', 'Invalid peerId');
      if (cleanPeer === String(vkUser.id)) throw appErrors.chatSelf();
      const exists = await pool.query('SELECT 1 FROM users WHERE user_id = $1', [cleanPeer]);
      if (!exists.rows.length) throw appErrors.chatPeerNotFound();
      peerId = cleanPeer;
    } else {
      throw appErrors.validationField('chat', 'listingId or peerId is required');
    }

    const [userA, userB] = canonicalPair(vkUser.id, peerId);
    const client = await pool.connect();
    let conversationId;
    try {
      await client.query('BEGIN');
      const inserted = await client.query(
        `INSERT INTO conversations (user_a, user_b)
         VALUES ($1, $2)
         ON CONFLICT (user_a, user_b) DO UPDATE SET user_a = conversations.user_a
         RETURNING id`,
        [userA, userB]
      );
      conversationId = inserted.rows[0].id;
      if (attachListingId) {
        await client.query(
          `INSERT INTO conversation_listings (
             conversation_id, listing_id, added_by,
             snapshot_title, snapshot_price, snapshot_category, snapshot_status,
             snapshot_moderation_status, snapshot_is_sold, snapshot_cover_asset_id
           )
           SELECT $1, l.id, $3,
                  l.title, l.price,
                  COALESCE(sc.label || ' / ' || c.label, c.label, l.category_code, ''),
                  l.status, l.moderation_status, l.is_sold,
                  (
                    SELECT m.id
                    FROM listing_media lm
                    JOIN media_assets m ON m.id = lm.asset_id
                    WHERE lm.listing_id = l.id
                    ORDER BY lm.position
                    LIMIT 1
                  )
           FROM listings l
           LEFT JOIN categories c ON c.code = l.category_code
           LEFT JOIN categories sc ON sc.code = l.subcategory_code
           WHERE l.id = $2
           ON CONFLICT DO NOTHING`,
          [conversationId, attachListingId, vkUser.id]
        );
        await client.query('UPDATE conversations SET updated_at = NOW() WHERE id = $1', [
          conversationId,
        ]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    const conversation = await loadOneConversation(conversationId, vkUser.id);
    return reply.code(200).send({ conversation });
  });

  app.get('/api/chats/:id', async (request) => {
    const { vkUser } = await requireVkUser(request);
    await requireParticipant(request.params.id, vkUser.id);
    return { conversation: await loadOneConversation(request.params.id, vkUser.id) };
  });

  app.get('/api/chats/:id/messages', async (request) => {
    const { vkUser } = await requireVkUser(request);
    const conversation = await requireParticipant(request.params.id, vkUser.id);
    const rawAfter = request.query?.after;
    const afterId = rawAfter !== undefined && /^\d{1,18}$/.test(String(rawAfter))
      ? Number(rawAfter)
      : null;
    let rows;
    if (afterId !== null) {
      const result = await pool.query(
        `SELECT * FROM chat_messages
         WHERE conversation_id = $1 AND id > $2
         ORDER BY id ASC
         LIMIT 200`,
        [conversation.id, afterId]
      );
      rows = result.rows;
    } else {
      const result = await pool.query(
        `SELECT * FROM (
           SELECT * FROM chat_messages
           WHERE conversation_id = $1
           ORDER BY id DESC
           LIMIT 100
         ) latest
         ORDER BY id ASC`,
        [conversation.id]
      );
      rows = result.rows;
    }
    await pool.query(
      `UPDATE chat_messages
       SET read_at = NOW()
       WHERE conversation_id = $1 AND sender_id <> $2 AND read_at IS NULL`,
      [conversation.id, vkUser.id]
    );
    return { messages: rows.map(mapMessage) };
  });

  app.post(
    '/api/chats/:id/messages',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          hook: 'preHandler',
          keyGenerator: (request) => `${request.platform || 'anon'}:${request.userId || request.ip}`,
        },
      },
    },
    async (request, reply) => {
      const { vkUser } = await requireVkUser(request);
      const conversation = await requireParticipant(request.params.id, vkUser.id);
      const text = String(request.body?.text ?? '').trim();
      if (!text) throw appErrors.validationField('message', 'Message text is required');
      if (text.length > MAX_MESSAGE_LENGTH) {
        throw appErrors.validationField('message', 'Message is too long');
      }
      const inserted = await pool.query(
        `INSERT INTO chat_messages (conversation_id, sender_id, body)
         VALUES ($1, $2, $3)
         RETURNING *`,
        [conversation.id, vkUser.id, text]
      );
      await pool.query(
        `UPDATE conversations
         SET last_message_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [conversation.id]
      );
      const peerId =
        String(conversation.user_a) === String(vkUser.id)
          ? String(conversation.user_b)
          : String(conversation.user_a);
      const senderName =
        [vkUser.first_name, vkUser.last_name].filter(Boolean).join(' ').trim() ||
        vkUser.username ||
        `id${vkUser.id}`;
      if (vk && typeof vk.messagesSend === 'function' && config.vkAccessToken) {
        const listingResult = await pool
          .query(
            `SELECT l.title FROM conversation_listings cl
             JOIN listings l ON l.id = cl.listing_id
             WHERE cl.conversation_id = $1
             ORDER BY cl.created_at LIMIT 1`,
            [conversation.id]
          )
          .catch(() => ({ rows: [] }));
        const listingTitle = listingResult.rows[0]?.title || '';
        const notification = backendMessages.chatNotifications.newMessage({
          senderName,
          listingTitle,
          body: text,
        });
        void Promise.resolve(
          vk.messagesSend({ userId: peerId, message: notification }, config.vkAccessToken)
        ).catch((error) => {
          request.log?.warn?.({ err: error, peerId }, 'chat VK notification failed');
        });
      }
      return reply.code(201).send({ message: mapMessage(inserted.rows[0]) });
    }
  );

  async function requireAdminOrModerator(request) {
    return auth.requireRole(request, ['admin', 'moderator']);
  }

  app.get('/api/admin/chats', async (request) => {
    await requireAdminOrModerator(request);
    const result = await pool.query(
      `SELECT c.id, c.created_at, c.updated_at, c.last_message_at,
              ua.user_id AS a_id, ua.username AS a_username, ua.first_name AS a_first_name,
              ua.last_name AS a_last_name, ua.photo_url AS a_photo_url,
              ub.user_id AS b_id, ub.username AS b_username, ub.first_name AS b_first_name,
              ub.last_name AS b_last_name, ub.photo_url AS b_photo_url,
              (SELECT COUNT(*)::int FROM chat_messages m WHERE m.conversation_id = c.id) AS message_count,
              lm.id AS last_message_id, lm.body AS last_message_body,
              lm.sender_id AS last_message_sender_id, lm.created_at AS last_message_created_at
       FROM conversations c
       LEFT JOIN users ua ON ua.user_id = c.user_a
       LEFT JOIN users ub ON ub.user_id = c.user_b
       LEFT JOIN LATERAL (
         SELECT id, body, sender_id, created_at
         FROM chat_messages
         WHERE conversation_id = c.id
         ORDER BY id DESC
         LIMIT 1
       ) lm ON TRUE
       ORDER BY COALESCE(lm.created_at, c.created_at) DESC
       LIMIT 100`
    );
    const listings = await loadListingsByConversation(
      pool,
      result.rows.map((row) => row.id),
      signMedia
    );
    const conversations = result.rows.map((row) => ({
      id: Number(row.id),
      participants: [
        {
          id: row.a_id ? String(row.a_id) : String(row.user_a || ''),
          username: row.a_username || '',
          first_name: row.a_first_name || '',
          last_name: row.a_last_name || '',
          photo_url: row.a_photo_url || null,
        },
        {
          id: row.b_id ? String(row.b_id) : String(row.user_b || ''),
          username: row.b_username || '',
          first_name: row.b_first_name || '',
          last_name: row.b_last_name || '',
          photo_url: row.b_photo_url || null,
        },
      ],
      listings: listings.get(String(row.id)) || [],
      messageCount: Number(row.message_count || 0),
      lastMessage: row.last_message_id
        ? {
            id: Number(row.last_message_id),
            senderId: String(row.last_message_sender_id),
            body: row.last_message_body,
            createdAt: row.last_message_created_at,
          }
        : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
    return { conversations };
  });

  app.get('/api/admin/chats/:id/messages', async (request) => {
    await requireAdminOrModerator(request);
    if (!/^\d{1,18}$/.test(String(request.params.id))) throw appErrors.chatNotFound();
    const exists = await pool.query('SELECT id FROM conversations WHERE id = $1', [
      request.params.id,
    ]);
    if (!exists.rows.length) throw appErrors.chatNotFound();
    const result = await pool.query(
      `SELECT * FROM (
         SELECT * FROM chat_messages
         WHERE conversation_id = $1
         ORDER BY id DESC
         LIMIT 200
       ) latest
       ORDER BY id ASC`,
      [request.params.id]
    );
    return { messages: result.rows.map(mapMessage) };
  });
}

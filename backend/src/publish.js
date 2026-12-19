import { backendMessages } from './i18n/ru.js';

export async function loadListingForPublish(pool, listingId) {
  const result = await pool.query(
    `SELECT l.*, u.username AS seller_username, u.first_name AS seller_first_name,
            u.last_name AS seller_last_name,
            c.label AS category_label, sc.label AS subcategory_label
     FROM listings l
     JOIN users u ON u.user_id = l.user_id
     LEFT JOIN categories c ON c.code = l.category_code
     LEFT JOIN categories sc ON sc.code = l.subcategory_code
     WHERE l.id = $1`,
    [listingId]
  );
  return result.rows[0] || null;
}

export function buildVkPostText(listing) {
  const sellerName =
    listing.seller_username || listing.seller_first_name || listing.first_name || 'Продавец';
  const lines = [String(listing.title || '').trim()];
  const description = String(listing.description || '').trim();
  if (description) lines.push('', description);
  lines.push(
    '',
    backendMessages.post.priceLine(listing.price),
    backendMessages.post.categoryLine(
      listing.category_label || listing.category_code || '',
      listing.subcategory_label || null
    ),
    backendMessages.post.phoneLine(listing.phone),
    backendMessages.post.sellerLine(sellerName),
    backendMessages.post.ageLine(listing.age_rating || '0+')
  );
  return lines.join('\n');
}

export function sellerProfileUrl(vkAppId, userId) {
  if (!vkAppId || !userId) return '';
  return `https://vk.com/app${vkAppId}#user=${encodeURIComponent(String(userId))}`;
}
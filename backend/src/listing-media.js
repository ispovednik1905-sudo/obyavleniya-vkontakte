import { isPathInside } from './upload.js';

export const LISTING_IMAGE_LIMIT = 10;

const MIME_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export function mimeToExtension(mimeType) {
  return MIME_EXTENSIONS[String(mimeType || '').toLowerCase()] || 'jpg';
}

export async function loadListingMedia(pool, mediaDirectory, listingId) {
  const result = await pool.query(
    `SELECT m.id, m.file_path, m.mime_type, m.original_name
     FROM listing_media lm
     JOIN media_assets m ON m.id = lm.asset_id
     WHERE lm.listing_id = $1
     ORDER BY lm.position
     LIMIT ${LISTING_IMAGE_LIMIT}`,
    [listingId]
  );
  return result.rows.map((row) => {
    if (!isPathInside(mediaDirectory, row.file_path)) {
      throw new Error('Stored media path is outside MEDIA_DIRECTORY');
    }
    return row;
  });
}
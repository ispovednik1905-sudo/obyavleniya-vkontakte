import type { Listing } from '../types';
import { t } from '../i18n/ru';

function formatAmount(amount: number): string {
  return new Intl.NumberFormat('ru-RU').format(amount);
}

export default function ListingCard({
  listing,
  canMarkSold = false,
  canManage = false,
  marking = false,
  hiding = false,
  deleting = false,
  onMarkSold,
  onHide,
  onDelete,
  onOpen,
  onOpenSeller,
  onContactSeller,
}: {
  listing: Listing;
  canMarkSold?: boolean;
  canManage?: boolean;
  marking?: boolean;
  hiding?: boolean;
  deleting?: boolean;
  onMarkSold?: (listing: Listing) => void;
  onHide?: (listing: Listing) => void;
  onDelete?: (listing: Listing) => void;
  onOpen?: (listing: Listing) => void;
  onOpenSeller?: (sellerId: string) => void;
  onContactSeller?: (listing: Listing) => void;
}) {
  const firstImage = listing.images[0];
  const price = listing.price === null ? t('listing.free') : t('listing.price', { amount: formatAmount(listing.price) });
  const sellerLabel = listing.seller.username
    ? `@${listing.seller.username}`
    : listing.seller.first_name;

  return (
    <article
      className={`listing-card${onOpen ? ' clickable' : ''}`}
      onClick={onOpen ? () => onOpen(listing) : undefined}
      onKeyDown={
        onOpen
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') onOpen(listing);
            }
          : undefined
      }
      role={onOpen ? 'button' : undefined}
      tabIndex={onOpen ? 0 : undefined}
    >
      {firstImage ? (
        <img className="listing-photo" src={firstImage.url} alt={listing.title} loading="lazy" />
      ) : (
        <div className="listing-photo listing-photo-empty" aria-label={t('listing.noPhoto')} />
      )}
      <div className="listing-body">
        <div className="badges">
          {listing.is_sold ? <span className="badge badge-sold">{t('listing.sold')}</span> : null}
          <span className="badge badge-age">{listing.age_rating}</span>
        </div>
        <h3>{listing.title}</h3>
        <p className="price">{price}</p>
        <p className="meta">
          {listing.category.label}
          {listing.subcategory ? ` · ${listing.subcategory.label}` : ''}
        </p>
        <p className="seller">
          {t('listing.seller')}:{' '}
          {onOpenSeller ? (
            <button
              type="button"
              className="seller-link"
              aria-label={t('listing.openSeller')}
              onClick={(event) => {
                event.stopPropagation();
                onOpenSeller(listing.seller.id);
              }}
            >
              {sellerLabel}
            </button>
          ) : (
            sellerLabel
          )}
        </p>
        {onContactSeller ? (
          <button
            type="button"
            className="seller-contact-button"
            onClick={(event) => {
              event.stopPropagation();
              onContactSeller(listing);
            }}
          >
            {t('chats.writeSeller')}
          </button>
        ) : null}
        {canMarkSold && onMarkSold ? (
          <button
            type="button"
            className={`sold-button${listing.is_sold ? ' restore' : ''}`}
            disabled={marking}
            onClick={(event) => {
              event.stopPropagation();
              onMarkSold(listing);
            }}
          >
            {marking
              ? t('listing.markingSold')
              : listing.is_sold
                ? t('listing.markAvailable')
                : t('listing.markSold')}
          </button>
        ) : null}
        {canManage && (onHide || onDelete) ? (
          <div className="card-actions">
            {onHide ? (
              <button
                type="button"
                className="secondary-button"
                disabled={hiding || deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  onHide(listing);
                }}
              >
                {hiding ? t('listing.hiding') : t('listing.hide')}
              </button>
            ) : null}
            {onDelete ? (
              <button
                type="button"
                className="danger-button"
                disabled={hiding || deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  onDelete(listing);
                }}
              >
                {deleting ? t('listing.deleting') : t('listing.delete')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}
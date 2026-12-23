import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  DEMO_MODE,
  deleteListing,
  getMe,
  getSeller,
  hideListing,
  markListingSold,
} from '../api';
import { localizeError, t } from '../i18n/ru';
import type { Listing } from '../types';
import ListingCard from './ListingCard';
import { ListingSkeletonList } from '../components/Skeleton';
import { useToast } from '../components/Toast';
import { currentVkUserId } from '../vk';

type Seller = { id: string; username: string; first_name: string; photo_url: string | null };

export default function ProfilePage({
  userId,
  onOpenListing,
  onOpenSeller,
  onContactSeller,
}: {
  userId?: string;
  onOpenListing: (id: number) => void;
  onOpenSeller?: (sellerId: string) => void;
  onContactSeller?: (sellerId: string) => void;
}) {
  const toast = useToast();
  const ownId = currentVkUserId() || (DEMO_MODE ? '42' : '');
  const targetId = userId || ownId;
  const [seller, setSeller] = useState<Seller | null>(null);
  const [listings, setListings] = useState<Listing[]>([]);
  const [isOwner, setIsOwner] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [markingId, setMarkingId] = useState<number | null>(null);
  const [hidingId, setHidingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (!targetId) {
      setError(t('profile.openVia'));
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await getSeller(targetId);
      setSeller(data.seller);
      setListings(data.listings);
      setIsOwner(Boolean(data.is_owner) || targetId === ownId);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'seller.not_found' && targetId === ownId) {
        const me = await getMe().catch(() => null);
        setSeller({
          id: targetId,
          username: me?.user.username || '',
          first_name: me?.user.first_name || '',
          photo_url: me?.user.photo_url || null,
        });
        setListings([]);
        setIsOwner(true);
      } else {
        setError(localizeError(cause, 'profile.notFound'));
      }
    } finally {
      setLoading(false);
    }
  }, [targetId, ownId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleMarkSold(listing: Listing) {
    setMarkingId(listing.id);
    setError(null);
    const nextSold = !listing.is_sold;
    try {
      const updated = await markListingSold(listing.id, nextSold);
      setListings((current) =>
        current.map((item) =>
          item.id === updated.id ? { ...item, is_sold: Boolean(updated.is_sold) } : item
        )
      );
      toast(t(nextSold ? 'listing.soldDone' : 'listing.availableDone'));
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setMarkingId(null);
    }
  }

  async function handleHide(listing: Listing) {
    if (!window.confirm(t('listing.hideConfirm'))) return;
    setHidingId(listing.id);
    setError(null);
    try {
      await hideListing(listing.id);
      setListings((current) => current.filter((item) => item.id !== listing.id));
      toast(t('listing.hidden'));
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setHidingId(null);
    }
  }

  async function handleDelete(listing: Listing) {
    if (!window.confirm(t('listing.deleteConfirm'))) return;
    setDeletingId(listing.id);
    setError(null);
    try {
      await deleteListing(listing.id);
      setListings((current) => current.filter((item) => item.id !== listing.id));
      toast(t('listing.deleted'));
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <section>
      <h1>{t('profile.title')}</h1>
      {loading ? <ListingSkeletonList count={2} /> : null}
      {error ? <p className="error">{error}</p> : null}
      {seller ? (
        <div className="seller-profile">
          {seller.photo_url ? <img src={seller.photo_url} alt="" /> : <div className="avatar" />}
          <h2>{seller.first_name || t('listing.seller')}</h2>
          {seller.username ? <p>@{seller.username}</p> : null}
          <p>{isOwner ? t('profile.own') : ''}</p>
          <p>{t('profile.count', { count: listings.length })}</p>
          {!isOwner && onContactSeller && seller ? (
            <button
              type="button"
              className="wide"
              onClick={() => onContactSeller(seller.id)}
            >
              {t('chats.writeSeller')}
            </button>
          ) : null}
        </div>
      ) : null}

      {!loading && seller && listings.length === 0 ? <p className="muted">{t('profile.empty')}</p> : null}
      <div className="listing-list">
        {listings.map((listing) => (
          <ListingCard
            key={listing.id}
            listing={listing}
            canMarkSold={isOwner}
            canManage={isOwner}
            marking={markingId === listing.id}
            hiding={hidingId === listing.id}
            deleting={deletingId === listing.id}
            onMarkSold={handleMarkSold}
            onHide={handleHide}
            onDelete={handleDelete}
            onOpen={() => onOpenListing(listing.id)}
            onOpenSeller={onOpenSeller}
            onContactSeller={
              isOwner || !onContactSeller
                ? undefined
                : (listing) => onContactSeller(listing.seller.id)
            }
          />
        ))}
      </div>
    </section>
  );
}
import { useCallback, useEffect, useState } from 'react';
import { DEMO_MODE, getMe } from './api';
import { t } from './i18n/ru';
import SearchPage from './pages/SearchPage';
import CreatePage from './pages/CreatePage';
import ProfilePage from './pages/ProfilePage';
import AdminPage from './pages/AdminPage';
import ListingDetailPage from './pages/ListingDetailPage';
import PrivacyPage from './pages/PrivacyPage';
import SubscriptionGate from './components/SubscriptionGate';
import type { MembershipStatus } from './types';
import { onVkFragmentChange } from './vk';

type Tab = 'search' | 'create' | 'profile' | 'admin';

function readHashParams(): URLSearchParams {
  if (typeof window === 'undefined') return new URLSearchParams();
  return new URLSearchParams(window.location.hash.replace(/^#/, ''));
}

function writeHash(mutate: (params: URLSearchParams) => void, mode: 'push' | 'replace') {
  const params = readHashParams();
  mutate(params);
  const url = new URL(window.location.href);
  url.hash = params.toString() ? `#${params.toString()}` : '';
  const target = `${url.pathname}${url.search}${url.hash}`;
  if (mode === 'push') window.history.pushState({}, '', target);
  else window.history.replaceState({}, '', target);
}

export function readDetailId(): number | null {
  const raw = readHashParams().get('listing');
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function readProfileUserId(): string | undefined {
  const raw = readHashParams().get('user');
  return raw && /^\d{1,30}$/.test(raw) ? raw : undefined;
}

export function openListingHash(id: number) {
  writeHash((params) => {
    params.set('listing', String(id));
  }, 'push');
}

export function clearListingParam() {
  writeHash((params) => {
    params.delete('listing');
  }, 'replace');
}

export function openSellerHash(sellerId: string) {
  writeHash((params) => {
    params.delete('listing');
    params.set('user', sellerId);
  }, 'push');
}

export function initialTab(): Tab {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.has('vk_id')) return 'admin';
  }
  return readProfileUserId() ? 'profile' : 'create';
}

export default function App() {
  const demoMode = DEMO_MODE;
  const [tab, setTab] = useState<Tab>(initialTab);
  const [detailId, setDetailId] = useState<number | null>(() => readDetailId());
  const [profileUserId, setProfileUserId] = useState<string | undefined>(() =>
    readProfileUserId()
  );
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [access, setAccess] = useState<'checking' | 'allowed' | 'blocked'>(
    demoMode ? 'allowed' : 'checking'
  );
  const [membership, setMembership] = useState<MembershipStatus | null>(null);

  useEffect(() => {
    if (demoMode) return;
    let cancelled = false;
    getMe()
      .then((me) => {
        if (cancelled) return;
        const info = me.membership || null;
        setMembership(info);
        const staff = me.role === 'admin' || me.role === 'moderator';
        setAccess(info?.required && !info.isMember && !staff ? 'blocked' : 'allowed');
      })
      .catch(() => {
        if (!cancelled) setAccess('allowed');
      });
    return () => {
      cancelled = true;
    };
  }, [demoMode]);

  useEffect(() => {
    const sync = () => {
      const nextDetail = readDetailId();
      setDetailId(nextDetail);
      const nextUser = readProfileUserId();
      if (nextUser) {
        setProfileUserId(nextUser);
        if (!nextDetail) setTab('profile');
      } else {
        setProfileUserId(undefined);
      }
    };
    const applyLocation = (location: string) => {
      const normalized = String(location || '').replace(/^#/, '');
      const url = new URL(window.location.href);
      url.hash = normalized ? `#${normalized}` : '';
      if (url.hash !== window.location.hash) {
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      }
      sync();
    };
    const unsubscribe = onVkFragmentChange(applyLocation);
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      unsubscribe();
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  const navigate = useCallback((next: Tab) => {
    setDetailId(null);
    setPrivacyOpen(false);
    if (next !== 'profile') setProfileUserId(undefined);
    setTab(next);
    writeHash((params) => {
      params.delete('listing');
      if (next !== 'profile') params.delete('user');
    }, 'replace');
  }, []);

  const openListing = useCallback((id: number) => {
    setDetailId(id);
    openListingHash(id);
  }, []);

  const closeDetail = useCallback(() => {
    setDetailId(null);
    clearListingParam();
  }, []);

  const openSeller = useCallback((sellerId: string) => {
    setDetailId(null);
    setPrivacyOpen(false);
    setProfileUserId(sellerId);
    setTab('profile');
    openSellerHash(sellerId);
  }, []);

  if (access === 'checking') {
    return (
      <div className="app">
        <main>
          <p className="muted">{t('membership.loading')}</p>
        </main>
      </div>
    );
  }

  if (access === 'blocked' && membership) {
    return (
      <div className="app">
        <main>
          <SubscriptionGate membership={membership} onMember={() => setAccess('allowed')} />
        </main>
      </div>
    );
  }

  return (
    <div className="app">
      <nav className="top-nav" aria-label={t('app.name')}>
        <button className={tab === 'search' && !detailId ? 'active' : ''} onClick={() => navigate('search')}>
          {t('nav.search')}
        </button>
        <button className={tab === 'create' && !detailId ? 'active' : ''} onClick={() => navigate('create')}>
          {t('nav.create')}
        </button>
        <button className={tab === 'profile' && !detailId ? 'active' : ''} onClick={() => navigate('profile')}>
          {t('nav.profile')}
        </button>
        <button className={tab === 'admin' && !detailId ? 'active' : ''} onClick={() => navigate('admin')}>
          {t('nav.admin')}
        </button>
      </nav>

      <main>
        {demoMode ? <p className="demo-notice">{t('app.demoNotice')}</p> : null}
        {privacyOpen ? (
          <PrivacyPage onBack={() => setPrivacyOpen(false)} />
        ) : detailId ? (
          <ListingDetailPage id={detailId} onBack={closeDetail} onOpenSeller={openSeller} />
        ) : tab === 'search' ? (
          <SearchPage onOpenListing={openListing} onOpenSeller={openSeller} />
        ) : tab === 'create' ? (
          <CreatePage onOpenPrivacy={() => setPrivacyOpen(true)} />
        ) : tab === 'profile' ? (
          <ProfilePage
            key={profileUserId || 'own'}
            userId={profileUserId}
            onOpenListing={openListing}
            onOpenSeller={openSeller}
          />
        ) : (
          <AdminPage />
        )}
      </main>
    </div>
  );
}

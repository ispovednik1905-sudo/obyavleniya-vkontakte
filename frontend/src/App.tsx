import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEMO_MODE,
  createChat,
  getChatUnreadCount,
  getMe,
  getPublicConfig,
} from './api';
import { localizeError, t } from './i18n/ru';
import SearchPage from './pages/SearchPage';
import CreatePage from './pages/CreatePage';
import ProfilePage from './pages/ProfilePage';
import AdminPage from './pages/AdminPage';
import ListingDetailPage from './pages/ListingDetailPage';
import PrivacyPage from './pages/PrivacyPage';
import ChatsPage from './pages/ChatsPage';
import ChatPage from './pages/ChatPage';
import SubscriptionGate from './components/SubscriptionGate';
import { useToast } from './components/Toast';
import type { AdminRole, Listing, MembershipStatus } from './types';
import { closeVkMiniApp, onVkFragmentChange } from './vk';

type Tab = 'search' | 'create' | 'chats' | 'profile' | 'admin';

type ViewSnapshot = {
  tab: Tab;
  detailId: number | null;
  profileUserId?: string;
  activeChatId: number | null;
  privacyOpen: boolean;
};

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
  const toast = useToast();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [detailId, setDetailId] = useState<number | null>(() => readDetailId());
  const [profileUserId, setProfileUserId] = useState<string | undefined>(() =>
    readProfileUserId()
  );
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [activeChatId, setActiveChatId] = useState<number | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [role, setRole] = useState<AdminRole>(null);
  const [groupUrl, setGroupUrl] = useState('');
  const [access, setAccess] = useState<'checking' | 'allowed' | 'blocked'>(
    demoMode ? 'allowed' : 'checking'
  );
  const [membership, setMembership] = useState<MembershipStatus | null>(null);

  const viewRef = useRef<ViewSnapshot>({
    tab,
    detailId,
    profileUserId,
    activeChatId,
    privacyOpen,
  });
  viewRef.current = { tab, detailId, profileUserId, activeChatId, privacyOpen };
  const historyRef = useRef<ViewSnapshot[]>([]);

  const rememberView = useCallback(() => {
    const current = viewRef.current;
    const history = historyRef.current;
    const last = history[history.length - 1];
    if (
      last &&
      last.tab === current.tab &&
      last.detailId === current.detailId &&
      last.profileUserId === current.profileUserId &&
      last.activeChatId === current.activeChatId &&
      last.privacyOpen === current.privacyOpen
    ) {
      return;
    }
    history.push({ ...current });
    if (history.length > 50) history.shift();
  }, []);

  useEffect(() => {
    if (demoMode) return;
    let cancelled = false;
    getMe()
      .then((me) => {
        if (cancelled) return;
        const info = me.membership || null;
        setMembership(info);
        setRole(me.role || null);
        const staff = me.role === 'admin' || me.role === 'moderator';
        setAccess(info?.required && !info.isMember && !staff ? 'blocked' : 'allowed');
      })
      .catch(() => {
        if (!cancelled) setAccess('allowed');
      });
    getPublicConfig()
      .then((config) => {
        if (!cancelled) setGroupUrl(config.vkGroupUrl || '');
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [demoMode]);

  const refreshUnread = useCallback(async () => {
    if (demoMode) {
      setUnreadCount(0);
      return;
    }
    try {
      const data = await getChatUnreadCount();
      setUnreadCount(Math.max(0, Number(data.unread) || 0));
    } catch {
      // Unread badge refresh must not break the app.
    }
  }, [demoMode]);

  useEffect(() => {
    if (access !== 'allowed') return;
    void refreshUnread();
    const timer = window.setInterval(() => void refreshUnread(), 10_000);
    return () => window.clearInterval(timer);
  }, [access, refreshUnread]);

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

  const applyView = useCallback((view: ViewSnapshot) => {
    setTab(view.tab);
    setDetailId(view.detailId);
    setProfileUserId(view.profileUserId);
    setActiveChatId(view.activeChatId);
    setPrivacyOpen(view.privacyOpen);
    writeHash((params) => {
      params.delete('listing');
      params.delete('user');
      if (view.detailId) params.set('listing', String(view.detailId));
      if (view.tab === 'profile' && view.profileUserId) params.set('user', view.profileUserId);
    }, 'replace');
  }, []);

  const navigate = useCallback(
    (next: Tab) => {
      rememberView();
      setDetailId(null);
      setActiveChatId(null);
      setPrivacyOpen(false);
      if (next !== 'profile') setProfileUserId(undefined);
      setTab(next);
      writeHash((params) => {
        params.delete('listing');
        if (next !== 'profile') params.delete('user');
      }, 'replace');
    },
    [rememberView]
  );

  const openListing = useCallback(
    (id: number) => {
      rememberView();
      setActiveChatId(null);
      setDetailId(id);
      openListingHash(id);
    },
    [rememberView]
  );

  const openSeller = useCallback(
    (sellerId: string) => {
      rememberView();
      setActiveChatId(null);
      setDetailId(null);
      setPrivacyOpen(false);
      setProfileUserId(sellerId);
      setTab('profile');
      openSellerHash(sellerId);
    },
    [rememberView]
  );

  const openChat = useCallback(
    (conversationId: number) => {
      rememberView();
      setActiveChatId(conversationId);
      setDetailId(null);
      setPrivacyOpen(false);
      setTab('chats');
      void refreshUnread();
    },
    [rememberView, refreshUnread]
  );

  const closeChat = useCallback(() => {
    setActiveChatId(null);
    setTab('chats');
    void refreshUnread();
  }, [refreshUnread]);

  const openPrivacy = useCallback(() => {
    rememberView();
    setPrivacyOpen(true);
  }, [rememberView]);

  const goBack = useCallback(() => {
    const previous = historyRef.current.pop();
    if (previous) {
      applyView(previous);
      return;
    }
    if (viewRef.current.privacyOpen) {
      setPrivacyOpen(false);
      return;
    }
    if (viewRef.current.activeChatId) {
      setActiveChatId(null);
      setTab('chats');
      void refreshUnread();
      return;
    }
    if (viewRef.current.detailId) {
      setDetailId(null);
      clearListingParam();
      return;
    }
    if (viewRef.current.tab !== 'create') {
      setTab('create');
      writeHash((params) => {
        params.delete('listing');
        params.delete('user');
      }, 'replace');
    }
  }, [applyView, refreshUnread]);

  const leaveToGroup = useCallback(async () => {
    const closed = await closeVkMiniApp();
    if (!closed && groupUrl) {
      window.open(groupUrl, '_blank', 'noopener,noreferrer');
    }
  }, [groupUrl]);

  const contactSellerForListing = useCallback(
    async (listing: Listing) => {
      try {
        const data = await createChat({ listingId: listing.id });
        openChat(data.conversation.id);
      } catch (cause) {
        toast(localizeError(cause), 'error');
      }
    },
    [openChat, toast]
  );

  const contactSellerByPeer = useCallback(
    async (peerId: string) => {
      try {
        const data = await createChat({ peerId });
        openChat(data.conversation.id);
      } catch (cause) {
        toast(localizeError(cause), 'error');
      }
    },
    [openChat, toast]
  );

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

  const hasAdminToken =
    typeof window !== 'undefined' && Boolean(localStorage.getItem('obyavleniya-vk-admin-token'));
  const showAdmin = role === 'admin' || role === 'moderator' || hasAdminToken || tab === 'admin';

  return (
    <div className="app">
      <nav className="top-nav" aria-label={t('app.name')}>
        <button
          className={tab === 'search' && !detailId && !activeChatId ? 'active' : ''}
          onClick={() => navigate('search')}
        >
          {t('nav.search')}
        </button>
        <button
          className={tab === 'create' && !detailId && !activeChatId ? 'active' : ''}
          onClick={() => navigate('create')}
        >
          {t('nav.create')}
        </button>
        <button
          className={tab === 'chats' && !detailId && !activeChatId ? 'active' : ''}
          onClick={() => navigate('chats')}
        >
          {t('nav.chats')}
          {unreadCount > 0 ? (
            <span className="nav-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>
          ) : null}
        </button>
        <button
          className={tab === 'profile' && !detailId && !activeChatId ? 'active' : ''}
          onClick={() => navigate('profile')}
        >
          {t('nav.profile')}
        </button>
        {showAdmin ? (
          <button
            className={tab === 'admin' && !detailId && !activeChatId ? 'active' : ''}
            onClick={() => navigate('admin')}
          >
            {t('nav.admin')}
          </button>
        ) : null}
      </nav>

      <div className="app-toolbar">
        <button type="button" className="secondary-button" onClick={goBack}>
          {t('nav.back')}
        </button>
        <button type="button" className="secondary-button" onClick={() => void leaveToGroup()}>
          {t('nav.toGroup')}
        </button>
      </div>

      <main>
        {demoMode ? <p className="demo-notice">{t('app.demoNotice')}</p> : null}
        {privacyOpen ? (
          <PrivacyPage onBack={() => setPrivacyOpen(false)} />
        ) : activeChatId ? (
          <ChatPage
            conversationId={activeChatId}
            onBack={closeChat}
            onOpenListing={openListing}
            onRead={refreshUnread}
          />
        ) : detailId ? (
          <ListingDetailPage
            id={detailId}
            onBack={goBack}
            onOpenSeller={openSeller}
            onContactSeller={contactSellerForListing}
          />
        ) : tab === 'search' ? (
          <SearchPage
            onOpenListing={openListing}
            onOpenSeller={openSeller}
            onContactSeller={contactSellerForListing}
          />
        ) : tab === 'create' ? (
          <CreatePage onOpenPrivacy={openPrivacy} />
        ) : tab === 'chats' ? (
          <ChatsPage onOpenChat={openChat} />
        ) : tab === 'profile' ? (
          <ProfilePage
            key={profileUserId || 'own'}
            userId={profileUserId}
            onOpenListing={openListing}
            onOpenSeller={openSeller}
            onContactSeller={contactSellerByPeer}
          />
        ) : (
          <AdminPage />
        )}
      </main>
    </div>
  );
}

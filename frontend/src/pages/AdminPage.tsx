import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { adminRequest, getAdminChatMessages, getAdminMe } from '../api';
import { localizeError, t } from '../i18n/ru';
import type {
  AdminAction,
  AdminCategory,
  AdminChatConversation,
  AdminMe,
  AdminSettings,
  AdminStats,
  AdminUser,
  ChatMessage,
  Complaint,
  ListingDetail,
  ModerationRule,
  PublicationWindow,
  VkIdStatus,
} from '../types';

type Tab =
  | 'stats'
  | 'moderation'
  | 'complaints'
  | 'chats'
  | 'categories'
  | 'rules'
  | 'users'
  | 'actions';

const TOKEN_KEY = 'obyavleniya-vk-admin-token';

export default function AdminPage() {
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY) || '');
  const [tokenInput, setTokenInput] = useState('');
  const [me, setMe] = useState<AdminMe | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('moderation');

  const [queue, setQueue] = useState<ListingDetail[]>([]);
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [maxTokenInput, setMaxTokenInput] = useState('');
  const [maxChatIdInput, setMaxChatIdInput] = useState('');
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null);
  const [publicationWindowForm, setPublicationWindowForm] = useState<PublicationWindow>({
    enabled: true,
    start: '08:00',
    end: '20:00',
    timezone: 'Asia/Krasnoyarsk',
  });
  const [vkId, setVkId] = useState<VkIdStatus | null>(null);
  const [vkIdAuthUrl, setVkIdAuthUrl] = useState<string | null>(null);
  const [categories, setCategories] = useState<AdminCategory[]>([]);
  const [rules, setRules] = useState<ModerationRule[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [actions, setActions] = useState<AdminAction[]>([]);
  const [adminChats, setAdminChats] = useState<AdminChatConversation[]>([]);
  const [selectedAdminChat, setSelectedAdminChat] = useState<number | null>(null);
  const [adminChatMessages, setAdminChatMessages] = useState<ChatMessage[]>([]);

  const loadMe = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const info = await getAdminMe(token || null);
      setMe(info);
    } catch (cause) {
      setMe(null);
      setError(localizeError(cause, 'admin.loginError'));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const vkIdResult = params.get('vk_id');
    if (!vkIdResult) return;
    if (vkIdResult === 'connected') {
      setSettingsNotice(t('admin.vkId.callbackConnected'));
      setTab('stats');
    } else if (vkIdResult === 'denied') {
      setSettingsNotice(t('admin.vkId.callbackDenied'));
    } else {
      setSettingsNotice(t('admin.vkId.callbackError'));
    }
    params.delete('vk_id');
    const query = params.toString();
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
    );
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  const loadTab = useCallback(async () => {
    if (!me) return;
    setError(null);
    try {
      if (tab === 'moderation') {
        const data = await adminRequest<{ listings: ListingDetail[] }>(token || null, '/moderation/queue');
        setQueue(data.listings);
      } else if (tab === 'complaints') {
        const data = await adminRequest<{ complaints: Complaint[] }>(token || null, '/admin/complaints');
        setComplaints(data.complaints);
      } else if (tab === 'stats') {
        const [statsData, settingsData, vkIdStatus] = await Promise.all([
          adminRequest<AdminStats>(token || null, '/admin/stats'),
          adminRequest<AdminSettings>(token || null, '/admin/settings'),
          adminRequest<VkIdStatus>(token || null, '/admin/vk-id/status'),
        ]);
        setStats(statsData);
        setSettings(settingsData);
        setMaxChatIdInput(settingsData.maxCrosspost.chatId || '');
        if (settingsData.publicationWindow) {
          setPublicationWindowForm(settingsData.publicationWindow);
        }
        setVkId(vkIdStatus);
      } else if (tab === 'categories') {
        const data = await adminRequest<{ categories: AdminCategory[] }>(token || null, '/admin/categories');
        setCategories(data.categories);
      } else if (tab === 'rules') {
        const data = await adminRequest<{ rules: ModerationRule[] }>(token || null, '/admin/moderation-rules');
        setRules(data.rules);
      } else if (tab === 'users') {
        const data = await adminRequest<{ users: AdminUser[] }>(token || null, '/admin/users');
        setUsers(data.users);
      } else if (tab === 'chats') {
        const data = await adminRequest<{ conversations: AdminChatConversation[] }>(
          token || null,
          '/admin/chats'
        );
        setAdminChats(data.conversations);
      } else if (tab === 'actions') {
        const data = await adminRequest<{ actions: AdminAction[] }>(token || null, '/admin/actions');
        setActions(data.actions);
      }
    } catch (cause) {
      setError(localizeError(cause, 'admin.loginError'));
    }
  }, [tab, me, token]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  function saveToken(event: FormEvent) {
    event.preventDefault();
    const value = tokenInput.trim();
    localStorage.setItem(TOKEN_KEY, value);
    setToken(value);
    setTokenInput('');
  }

  function logout() {
    localStorage.removeItem(TOKEN_KEY);
    setToken('');
    setMe(null);
  }

  async function act(path: string, method = 'POST', body?: unknown): Promise<boolean> {
    setError(null);
    try {
      await adminRequest(token || null, path, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      await loadTab();
      return true;
    } catch (cause) {
      setError(localizeError(cause));
      return false;
    }
  }

  async function startVkIdAuth() {
    setError(null);
    setSettingsNotice(null);
    try {
      const data = await adminRequest<{ url: string }>(token || null, '/admin/vk-id/start', {
        method: 'POST',
      });
      setVkIdAuthUrl(data.url);
      setSettingsNotice(t('admin.vkId.connectStarted'));
      window.open(data.url, '_blank', 'noopener,noreferrer');
      void loadTab();
    } catch (cause) {
      setError(localizeError(cause));
    }
  }

  async function disconnectVkId() {
    const ok = await act('/admin/vk-id/disconnect', 'POST');
    if (ok) setVkIdAuthUrl(null);
  }

  async function saveMaxSettings(event: FormEvent) {
    event.preventDefault();
    setSettingsNotice(null);
    const payload: Record<string, unknown> = {};
    if (maxTokenInput.trim()) payload.maxBotToken = maxTokenInput.trim();
    if (maxChatIdInput.trim()) payload.maxPublishChatId = maxChatIdInput.trim();
    if (!Object.keys(payload).length) {
      setError(t('admin.settings.maxEmpty'));
      return;
    }
    const ok = await act('/admin/settings', 'PATCH', payload);
    if (ok) {
      setMaxTokenInput('');
      setSettingsNotice(t('admin.settings.maxSaved'));
    }
  }

  async function savePublicationWindow(event: FormEvent) {
    event.preventDefault();
    setSettingsNotice(null);
    const ok = await act('/admin/settings', 'PATCH', {
      publicationWindow: publicationWindowForm,
    });
    if (ok) setSettingsNotice(t('admin.settings.windowSaved'));
  }

  if (loading) return <p className="muted">{t('common.loading')}</p>;

  if (!me) {
    return (
      <section>
        <h1>{t('admin.loginTitle')}</h1>
        <p className="muted">{t('admin.loginHint')}</p>
        <form className="sync-form" onSubmit={saveToken}>
          <input
            value={tokenInput}
            onChange={(event) => setTokenInput(event.target.value)}
            placeholder={t('admin.tokenPlaceholder')}
            type="password"
          />
          <button type="submit">{t('admin.login')}</button>
        </form>
        {error ? <p className="error">{error}</p> : null}
      </section>
    );
  }

  if (!me.role) {
    return (
      <section>
        <h1>{t('admin.title')}</h1>
        <p className="error">{t('admin.noRights')}</p>
        {me.vkUserId ? <p className="muted">{t('admin.currentId', { id: me.vkUserId })}</p> : null}
        <form className="sync-form" onSubmit={saveToken}>
          <input
            value={tokenInput}
            onChange={(event) => setTokenInput(event.target.value)}
            placeholder={t('admin.tokenPlaceholder')}
            type="password"
          />
          <button type="submit">{t('admin.login')}</button>
        </form>
        {error ? <p className="error">{error}</p> : null}
      </section>
    );
  }

  const isAdmin = me.role === 'admin';
  const tabs: Tab[] = isAdmin
    ? ['stats', 'moderation', 'complaints', 'chats', 'categories', 'rules', 'users', 'actions']
    : ['moderation', 'complaints', 'chats'];

  async function toggleAdminChat(conversationId: number) {
    if (selectedAdminChat === conversationId) {
      setSelectedAdminChat(null);
      setAdminChatMessages([]);
      return;
    }
    try {
      const data = await getAdminChatMessages(token || null, conversationId);
      setSelectedAdminChat(conversationId);
      setAdminChatMessages(data.messages);
    } catch (cause) {
      setError(localizeError(cause, 'admin.loginError'));
    }
  }

  return (
    <section>
      <div className="admin-header">
        <div>
          <h1>{t('admin.title')}</h1>
          <p className="muted">
            {t(me.via === 'token' ? 'admin.via.token' : 'admin.via.vk')}
            {me.vkUserId ? ` · ${t('admin.currentId', { id: me.vkUserId })}` : ''}
          </p>
        </div>
        <button type="button" className="secondary-button" onClick={logout}>
          {t('admin.logout')}
        </button>
      </div>

      <div className="admin-tabs">
        {tabs.map((item) => (
          <button
            key={item}
            type="button"
            className={tab === item ? 'active' : ''}
            onClick={() => setTab(item)}
          >
            {t(`admin.tabs.${item}`)}
          </button>
        ))}
      </div>

      <details className="admin-help" open>
        <summary>{t('admin.help.title')}</summary>
        <ul>
          <li>
            <strong>{t('admin.tabs.stats')}:</strong> {t('admin.help.stats')}
          </li>
          <li>
            <strong>{t('admin.tabs.moderation')}:</strong> {t('admin.help.moderation')}
          </li>
          <li>
            <strong>{t('admin.tabs.complaints')}:</strong> {t('admin.help.complaints')}
          </li>
          <li>
            <strong>{t('admin.tabs.categories')}:</strong> {t('admin.help.categories')}
          </li>
          <li>
            <strong>{t('admin.tabs.rules')}:</strong> {t('admin.help.rules')}
          </li>
          <li>
            <strong>{t('admin.tabs.users')}:</strong> {t('admin.help.users')}
          </li>
          <li>
            <strong>{t('admin.tabs.chats')}:</strong> {t('admin.help.chats')}
          </li>
          <li>
            <strong>{t('admin.tabs.actions')}:</strong> {t('admin.help.actions')}
          </li>
        </ul>
      </details>

      {error ? <p className="error">{error}</p> : null}

      {tab === 'stats' && stats ? (
        <div className="sync-list">
          <div className="sync-rule">
            <p>{t('admin.stats.listings')}: {Object.entries(stats.listings).map(([k, v]) => `${k}=${v}`).join(', ') || '0'}</p>
            <p>{t('admin.stats.complaints')}: {stats.complaints}</p>
            <p>{t('admin.stats.queuePending')}: {stats.queue.pending}</p>
            <p>{t('admin.stats.queueFailed')}: {stats.queue.failed}</p>
            <p>{t('admin.stats.maxCrosspost')}: {stats.maxCrosspostEnabled ? t('common.yes') : t('common.no')}</p>
            {typeof stats.vkApiCallsMonth === 'number' ? (
              <p>
                {t('admin.stats.vkApiUsage', {
                  calls: stats.vkApiCallsMonth,
                  limit: stats.vkApiMonthlyLimit ?? 10000,
                })}
              </p>
            ) : null}
          </div>
          {settings ? (
            <div className="sync-rule">
              <h3>{t('admin.settings.title')}</h3>
              <p className="muted">
                {t('admin.settings.maxConfigured')}:{' '}
                {settings.maxCrosspost.configured ? t('common.yes') : t('common.no')}
              </p>
              {!settings.maxCrosspost.configured ? (
                <p className="muted">{t('admin.settings.maxNotConfigured')}</p>
              ) : null}
              <p className="muted">{t('admin.settings.maxHelp')}</p>
              <form className="sync-form" onSubmit={(event) => void saveMaxSettings(event)}>
                <input
                  type="password"
                  autoComplete="off"
                  value={maxTokenInput}
                  onChange={(event) => setMaxTokenInput(event.target.value)}
                  placeholder={
                    settings.maxCrosspost.tokenConfigured
                      ? t('admin.settings.maxTokenStoredPlaceholder')
                      : t('admin.settings.maxTokenPlaceholder')
                  }
                  aria-label={t('admin.settings.maxTokenLabel')}
                />
                <input
                  value={maxChatIdInput}
                  onChange={(event) => setMaxChatIdInput(event.target.value)}
                  placeholder={t('admin.settings.maxChatIdPlaceholder')}
                  aria-label={t('admin.settings.maxChatIdLabel')}
                />
                <button type="submit">{t('admin.settings.maxSave')}</button>
              </form>
              {settingsNotice ? <p className="success">{settingsNotice}</p> : null}
              <label className="check">
                <input
                  type="checkbox"
                  checked={settings.maxCrosspost.enabled}
                  disabled={!settings.maxCrosspost.configured}
                  onChange={(event) => {
                    void act('/admin/settings', 'PATCH', {
                      maxCrosspostEnabled: event.target.checked,
                    });
                  }}
                />
                <span>{t('admin.settings.maxToggle')}</span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={settings.autoModeration.enabled}
                  onChange={(event) => {
                    void act('/admin/settings', 'PATCH', {
                      autoModerationEnabled: event.target.checked,
                    });
                  }}
                />
                <span>{t('admin.settings.autoModerationToggle')}</span>
              </label>
              <h4>{t('admin.settings.windowTitle')}</h4>
              <form className="sync-form" onSubmit={(event) => void savePublicationWindow(event)}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={publicationWindowForm.enabled}
                    onChange={(event) =>
                      setPublicationWindowForm({
                        ...publicationWindowForm,
                        enabled: event.target.checked,
                      })
                    }
                  />
                  <span>{t('admin.settings.windowEnabled')}</span>
                </label>
                <input
                  type="time"
                  required
                  value={publicationWindowForm.start}
                  aria-label={t('admin.settings.windowStart')}
                  onChange={(event) =>
                    setPublicationWindowForm({ ...publicationWindowForm, start: event.target.value })
                  }
                />
                <input
                  type="time"
                  required
                  value={publicationWindowForm.end}
                  aria-label={t('admin.settings.windowEnd')}
                  onChange={(event) =>
                    setPublicationWindowForm({ ...publicationWindowForm, end: event.target.value })
                  }
                />
                <input
                  required
                  value={publicationWindowForm.timezone}
                  aria-label={t('admin.settings.windowTimezone')}
                  onChange={(event) =>
                    setPublicationWindowForm({
                      ...publicationWindowForm,
                      timezone: event.target.value,
                    })
                  }
                />
                <p className="muted">{t('admin.settings.windowHint')}</p>
                <button type="submit">{t('admin.settings.windowSave')}</button>
              </form>
            </div>
          ) : null}
          {vkId ? (
            <div className="sync-rule">
              <h3>{t('admin.vkId.title')}</h3>
              <p className="muted">{t('admin.vkId.help')}</p>
              <p className="muted">
                {t('admin.vkId.status')}:{' '}
                {vkId.connected
                  ? t('admin.vkId.connected')
                  : vkId.status === 'reconnect_required'
                    ? t('admin.vkId.reconnect')
                    : t('admin.vkId.disconnected')}
              </p>
              {vkId.configured ? (
                <>
                  {vkId.connected && vkId.vkUserId ? (
                    <p className="muted">{t('admin.vkId.userId', { id: vkId.vkUserId })}</p>
                  ) : null}
                  {vkId.scope ? (
                    <p className="muted">{t('admin.vkId.scope', { scope: vkId.scope })}</p>
                  ) : null}
                  {vkId.missingScopes?.length ? (
                    <p className="error">
                      {t('admin.vkId.missingScopes', { scopes: vkId.missingScopes.join(', ') })}
                    </p>
                  ) : null}
                  {vkId.expiresAt ? (
                    <p className="muted">
                      {t('admin.vkId.expires', { date: new Date(vkId.expiresAt).toLocaleString('ru-RU') })}
                    </p>
                  ) : null}
                  <p className="muted">{t('admin.vkId.redirect', { uri: vkId.redirectUri })}</p>
                  <p className="muted">{t('admin.vkId.scopes', { scopes: vkId.scopes })}</p>
                  <div className="sync-actions">
                    <button type="button" onClick={() => void startVkIdAuth()}>
                      {vkId.connected ? t('admin.vkId.reconnectButton') : t('admin.vkId.connect')}
                    </button>
                    {vkId.connected ? (
                      <button
                        type="button"
                        className="danger-button"
                        onClick={() => void disconnectVkId()}
                      >
                        {t('admin.vkId.disconnect')}
                      </button>
                    ) : null}
                  </div>
                  {vkIdAuthUrl ? (
                    <p className="muted">
                      {t('admin.vkId.openLink')}{' '}
                      <a href={vkIdAuthUrl} target="_blank" rel="noreferrer">
                        {t('admin.vkId.openLinkButton')}
                      </a>
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="muted">{t('admin.vkId.notConfigured')}</p>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === 'moderation' ? (
        <section>
          <h2>{t('moderation.title')}</h2>
          {queue.length === 0 ? <p className="muted">{t('moderation.queueEmpty')}</p> : null}
          <div className="moderation-list">
            {queue.map((listing) => (
              <article key={listing.id} className="moderation-card">
                <div className="moderation-head">
                  <h3>{listing.title}</h3>
                  <span className="badge badge-age">{listing.age_rating}</span>
                </div>
                <p className="price">
                  {listing.price === null ? t('listing.free') : `${listing.price} ₽`}
                </p>
                <p>{listing.description}</p>
                <p className="muted">
                  {t('moderation.phone')}: {listing.phone} · {listing.seller.first_name}
                </p>
                {listing.moderation_reason ? (
                  <p className="muted">{t('moderation.reason')}: {listing.moderation_reason}</p>
                ) : null}
                <div className="sync-actions">
                  <button type="button" onClick={() => void act(`/moderation/${listing.id}/approve`)}>
                    {t('moderation.approve')}
                  </button>
                  <button
                    type="button"
                    className="danger-button"
                    onClick={() => {
                      const reason = window.prompt(t('moderation.reason'), '');
                      if (reason === null) return;
                      void act(`/moderation/${listing.id}/reject`, 'POST', { reason });
                    }}
                  >
                    {t('moderation.reject')}
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => void act(`/moderation/${listing.id}/hide`)}
                  >
                    {t('moderation.hide')}
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {tab === 'complaints' ? (
        <section>
          <h2>{t('complaints.title')}</h2>
          {complaints.length === 0 ? <p className="muted">{t('complaints.empty')}</p> : null}
          <div className="sync-logs">
            {complaints.map((complaint) => (
              <article key={complaint.id} className="sync-log">
                <strong>#{complaint.listing_id} {complaint.title}</strong>
                <p>
                  {t('complaints.reporter')}: {complaint.reporter_platform}/{complaint.reporter_id}
                </p>
                <p>{t('complaints.reason')}: {complaint.reason || '—'}</p>
                <p>{t('complaints.status')}: {complaint.status}/{complaint.moderation_status}</p>
                <time>{new Date(complaint.created_at).toLocaleString('ru-RU')}</time>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {tab === 'categories' ? (
        <section>
          <h2>{t('categories.title')}</h2>
          <form
            className="sync-form"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              void act('/admin/categories', 'POST', {
                code: String(form.get('code') || '').trim(),
                label: String(form.get('label') || '').trim(),
                parentCode: String(form.get('parentCode') || '').trim() || null,
                sort: Number(form.get('sort') || 0),
                ageRating: String(form.get('ageRating') || '0+'),
                moderationMode: form.get('strict') ? 'strict' : 'normal',
              });
              event.currentTarget.reset();
            }}
          >
            <input name="code" placeholder={t('categories.code')} required />
            <input name="label" placeholder={t('categories.label')} required />
            <input name="parentCode" placeholder={t('categories.parent')} />
            <input name="sort" type="number" min="0" placeholder={t('categories.sort')} />
            <select name="ageRating" defaultValue="0+">
              {['0+', '6+', '12+', '16+', '18+'].map((rating) => (
                <option key={rating} value={rating}>{rating}</option>
              ))}
            </select>
            <label className="check">
              <input name="strict" type="checkbox" />
              {t('categories.mode.strict')}
            </label>
            <button type="submit">{t('categories.add')}</button>
          </form>
          <div className="category-list">
            {categories.map((category) => (
              <div key={category.code} className={`category-row${category.parentCode ? ' child' : ''}`}>
                <div>
                  <strong>{category.label}</strong>
                  <code>{category.code}</code>
                </div>
                <span className="muted">{category.ageRating} · {category.moderationMode}</span>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() =>
                    void act(`/admin/categories/${encodeURIComponent(category.code)}`, 'PATCH', {
                      enabled: !category.enabled,
                    })
                  }
                >
                  {category.enabled ? t('common.disable') : t('common.enable')}
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {tab === 'rules' ? (
        <section>
          <h2>{t('rules.title')}</h2>
          <form
            className="sync-form"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              void act('/admin/moderation-rules', 'POST', {
                code: String(form.get('code') || '').trim(),
                kind: String(form.get('kind') || 'term'),
                value: String(form.get('value') || '').trim(),
                action: String(form.get('action') || 'review'),
              });
              event.currentTarget.reset();
            }}
          >
            <input name="code" placeholder={t('rules.code')} required />
            <select name="kind" defaultValue="term">
              <option value="term">{t('rules.kind.term')}</option>
              <option value="regex">{t('rules.kind.regex')}</option>
              <option value="category">{t('rules.kind.category')}</option>
            </select>
            <input name="value" placeholder={t('rules.value')} required />
            <select name="action" defaultValue="review">
              <option value="review">{t('rules.action.review')}</option>
              <option value="reject">{t('rules.action.reject')}</option>
            </select>
            <button type="submit">{t('rules.add')}</button>
          </form>
          <div className="sync-logs">
            {rules.map((rule) => (
              <article key={rule.id} className="sync-log">
                <strong>{rule.code}</strong>
                <p>{rule.kind}: {rule.value} → {rule.action}</p>
                <button
                  type="button"
                  className="danger-button"
                  onClick={() => {
                    if (window.confirm(t('rules.deleteConfirm', { code: rule.code }))) {
                      void act(`/admin/moderation-rules/${rule.id}`, 'DELETE');
                    }
                  }}
                >
                  {t('common.delete')}
                </button>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {tab === 'users' ? (
        <section>
          <h2>{t('admin.users.title')}</h2>
          <form
            className="sync-form"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              void act('/admin/users', 'POST', {
                vkUserId: String(form.get('vkUserId') || '').trim(),
                role: String(form.get('role') || 'moderator'),
              });
              event.currentTarget.reset();
            }}
          >
            <input name="vkUserId" placeholder={t('admin.users.vkId')} required pattern="\d+" />
            <select name="role" defaultValue="moderator">
              <option value="moderator">{t('admin.role.moderator')}</option>
              <option value="admin">{t('admin.role.admin')}</option>
            </select>
            <button type="submit">{t('admin.users.add')}</button>
          </form>
          <div className="sync-logs">
            {users.map((user) => (
              <article key={user.vkUserId} className="sync-log">
                <strong>{user.vkUserId}</strong>
                <p>{user.role}</p>
                <button
                  type="button"
                  className="danger-button"
                  onClick={() => {
                    if (window.confirm(t('admin.users.deleteConfirm', { id: user.vkUserId }))) {
                      void act(`/admin/users/${encodeURIComponent(user.vkUserId)}`, 'DELETE');
                    }
                  }}
                >
                  {t('common.delete')}
                </button>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {tab === 'chats' ? (
        <section>
          <h2>{t('admin.chats.title')}</h2>
          {adminChats.length === 0 ? <p className="muted">{t('admin.chats.empty')}</p> : null}
          <div className="sync-logs">
            {adminChats.map((chat) => {
              const names = chat.participants
                .map((participant) => {
                  const full = [participant.first_name, participant.last_name]
                    .filter(Boolean)
                    .join(' ')
                    .trim();
                  return full || (participant.username ? `@${participant.username}` : `id${participant.id}`);
                })
                .join(' ↔ ');
              const open = selectedAdminChat === chat.id;
              return (
                <article key={chat.id} className="sync-log">
                  <strong>#{chat.id}: {names}</strong>
                  <p className="muted">
                    {t('admin.chats.listings')}:{' '}
                    {chat.listings.length
                      ? chat.listings.map((item) => item.title).join(', ')
                      : '—'}
                  </p>
                  <p className="muted">{t('admin.chats.messages', { count: chat.messageCount })}</p>
                  {chat.lastMessage ? <p>{chat.lastMessage.body}</p> : null}
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => void toggleAdminChat(chat.id)}
                  >
                    {open ? t('admin.chats.close') : t('admin.chats.open')}
                  </button>
                  {open ? (
                    <div className="admin-chat-messages">
                      {adminChatMessages.map((message) => (
                        <div key={message.id} className="admin-chat-message">
                          <small>
                            {message.senderId} · {new Date(message.createdAt).toLocaleString('ru-RU')}
                          </small>
                          {message.body}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      {tab === 'actions' ? (
        <section>
          <h2>{t('admin.actions.title')}</h2>
          {actions.length === 0 ? <p className="muted">{t('admin.actions.empty')}</p> : null}
          <div className="sync-logs">
            {actions.map((action) => (
              <article key={action.id} className="sync-log">
                <strong>{action.action}</strong>
                <p>{action.actor_id} · {action.entity} {action.entity_id || ''}</p>
                <time>{new Date(action.created_at).toLocaleString('ru-RU')}</time>
              </article>
            ))}
          </div>
        </section>
      ) : null}
    </section>
  );
}


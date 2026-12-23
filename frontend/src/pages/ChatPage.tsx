import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { getChat, getChatMessages, sendChatMessage } from '../api';
import { localizeError, t } from '../i18n/ru';
import type { ChatConversation, ChatMessage } from '../types';
import { currentVkUserId } from '../vk';

const POLL_INTERVAL_MS = 3000;

function formatAmount(amount: number): string {
  return new Intl.NumberFormat('ru-RU').format(amount);
}

function peerName(peer: ChatConversation['peer']): string {
  const full = [peer.first_name, peer.last_name].filter(Boolean).join(' ').trim();
  return full || (peer.username ? `@${peer.username}` : `id${peer.id}`);
}

function formatMessageTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay
    ? date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
}

export default function ChatPage({
  conversationId,
  onBack,
  onOpenListing,
  onRead,
}: {
  conversationId: number;
  onBack: () => void;
  onOpenListing: (listingId: number) => void;
  onRead?: () => void;
}) {
  const ownId = currentVkUserId();
  const [conversation, setConversation] = useState<ChatConversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastIdRef = useRef(0);
  const endRef = useRef<HTMLDivElement | null>(null);

  const appendMessages = useCallback(
    (incoming: ChatMessage[]) => {
      if (!incoming.length) return;
      setMessages((current) => {
        const known = new Set(current.map((item) => item.id));
        const fresh = incoming.filter((item) => !known.has(item.id));
        if (!fresh.length) return current;
        const merged = [...current, ...fresh].sort((a, b) => a.id - b.id);
        lastIdRef.current = merged[merged.length - 1]?.id || lastIdRef.current;
        return merged;
      });
      onRead?.();
    },
    [onRead]
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setMessages([]);
    lastIdRef.current = 0;
    Promise.all([getChat(conversationId), getChatMessages(conversationId)])
      .then(([chatData, messageData]) => {
        if (cancelled) return;
        setConversation(chatData.conversation);
        const list = messageData.messages;
        lastIdRef.current = list[list.length - 1]?.id || 0;
        setMessages(list);
        onRead?.();
      })
      .catch((cause) => {
        if (!cancelled) setError(localizeError(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, onRead]);

  useEffect(() => {
    if (loading || error) return;
    let active = true;
    let inFlight = false;
    const poll = async () => {
      if (!active || inFlight) return;
      inFlight = true;
      try {
        const data = await getChatMessages(conversationId, lastIdRef.current);
        if (active) appendMessages(data.messages);
      } catch {
        // Polling errors are ignored; the next tick retries.
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [conversationId, loading, error, appendMessages]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  async function send(event: FormEvent) {
    event.preventDefault();
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      const data = await sendChatMessage(conversationId, body);
      setText('');
      appendMessages([data.message]);
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="chat-page">
      <div className="chat-header">
        <button type="button" className="secondary-button" onClick={onBack}>
          {t('chats.back')}
        </button>
        <div className="chat-peer">
          {conversation ? (
            <>
              <span className="chat-avatar">
                {conversation.peer.photo_url ? (
                  <img src={conversation.peer.photo_url} alt="" />
                ) : (
                  <span className="avatar" />
                )}
              </span>
              <span>
                <strong>{peerName(conversation.peer)}</strong>
                {conversation.peer.username ? (
                  <small className="muted">@{conversation.peer.username}</small>
                ) : null}
              </span>
            </>
          ) : (
            <strong>{t('chats.title')}</strong>
          )}
        </div>
      </div>

      {conversation?.listings.length ? (
        <div className="chat-listings">
          {conversation.listings.map((listing) => {
            const statusLabel = listing.isSold
              ? t('listing.sold')
              : listing.available
                ? t('chats.listingActive')
                : t('chats.listingUnavailable');
            return (
              <article
                key={listing.attachmentId}
                className={`chat-listing-card${listing.available ? '' : ' unavailable'}`}
              >
                {listing.coverUrl ? (
                  <img src={listing.coverUrl} alt={listing.title} />
                ) : (
                  <div className="chat-listing-cover-empty" aria-label={t('listing.noPhoto')} />
                )}
                <div className="chat-listing-info">
                  <strong>{listing.title}</strong>
                  <span className="chat-listing-price">
                    {listing.price === null
                      ? t('listing.free')
                      : t('listing.price', { amount: formatAmount(listing.price) })}
                  </span>
                  {listing.category ? (
                    <small className="muted">{listing.category}</small>
                  ) : null}
                  <span
                    className={`badge${
                      listing.isSold
                        ? ' badge-sold'
                        : listing.available
                          ? ' badge-admin'
                          : ' badge-unavailable'
                    }`}
                  >
                    {statusLabel}
                  </span>
                </div>
                {listing.available && listing.id !== null ? (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => onOpenListing(listing.id as number)}
                  >
                    {t('chats.openListing')}
                  </button>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : null}

      {loading ? <p className="muted">{t('app.loading')}</p> : null}
      {error ? <p className="error">{error}</p> : null}

      <div className="chat-messages">
        {!loading && !messages.length ? <p className="muted">{t('chats.noMessages')}</p> : null}
        {messages.map((message) => {
          const own = Boolean(ownId) && String(message.senderId) === String(ownId);
          return (
            <div key={message.id} className={`chat-message${own ? ' own' : ''}`}>
              <p>{message.body}</p>
              <small>{formatMessageTime(message.createdAt)}</small>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>

      <form className="chat-form" onSubmit={(event) => void send(event)}>
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={t('chats.placeholder')}
          maxLength={2000}
          aria-label={t('chats.placeholder')}
          disabled={sending || loading}
        />
        <button type="submit" disabled={sending || loading || !text.trim()}>
          {sending ? t('chats.sending') : t('chats.send')}
        </button>
      </form>
    </section>
  );
}

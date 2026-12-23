import { useEffect, useState } from 'react';
import { getChats } from '../api';
import { localizeError, t } from '../i18n/ru';
import type { ChatConversation } from '../types';
import { ListingSkeletonList } from '../components/Skeleton';

function peerName(peer: ChatConversation['peer']): string {
  const full = [peer.first_name, peer.last_name].filter(Boolean).join(' ').trim();
  return full || (peer.username ? `@${peer.username}` : `id${peer.id}`);
}

export default function ChatsPage({ onOpenChat }: { onOpenChat: (conversationId: number) => void }) {
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const data = await getChats();
        if (!cancelled) {
          setConversations(data.conversations);
          setError(null);
        }
      } catch (cause) {
        if (!cancelled) setError(localizeError(cause));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    const timer = window.setInterval(load, 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <section>
      <h1>{t('chats.title')}</h1>
      {loading ? <ListingSkeletonList count={2} /> : null}
      {error ? <p className="error">{error}</p> : null}
      {!loading && !error && conversations.length === 0 ? (
        <p className="muted">{t('chats.empty')}</p>
      ) : null}
      <div className="chat-list">
        {conversations.map((conversation) => (
          <button
            key={conversation.id}
            type="button"
            className="chat-list-item"
            onClick={() => onOpenChat(conversation.id)}
          >
            <span className="chat-avatar">
              {conversation.peer.photo_url ? (
                <img src={conversation.peer.photo_url} alt="" />
              ) : (
                <span className="avatar" />
              )}
            </span>
            <span className="chat-list-body">
              <strong>{peerName(conversation.peer)}</strong>
              {conversation.peer.username ? (
                <small className="muted">@{conversation.peer.username}</small>
              ) : null}
              {conversation.listings.length ? (
                <small className="muted">
                  {t('chats.listings', {
                    titles: conversation.listings.map((item) => item.title).join(', '),
                  })}
                </small>
              ) : null}
              {conversation.lastMessage ? (
                <small className="chat-last-message">{conversation.lastMessage.body}</small>
              ) : (
                <small className="muted">{t('chats.noMessages')}</small>
              )}
            </span>
            {conversation.unreadCount > 0 ? (
              <span className="chat-unread-badge">
                {conversation.unreadCount > 99 ? '99+' : conversation.unreadCount}
              </span>
            ) : null}
          </button>
        ))}
      </div>
    </section>
  );
}

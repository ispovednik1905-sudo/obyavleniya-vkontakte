import { useState } from 'react';
import { checkMembership } from '../api';
import { t } from '../i18n/ru';
import type { MembershipStatus } from '../types';
import { joinVkGroup } from '../vk';

export default function SubscriptionGate({
  membership,
  onMember,
}: {
  membership: MembershipStatus;
  onMember: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const groupName = membership.groupName || '';
  const groupUrl = membership.groupUrl || '';

  async function refreshMembership() {
    setError(null);
    try {
      const result = await checkMembership();
      if (result.isMember) {
        onMember();
        return true;
      }
      if (result.checkFailed) setError(t('membership.checkFailed'));
      else setNotice(t('membership.notYet'));
      return false;
    } catch {
      setError(t('membership.checkFailed'));
      return false;
    }
  }

  async function subscribe() {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const groupId = membership.groupId;
      let joined = false;
      if (groupId) joined = await joinVkGroup(groupId);
      if (!joined && groupUrl) window.open(groupUrl, '_blank', 'noopener,noreferrer');
      if (!joined) setNotice(t('membership.openHint'));
      await refreshMembership();
    } finally {
      setBusy(false);
    }
  }

  async function recheck() {
    setBusy(true);
    setNotice(null);
    try {
      await refreshMembership();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="subscription-gate">
      <h2>{t('membership.title')}</h2>
      <p>{t('membership.description', { name: groupName || t('membership.defaultName') })}</p>
      <div className="subscription-gate__actions">
        <button type="button" onClick={() => void subscribe()} disabled={busy}>
          {busy ? t('membership.checking') : t('membership.subscribe')}
        </button>
        <button type="button" className="secondary" onClick={() => void recheck()} disabled={busy}>
          {t('membership.check')}
        </button>
      </div>
      {groupUrl ? (
        <p className="muted">
          <a href={groupUrl} target="_blank" rel="noreferrer">
            {t('membership.openCommunity')}
          </a>
        </p>
      ) : null}
      {notice ? <p className="muted">{notice}</p> : null}
      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}

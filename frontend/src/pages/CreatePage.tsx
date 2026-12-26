import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ApiError,
  DEMO_MODE,
  createListing,
  getCategories,
  getListingStatus,
  getMe,
  getPublicConfig,
  newClientRequestId,
  uploadFile,
} from '../api';
import { localizeError, t } from '../i18n/ru';
import type { Category, PublicationWindow } from '../types';
import { useToast } from '../components/Toast';

type Phase = 'idle' | 'uploading' | 'publishing';
type Photo = { file: File; url: string };

const MAX_PHOTOS = 10;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_UPLOAD_DIMENSION = 2000;

function delay(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function timezoneLabel(timeZone?: string): string {
  if (!timeZone) return '';
  if (timeZone === 'Asia/Krasnoyarsk') return t('publication.timezone.krasnoyarsk');
  return timeZone;
}

function formatScheduled(iso: string, timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      timeZone: timeZone || undefined,
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .format(date)
      .replace(',', ' в');
  } catch {
    return date.toLocaleString('ru-RU');
  }
}

async function compressImage(file: File): Promise<File> {
  if (
    typeof document === 'undefined' ||
    typeof createImageBitmap !== 'function' ||
    !/^image\/(jpeg|png|webp)$/i.test(file.type)
  ) {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_UPLOAD_DIMENSION / Math.max(bitmap.width, bitmap.height));
    if (scale >= 1 && file.size <= 1_500_000) {
      bitmap.close?.();
      return file;
    }
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) {
      bitmap.close?.();
      return file;
    }
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.85)
    );
    if (!blob || blob.size >= file.size) return file;
    const name = file.name.replace(/\.[^.]+$/, '') || 'photo';
    return new File([blob], `${name}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  }
}

export default function CreatePage({ onOpenPrivacy }: { onOpenPrivacy: () => void }) {
  const toast = useToast();
  const [categories, setCategories] = useState<Category[]>([]);
  const [privacyVersion, setPrivacyVersion] = useState('');
  const [publicationWindow, setPublicationWindow] = useState<PublicationWindow | null>(null);
  const [categoryCode, setCategoryCode] = useState('');
  const [subcategoryCode, setSubcategoryCode] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [isFree, setIsFree] = useState(false);
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [phase, setPhase] = useState<Phase>('idle');
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const photosRef = useRef<Photo[]>([]);
  const uploadedAssets = useRef(new Map<string, string>());
  const clientRequestId = useRef(newClientRequestId());
  const attemptStarted = useRef(false);

  photosRef.current = photos;

  useEffect(() => {
    if (!attemptStarted.current) return;
    clientRequestId.current = newClientRequestId();
    attemptStarted.current = false;
  }, [categoryCode, subcategoryCode, title, description, price, isFree, phone, photos]);

  useEffect(() => {
    getCategories()
      .then(setCategories)
      .catch((cause) => setError(localizeError(cause)));
    getPublicConfig()
      .then((config) => {
        setPrivacyVersion(config.privacyVersion);
        setPublicationWindow(config.publicationWindow || null);
      })
      .catch(() => setPrivacyVersion(''));
    getMe()
      .then((me) => setUsername(me.user.username || ''))
      .catch(() => setUsername(''));
  }, []);

  useEffect(
    () => () => {
      photosRef.current.forEach((photo) => URL.revokeObjectURL(photo.url));
    },
    []
  );

  const selectedCategory = categories.find((category) => category.code === categoryCode);
  const busy = phase !== 'idle';

  function addPhotos(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files || []);
    event.target.value = '';
    if (!selected.length) return;
    if (selected.some((file) => file.size > MAX_FILE_BYTES)) {
      toast(t('create.fileTooLarge'), 'error');
      return;
    }
    const available = MAX_PHOTOS - photos.length;
    if (selected.length > available) toast(t('create.photoLimit'), 'error');
    const accepted = selected.slice(0, available).map((file) => ({
      file,
      url: URL.createObjectURL(file),
    }));
    setPhotos((current) => [...current, ...accepted]);
  }

  function removePhoto(photo: Photo) {
    URL.revokeObjectURL(photo.url);
    uploadedAssets.current.delete(photo.url);
    setPhotos((current) => current.filter((item) => item !== photo));
  }

  function rotateRequestId() {
    clientRequestId.current = newClientRequestId();
    attemptStarted.current = false;
  }

  function resetForm() {
    photos.forEach((photo) => URL.revokeObjectURL(photo.url));
    uploadedAssets.current.clear();
    setPhotos([]);
    setTitle('');
    setDescription('');
    setPrice('');
    setPhone('');
    setConsent(false);
    setIsFree(false);
    setSubcategoryCode('');
    rotateRequestId();
  }

  async function waitForPublication(id: number) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const status = await getListingStatus(id);
      if (
        status.status === 'published' ||
        status.status === 'failed' ||
        status.status === 'blocked' ||
        status.scheduled_publish_at ||
        (status.status === 'pending' && status.moderation_status === 'pending')
      ) {
        return status;
      }
      await delay(1500);
    }
    return null;
  }

  async function uploadWithRetry(file: File): Promise<{ assetId: string }> {
    try {
      return await uploadFile(file);
    } catch (cause) {
      if (cause instanceof ApiError && (cause.code === 'network' || cause.code === 'server.error')) {
        await delay(1000);
        return uploadFile(file);
      }
      throw cause;
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (phase !== 'idle') return;
    setError(null);
    setNotice(null);
    if (!consent) {
      setError(t('create.consentRequired'));
      return;
    }
    const priceValue = isFree ? null : Number(price);
    if (!isFree && (priceValue === null || !Number.isFinite(priceValue) || priceValue < 0)) {
      setError(t('create.priceInvalid'));
      return;
    }
    if (!categoryCode) {
      setError(t('errors.validation.category'));
      return;
    }

    try {
      attemptStarted.current = true;
      setPhase('uploading');
      setUploadProgress(photos.length ? { current: 1, total: photos.length } : null);
      const imageAssetIds: string[] = [];
      for (const [index, photo] of photos.entries()) {
        if (photo.file.size > MAX_FILE_BYTES) throw new ApiError('media.size', 'Image is too large');
        setUploadProgress({ current: index + 1, total: photos.length });
        let assetId = uploadedAssets.current.get(photo.url);
        if (!assetId) {
          const prepared = await compressImage(photo.file);
          const uploaded = await uploadWithRetry(prepared);
          assetId = uploaded.assetId;
          uploadedAssets.current.set(photo.url, assetId);
        }
        imageAssetIds.push(assetId);
      }
      setUploadProgress(null);

      setPhase('publishing');
      const result = await createListing({
        title: title.trim(),
        description: description.trim(),
        price: priceValue,
        categoryCode,
        subcategoryCode: subcategoryCode || null,
        phone: phone.trim(),
        phoneConsent: true,
        privacyVersion,
        clientRequestId: clientRequestId.current,
        imageAssetIds,
      });

      if (DEMO_MODE) {
        toast(t('create.demoSuccess'));
        resetForm();
        return;
      }

      if (result.moderation_status === 'pending') {
        setNotice(t('create.moderationPending'));
        resetForm();
        return;
      }

      const status = await waitForPublication(result.id);
      if (status?.status === 'published') {
        toast(t('create.published'));
        resetForm();
        return;
      }
      if (status?.scheduled_publish_at) {
        toast(
          t('create.scheduled', {
            time: formatScheduled(status.scheduled_publish_at, publicationWindow?.timezone),
            timezone: timezoneLabel(publicationWindow?.timezone),
          })
        );
        resetForm();
        return;
      }
      if (!status) {
        setError(t('create.publishingDelayed'));
        return;
      }
      if (status.moderation_status === 'rejected') {
        rotateRequestId();
        setError(t('errors.listing.rejected'));
      } else if (status.status === 'failed') {
        setError(t('create.failedRetry'));
      } else {
        setError(t('create.failed'));
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'listing.rejected') {
        rotateRequestId();
      }
      setError(localizeError(cause, 'create.error'));
    } finally {
      setUploadProgress(null);
      setPhase('idle');
    }
  }

  return (
    <section>
      <h1>{t('create.title')}</h1>
      {publicationWindow?.enabled ? (
        <p className="sync-notice">
          {t('publication.windowNotice', {
            start: publicationWindow.start,
            end: publicationWindow.end,
            timezone: timezoneLabel(publicationWindow.timezone),
          })}
        </p>
      ) : null}
      <form className="create-form" onSubmit={submit}>
        <select
          required
          value={categoryCode}
          aria-label={t('create.categoryPlaceholder')}
          onChange={(event) => {
            setCategoryCode(event.target.value);
            setSubcategoryCode('');
          }}
        >
          <option value="">{t('create.categoryPlaceholder')}</option>
          {categories.map((category) => (
            <option key={category.code} value={category.code}>
              {category.label}
            </option>
          ))}
        </select>

        {selectedCategory && selectedCategory.children.length ? (
          <select
            value={subcategoryCode}
            aria-label={t('create.subcategoryPlaceholder')}
            onChange={(event) => setSubcategoryCode(event.target.value)}
          >
            <option value="">{t('create.subcategoryPlaceholder')}</option>
            {selectedCategory.children.map((child) => (
              <option key={child.code} value={child.code}>
                {child.label}
              </option>
            ))}
          </select>
        ) : null}

        <input
          required
          maxLength={200}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={t('create.titlePlaceholder')}
        />
        <textarea
          required
          maxLength={3000}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={t('create.descriptionPlaceholder')}
        />
        <span className="counter">{t('create.descriptionCounter', { count: description.length })}</span>

        <label className="check">
          <input
            type="checkbox"
            checked={isFree}
            onChange={(event) => {
              setIsFree(event.target.checked);
              setPrice('');
            }}
          />
          {t('create.free')}
        </label>
        {!isFree ? (
          <input
            required
            type="number"
            min="0"
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            placeholder={t('create.pricePlaceholder')}
          />
        ) : null}

        <input
          required
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          placeholder={t('create.phonePlaceholder')}
        />
        <input value={username ? `@${username}` : t('create.usernamePlaceholder')} disabled />

        <div className="photo-picker">
          <label className="photo-button">
            {t('create.photos')}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              hidden
              onChange={addPhotos}
            />
          </label>
          <span className="counter">{t('create.photosCounter', { count: photos.length })}</span>
        </div>
        {photos.some((photo) => photo.file.type === 'image/gif') ? (
          <p className="muted">{t('create.gifWarning')}</p>
        ) : null}
        {photos.length ? (
          <div className="photo-previews">
            {photos.map((photo) => (
              <div className="photo-preview" key={photo.url}>
                <img src={photo.url} alt="" />
                <button
                  type="button"
                  className="remove-photo"
                  aria-label={t('create.removePhoto')}
                  onClick={() => removePhoto(photo)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <div className="consent">
          <label className="check">
            <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
            <span>{t('create.consent')}</span>
          </label>
          <button type="button" className="link-button" onClick={onOpenPrivacy}>
            {t('create.consentLink')}
          </button>
        </div>

        {notice ? <p className="sync-notice">{notice}</p> : null}
        {error ? <p className="error">{error}</p> : null}
        {phase === 'uploading' ? (
          <p className="muted">
            {uploadProgress
              ? t('create.uploadingProgress', {
                  current: uploadProgress.current,
                  total: uploadProgress.total,
                })
              : t('create.uploading')}
          </p>
        ) : null}
        {phase === 'publishing' ? <p className="muted">{t('create.publishing')}</p> : null}

        <button type="submit" disabled={busy}>
          {phase === 'idle' ? t('create.submit') : phase === 'uploading' ? t('create.uploading') : t('create.publishing')}
        </button>
      </form>
    </section>
  );
}
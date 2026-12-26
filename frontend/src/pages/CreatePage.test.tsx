import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../api', () => {
  class ApiError extends Error {
    code: string;

    constructor(code: string, message: string) {
      super(message);
      this.name = 'ApiError';
      this.code = code;
    }
  }

  return {
    ApiError,
    DEMO_MODE: false,
    createListing: vi.fn(),
    getCategories: vi.fn(),
    getListingStatus: vi.fn(),
    getMe: vi.fn(),
    getPublicConfig: vi.fn(),
    newClientRequestId: vi.fn(),
    uploadFile: vi.fn(),
  };
});

import * as api from '../api';
import { t } from '../i18n/ru';
import CreatePage from './CreatePage';

let requestCounter = 0;

beforeEach(() => {
  vi.clearAllMocks();
  requestCounter = 0;
  vi.mocked(api.newClientRequestId).mockImplementation(() => {
    requestCounter += 1;
    return `req-${requestCounter}`;
  });
  vi.mocked(api.getCategories).mockResolvedValue([
    { code: 'electronics', label: 'Электроника', children: [] },
  ]);
  vi.mocked(api.getPublicConfig).mockResolvedValue({
    privacyVersion: '2026-12-01',
    categoriesVersion: '1',
    vkAppId: 123456,
    maxCrosspostEnabled: false,
  });
  vi.mocked(api.getMe).mockResolvedValue({
    user: { id: '42', username: 'seller', first_name: 'Ivan', last_name: '', photo_url: null },
    role: null,
  });
  vi.mocked(api.uploadFile).mockResolvedValue({ assetId: 'asset-1' });
});

function renderPage() {
  return render(<CreatePage onOpenPrivacy={() => {}} />);
}

async function fillForm() {
  await waitFor(() => {
    const select = screen.getByLabelText(t('create.categoryPlaceholder'));
    expect(select.querySelectorAll('option').length).toBeGreaterThan(1);
  });
  fireEvent.change(screen.getByLabelText(t('create.categoryPlaceholder')), {
    target: { value: 'electronics' },
  });
  fireEvent.change(screen.getByPlaceholderText(t('create.titlePlaceholder')), {
    target: { value: 'Телефон' },
  });
  fireEvent.change(screen.getByPlaceholderText(t('create.descriptionPlaceholder')), {
    target: { value: 'Описание' },
  });
  fireEvent.change(screen.getByPlaceholderText(t('create.pricePlaceholder')), {
    target: { value: '1000' },
  });
  fireEvent.change(screen.getByPlaceholderText(t('create.phonePlaceholder')), {
    target: { value: '+79000000000' },
  });
  fireEvent.click(screen.getAllByRole('checkbox')[1]);
}

describe('CreatePage clientRequestId lifecycle', () => {
  it('keeps the id on a clean network retry, shows pending moderation and resets the form', async () => {
    vi.mocked(api.createListing)
      .mockRejectedValueOnce(new api.ApiError('network', 'offline'))
      .mockResolvedValueOnce({ id: 5, status: 'pending', moderation_status: 'pending' });

    renderPage();
    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: t('create.submit') }));
    await screen.findByText(t('errors.network'));

    fireEvent.click(screen.getByRole('button', { name: t('create.submit') }));
    await screen.findByText(t('create.moderationPending'));

    expect(api.createListing).toHaveBeenCalledTimes(2);
    const first = vi.mocked(api.createListing).mock.calls[0][0];
    const second = vi.mocked(api.createListing).mock.calls[1][0];
    expect(second.clientRequestId).toBe(first.clientRequestId);
    expect(api.getListingStatus).not.toHaveBeenCalled();
    expect(
      (screen.getByPlaceholderText(t('create.titlePlaceholder')) as HTMLInputElement).value
    ).toBe('');
  });

  it('rotates the id when the form changes after an attempted submit', async () => {
    vi.mocked(api.createListing).mockRejectedValue(new api.ApiError('network', 'offline'));

    renderPage();
    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: t('create.submit') }));
    await screen.findByText(t('errors.network'));

    fireEvent.change(screen.getByPlaceholderText(t('create.titlePlaceholder')), {
      target: { value: 'Другой заголовок' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('create.submit') }));
    await waitFor(() => expect(api.createListing).toHaveBeenCalledTimes(2));

    const first = vi.mocked(api.createListing).mock.calls[0][0];
    const second = vi.mocked(api.createListing).mock.calls[1][0];
    expect(second.clientRequestId).not.toBe(first.clientRequestId);
  });

  it('rotates the id immediately when the listing is rejected', async () => {
    vi.mocked(api.createListing)
      .mockRejectedValueOnce(new api.ApiError('listing.rejected', 'rejected'))
      .mockRejectedValueOnce(new api.ApiError('network', 'offline'));

    renderPage();
    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: t('create.submit') }));
    await screen.findByText(t('errors.listing.rejected'));

    fireEvent.click(screen.getByRole('button', { name: t('create.submit') }));
    await waitFor(() => expect(api.createListing).toHaveBeenCalledTimes(2));

    const first = vi.mocked(api.createListing).mock.calls[0][0];
    const second = vi.mocked(api.createListing).mock.calls[1][0];
    expect(second.clientRequestId).not.toBe(first.clientRequestId);
  });

  it('rotates the id when the publication status reports rejection', async () => {
    vi.mocked(api.createListing).mockResolvedValue({
      id: 9,
      status: 'pending',
      moderation_status: 'approved',
    });
    vi.mocked(api.getListingStatus).mockResolvedValue({
      id: 9,
      status: 'blocked',
      sync_status: 'pending',
      moderation_status: 'rejected',
      moderation_reason: 'manual',
      published: false,
      max_published: false,
      scheduled_publish_at: null,
    });

    renderPage();
    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: t('create.submit') }));
    await screen.findByText(t('errors.listing.rejected'));

    vi.mocked(api.createListing).mockResolvedValueOnce({
      id: 10,
      status: 'pending',
      moderation_status: 'pending',
    });
    fireEvent.click(screen.getByRole('button', { name: t('create.submit') }));
    await screen.findByText(t('create.moderationPending'));

    expect(api.createListing).toHaveBeenCalledTimes(2);
    const first = vi.mocked(api.createListing).mock.calls[0][0];
    const second = vi.mocked(api.createListing).mock.calls[1][0];
    expect(second.clientRequestId).not.toBe(first.clientRequestId);
  });
});

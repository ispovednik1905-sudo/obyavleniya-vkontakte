import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ListingCard from './ListingCard';
import type { Listing } from '../types';

const listing: Listing = {
  id: 1,
  title: 'Тестовое объявление',
  price: 1000,
  category: { code: 'electronics', label: 'Электроника' },
  subcategory: null,
  phone: '+7 900 000-00-00',
  images: [],
  is_sold: false,
  age_rating: '0+',
  created_at: '2026-12-23T00:00:00.000Z',
  seller: { id: '573238112', username: 'id573238112', first_name: 'Александр', photo_url: null },
};

describe('ListingCard seller link', () => {
  it('opens the seller profile when clicking @username without opening the listing', async () => {
    const onOpenSeller = vi.fn();
    const onOpen = vi.fn();
    render(<ListingCard listing={listing} onOpenSeller={onOpenSeller} onOpen={onOpen} />);

    const sellerButton = screen.getByRole('button', { name: 'Открыть профиль продавца' });
    expect(sellerButton).toHaveTextContent('@id573238112');
    await userEvent.click(sellerButton);

    expect(onOpenSeller).toHaveBeenCalledWith('573238112');
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('renders plain seller text when no seller navigation handler is provided', () => {
    render(<ListingCard listing={listing} onOpen={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Открыть профиль продавца' })).toBeNull();
    expect(screen.getByText(/@id573238112/)).toBeInTheDocument();
  });
});

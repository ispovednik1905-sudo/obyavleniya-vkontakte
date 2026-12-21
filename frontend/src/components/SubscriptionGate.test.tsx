import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  checkMembership: vi.fn(),
}));
const vkMock = vi.hoisted(() => ({
  joinVkGroup: vi.fn(),
}));

vi.mock('../api', () => apiMock);
vi.mock('../vk', () => vkMock);

import SubscriptionGate from './SubscriptionGate';

describe('SubscriptionGate', () => {
  beforeEach(() => {
    apiMock.checkMembership.mockReset();
    vkMock.joinVkGroup.mockReset();
  });

  const membership = {
    required: true,
    isMember: false,
    groupId: 240920529,
    groupName: 'bazar_krasnoyarsk',
    groupUrl: 'https://vk.com/club240920529',
  };

  it('calls onMember when the membership check succeeds', async () => {
    apiMock.checkMembership.mockResolvedValue({ ...membership, isMember: true });
    const onMember = vi.fn();
    render(<SubscriptionGate membership={membership} onMember={onMember} />);

    expect(screen.getByText(/bazar_krasnoyarsk/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Я подписался' }));
    await waitFor(() => expect(onMember).toHaveBeenCalledTimes(1));
  });

  it('joins the VK group and shows a notice when subscription is not found yet', async () => {
    vkMock.joinVkGroup.mockResolvedValue(true);
    apiMock.checkMembership.mockResolvedValue({ ...membership, isMember: false });
    const onMember = vi.fn();
    render(<SubscriptionGate membership={membership} onMember={onMember} />);

    await userEvent.click(screen.getByRole('button', { name: 'Подписаться' }));
    await waitFor(() => expect(vkMock.joinVkGroup).toHaveBeenCalledWith(240920529));
    expect(await screen.findByText(/Подписка пока не найдена/)).toBeInTheDocument();
    expect(onMember).not.toHaveBeenCalled();
  });

  it('shows an error when membership check fails', async () => {
    apiMock.checkMembership.mockResolvedValue({ ...membership, checkFailed: true });
    render(<SubscriptionGate membership={membership} onMember={vi.fn()} />);

    await userEvent.click(screen.getByRole('button', { name: 'Я подписался' }));
    expect(await screen.findByText(/Не удалось проверить подписку/)).toBeInTheDocument();
  });
});

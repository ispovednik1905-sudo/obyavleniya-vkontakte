import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@vkontakte/vk-bridge', () => ({
  default: {
    send: vi.fn(async () => ({})),
    subscribe: vi.fn(() => () => {}),
  },
}));

import {
  clearListingParam,
  initialTab,
  openListingHash,
  openSellerHash,
  readDetailId,
  readProfileUserId,
} from './App';

describe('hash navigation', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/?vk_user_id=42&sign=abc&vk_ts=123');
  });

  it('opens a listing through the hash only and keeps launch params in search', () => {
    openListingHash(123);
    expect(window.location.hash).toBe('#listing=123');
    expect(window.location.search).toBe('?vk_user_id=42&sign=abc&vk_ts=123');
    expect(readDetailId()).toBe(123);

    clearListingParam();
    expect(window.location.hash).toBe('');
    expect(readDetailId()).toBe(null);
    expect(window.location.search).toBe('?vk_user_id=42&sign=abc&vk_ts=123');
  });

  it('reads initial profile and listing ids from the hash', () => {
    window.history.replaceState({}, '', '/#listing=7&user=55');
    expect(readDetailId()).toBe(7);
    expect(readProfileUserId()).toBe('55');
  });

  it('opens a seller profile via #user= and drops any listing hash', () => {
    openListingHash(10);
    openSellerHash('55');
    expect(readDetailId()).toBe(null);
    expect(readProfileUserId()).toBe('55');
    expect(window.location.hash).toBe('#user=55');
    expect(window.location.search).toBe('?vk_user_id=42&sign=abc&vk_ts=123');
  });

  it('ignores malformed listing ids and user ids', () => {
    window.history.replaceState({}, '', '/#listing=abc&user=not-a-number');
    expect(readDetailId()).toBe(null);
    expect(readProfileUserId()).toBeUndefined();
  });

  it('opens the admin tab when returning from VK ID OAuth and create tab by default', () => {
    window.history.replaceState({}, '', '/?vk_id=connected');
    expect(initialTab()).toBe('admin');
    window.history.replaceState({}, '', '/?vk_id=denied');
    expect(initialTab()).toBe('admin');
    window.history.replaceState({}, '', '/');
    expect(initialTab()).toBe('create');
    window.history.replaceState({}, '', '/#user=42');
    expect(initialTab()).toBe('profile');
    window.history.replaceState({}, '', '/?vk_user_id=42&sign=abc');
    expect(initialTab()).toBe('create');
  });
});

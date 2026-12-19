import { beforeEach, describe, expect, it, vi } from 'vitest';

const bridgeMock = vi.hoisted(() => ({
  send: vi.fn(async (_method?: string, _params?: unknown) => ({})),
  subscribe: vi.fn((_callback: (event: any) => void) => () => {}),
}));

vi.mock('@vkontakte/vk-bridge', () => ({ default: bridgeMock }));

describe('VK launch params snapshot', () => {
  beforeEach(() => {
    vi.resetModules();
    bridgeMock.send.mockResolvedValue({});
    window.history.replaceState({}, '', '/?vk_user_id=42&sign=abc&vk_ts=123');
  });

  it('keeps the original launch params after history.pushState changes the search', async () => {
    const vk = await import('./vk');
    const original = vk.vkAuthHeaders()['X-VK-Launch-Params'];
    expect(original).toContain('vk_user_id=42');
    expect(vk.isVkLaunch()).toBe(true);
    expect(vk.currentVkUserId()).toBe('42');

    window.history.pushState({}, '', '/?listing=1');
    expect(window.location.search).toBe('?listing=1');
    expect(vk.vkAuthHeaders()['X-VK-Launch-Params']).toBe(original);
    expect(vk.isVkLaunch()).toBe(true);
    expect(vk.currentVkUserId()).toBe('42');
  });

  it('does not treat a URL without VK launch params as a VK launch even after module load', async () => {
    window.history.replaceState({}, '', '/?listing=1');
    const vk = await import('./vk');
    expect(vk.isVkLaunch()).toBe(false);
    expect(vk.vkAuthHeaders()).toEqual({});
  });
});

describe('VK theme helper', () => {
  beforeEach(() => {
    delete document.documentElement.dataset.vkTheme;
  });

  it('maps VK scheme and appearance values to light/dark theme', async () => {
    const { applyVkTheme } = await import('./vk');
    expect(applyVkTheme({ scheme: 'space_gray' })).toBe('dark');
    expect(document.documentElement.dataset.vkTheme).toBe('dark');
    expect(applyVkTheme({ appearance: 'dark' })).toBe('dark');
    expect(applyVkTheme({ scheme: 'bright_light', appearance: 'light' })).toBe('light');
    expect(document.documentElement.dataset.vkTheme).toBe('light');
  });

  it('subscribes to VKWebAppUpdateConfig and reads VKWebAppGetConfig', async () => {
    const { initVkTheme } = await import('./vk');
    bridgeMock.send.mockResolvedValueOnce({ scheme: 'space_gray' });
    const listeners: Array<(event: any) => void> = [];
    bridgeMock.subscribe.mockImplementationOnce((callback: (event: any) => void) => {
      listeners.push(callback);
      return () => {};
    });

    await initVkTheme();
    expect(bridgeMock.send).toHaveBeenCalledWith('VKWebAppGetConfig');
    expect(document.documentElement.dataset.vkTheme).toBe('dark');

    listeners[0]?.({ detail: { type: 'VKWebAppUpdateConfig', data: { scheme: 'bright_light' } } });
    expect(document.documentElement.dataset.vkTheme).toBe('light');
  });
});

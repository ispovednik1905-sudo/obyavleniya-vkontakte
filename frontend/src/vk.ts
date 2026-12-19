import bridge from '@vkontakte/vk-bridge';

export type VkUserInfo = {
  id: number;
  first_name?: string;
  last_name?: string;
  screen_name?: string;
  photo_100?: string;
  photo_200?: string;
};

type VkThemeConfig = {
  appearance?: string;
  scheme?: string;
};

const INITIAL_SEARCH = typeof window !== 'undefined' ? window.location.search : '';

function rawLaunchParams(): string {
  return INITIAL_SEARCH.replace(/^\?/, '');
}

export function isVkLaunch(): boolean {
  const params = new URLSearchParams(INITIAL_SEARCH);
  return params.has('sign') && params.has('vk_user_id');
}

export function currentVkUserId(): string {
  const params = new URLSearchParams(INITIAL_SEARCH);
  return params.get('vk_user_id') || '';
}

export function vkAuthHeaders(): Record<string, string> {
  if (!isVkLaunch()) return {};
  return { 'X-VK-Launch-Params': rawLaunchParams() };
}

export async function initVkBridge(): Promise<void> {
  try {
    await bridge.send('VKWebAppInit');
  } catch {
    // The app also works outside VK (demo/development mode).
  }
}

export function applyVkTheme(source?: string | VkThemeConfig | null): 'light' | 'dark' {
  let dark = false;
  if (typeof source === 'string') {
    dark = /space_gray|dark/i.test(source);
  } else if (source && typeof source === 'object') {
    dark =
      source.appearance === 'dark' ||
      /space_gray|dark/i.test(String(source.scheme || ''));
  }
  const theme = dark ? 'dark' : 'light';
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.vkTheme = theme;
  }
  return theme;
}

export async function initVkTheme(): Promise<() => void> {
  const unsubscribe = bridge.subscribe((event: any) => {
    const detail = event?.detail;
    if (detail?.type === 'VKWebAppUpdateConfig') {
      applyVkTheme(detail.data as VkThemeConfig);
    }
  });
  try {
    const config = (await bridge.send('VKWebAppGetConfig')) as VkThemeConfig;
    applyVkTheme(config);
  } catch {
    applyVkTheme(null);
  }
  return typeof unsubscribe === 'function' ? unsubscribe : () => {};
}

let profilePromise: Promise<VkUserInfo | null> | null = null;

export function getVkUserInfo(): Promise<VkUserInfo | null> {
  if (!profilePromise) {
    profilePromise = bridge
      .send('VKWebAppGetUserInfo')
      .then((user) => user as VkUserInfo)
      .catch(() => null);
  }
  return profilePromise;
}

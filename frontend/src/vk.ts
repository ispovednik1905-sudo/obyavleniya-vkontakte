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

export function initialLaunchHash(): string {
  const params = new URLSearchParams(INITIAL_SEARCH);
  return String(params.get('hash') || '').replace(/^#/, '');
}

export function applyLaunchHash(rawHash: string): boolean {
  if (typeof window === 'undefined') return false;
  const normalized = String(rawHash || '').replace(/^#/, '');
  if (!normalized) return false;
  if (window.location.hash && window.location.hash !== '#') return false;
  const url = new URL(window.location.href);
  url.hash = `#${normalized}`;
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  window.dispatchEvent(new Event('hashchange'));
  return true;
}

export function hydrateHashFromLaunch(): boolean {
  return applyLaunchHash(initialLaunchHash());
}

export async function getVkLaunchParams(): Promise<Record<string, string> | null> {
  try {
    const data = (await bridge.send('VKWebAppGetLaunchParams')) as Record<string, unknown>;
    if (!data || typeof data !== 'object') return null;
    return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, String(value ?? '')]));
  } catch {
    return null;
  }
}

export async function hydrateHashFromVkBridge(): Promise<boolean> {
  const params = await getVkLaunchParams();
  if (!params?.hash) return false;
  return applyLaunchHash(params.hash);
}

export function onVkFragmentChange(handler: (location: string) => void): () => void {
  const unsubscribe = bridge.subscribe((event: any) => {
    const detail = event?.detail;
    if (
      detail?.type !== 'VKWebAppChangeFragment' &&
      detail?.type !== 'VKWebAppLocationChanged'
    ) {
      return;
    }
    const data = detail.data || {};
    const location =
      typeof data.location === 'string'
        ? data.location
        : typeof data.hash === 'string'
          ? data.hash
          : '';
    handler(location);
  });
  return typeof unsubscribe === 'function' ? unsubscribe : () => {};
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

export async function closeVkMiniApp(): Promise<boolean> {
  try {
    await Promise.race([
      bridge.send('VKWebAppClose', { status: 'success' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500)),
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function joinVkGroup(groupId: number): Promise<boolean> {
  try {
    const result = (await bridge.send('VKWebAppJoinGroup', { group_id: groupId })) as {
      result?: boolean;
    } | null;
    return result?.result !== false;
  } catch {
    return false;
  }
}

export function getVkUserInfo(): Promise<VkUserInfo | null> {
  if (!profilePromise) {
    profilePromise = bridge
      .send('VKWebAppGetUserInfo')
      .then((user) => user as VkUserInfo)
      .catch(() => null);
  }
  return profilePromise;
}

import bridge from '@vkontakte/vk-bridge';

export type VkUserInfo = {
  id: number;
  first_name?: string;
  last_name?: string;
  screen_name?: string;
  photo_100?: string;
  photo_200?: string;
};

function rawLaunchParams(): string {
  return window.location.search.replace(/^\?/, '');
}

export function isVkLaunch(): boolean {
  const params = new URLSearchParams(window.location.search);
  return params.has('sign') && params.has('vk_user_id');
}

export function currentVkUserId(): string {
  const params = new URLSearchParams(window.location.search);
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


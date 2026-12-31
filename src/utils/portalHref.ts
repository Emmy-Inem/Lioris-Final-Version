import type { Href } from 'expo-router';

export type PortalGroup = '(student)' | '(alumni)' | '(staff)' | '(admin)' | '(ambassador)';

/**
 * Typed helper for building role-scoped Expo Router paths without scattering `as any` casts across components.
 */
export function portalHref(roleGroup: string | undefined, subPath: string): Href {
  const group = roleGroup && roleGroup.startsWith('(') ? roleGroup : '(student)';
  const normalized = subPath.startsWith('/') ? subPath : `/${subPath}`;
  return `/${group}${normalized}` as Href;
}

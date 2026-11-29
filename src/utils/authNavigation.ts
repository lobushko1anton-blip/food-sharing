export const authCallbackPath = '/auth/callback';

export function loginDestination(from: unknown, fallback: string): string {
  if (typeof from !== 'string' || !from.startsWith('/') || from.startsWith('//') || /[\\\u0000-\u0020\u007f]/.test(from)) {
    return fallback;
  }
  const target = new URL(from, 'https://food-sharing.invalid');
  if (target.pathname.startsWith('//')) return fallback;
  if (['/login', '/register', authCallbackPath].includes(target.pathname.toLowerCase().replace(/\/+$/, ''))) {
    return fallback;
  }
  return `${target.pathname}${target.search}`;
}

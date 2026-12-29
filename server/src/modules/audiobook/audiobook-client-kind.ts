import type { AudiobookClientKind } from '@bookorbit/types';

/**
 * What kind of client a request came from, read from its User-Agent. Every browser sends a
 * `Mozilla/` token; the iOS and watchOS apps use URLSession, whose agent names the app and
 * carries `CFNetwork` and `Darwin`.
 */
export function audiobookClientKind(userAgent: string | null | undefined): AudiobookClientKind {
  if (!userAgent) return 'other';
  if (userAgent.includes('Mozilla/')) return 'browser';
  if (userAgent.includes('CFNetwork') || userAgent.includes('Darwin') || userAgent.startsWith('BookOrbit')) return 'app';
  return 'other';
}

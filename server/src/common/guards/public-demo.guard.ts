import { type CanActivate, type ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { AuthenticationMethod } from '@bookorbit/types';
import type { FastifyRequest } from 'fastify';

import { authConfig } from '../../config/config';
import type { RequestUser } from '../types/request-user';
import { hasDemoGrant, isPublicDemoVisitor } from '../utils/public-demo';

// Match Fastify's registered route template, never the raw URL. New endpoints stay closed until reviewed.
// The auth-session-security e2e suite fails when an entry no longer names a registered route.
export const PUBLIC_DEMO_BOOTSTRAP_ROUTES: ReadonlySet<string> = new Set([
  'GET health',
  'GET auth/setup-status',
  'GET auth/login-options',
  'POST auth/magic-links/login',
  // Refresh checks its own session-bound grant before rotating credentials. Logout can only revoke.
  'POST auth/refresh',
  'POST auth/logout',
]);

export const PUBLIC_DEMO_BROWSE_ROUTES: ReadonlySet<string> = new Set([
  'GET auth/me',
  'GET app-info',
  'GET browse-counts',
  'GET search',
  'GET user-preferences/theme',
  'GET user-preferences/display',
  'GET user-preferences/locale',
  'GET user-preferences/whats-new',
  'GET user-preferences/title-order',
  'GET libraries',
  'GET libraries/:id',
  'GET libraries/:id/stats',
  'POST libraries/:id/books',
  'POST libraries/:id/books/facets',
  'POST libraries/:id/books/jump-buckets',
  'GET books/search',
  'POST books/query',
  'GET books/:id',
  'GET books/:id/cover',
  'GET books/:id/thumbnail',
  'GET books/:id/recommendations',
  'GET books/:id/series-books',
  'GET books/:id/author-books',
  'GET authors',
  'GET authors/jump-buckets',
  'GET authors/:id',
  'GET authors/:id/books',
  'GET authors/:id/thumbnail',
  'GET authors/:id/image',
  'GET series',
  'GET series/counts',
  'GET series/:seriesId/years',
  'GET series/:seriesId/issue-dates',
  'GET series/:seriesId/books',
  'GET collections',
  'GET collections/:id',
  'POST collections/membership',
  'GET collections/:id/books',
  'POST collections/:id/books/query',
  'POST collections/:id/books/jump-buckets',
  'GET smart-scopes',
  'GET smart-scopes/:id',
  'GET smart-scopes/:id/books',
  'POST smart-scopes/:id/books/query',
  'POST smart-scopes/:id/books/jump-buckets',
  'GET genres',
  'GET tags',
  'GET genres/:id',
  'GET genres/:id/similar',
  'POST genres/:id/books/query',
  'POST genres/:id/books/jump-buckets',
  'GET tags/:id',
  'GET tags/:id/similar',
  'POST tags/:id/books/query',
  'POST tags/:id/books/jump-buckets',
  'GET metadata/authors',
  'GET metadata/genres',
  'GET metadata/story-arcs',
  'GET metadata/tags',
  'GET metadata/publishers',
  'GET metadata/narrators',
  'GET metadata/languages',
  'GET metadata/series',
  'GET metadata/collections',
  'GET statistics/genre-distribution',
  'GET statistics/metadata-score-distribution',
  'GET statistics/library-overview',
  'GET statistics/library-health',
  'GET statistics/library-formats',
  'GET statistics/library-storage',
  'GET statistics/library-genres',
  'GET statistics/library-series',
  'GET statistics/library-published',
  'GET statistics/library-length',
  'GET statistics/library-languages',
  'GET statistics/library-narrators',
  'GET statistics/library-read',
  'GET statistics/library-authors',
  'GET statistics/library-publishers',
  'GET statistics/library-growth',
  'POST statistics/books/query',
  'POST statistics/books/jump-buckets',
  'GET custom-metadata/fields/active',
  'GET metadata-preferences/provider-links',
  'GET metadata-fetch/providers',
  'GET metadata-score/weights',
  'GET reading-progress',
  'GET reading-history',
  'GET reading-history/summary',
  'GET reading-timeline/calendar',
  'GET reading-timeline/days',
  'GET reading-timeline/days/:day',
  'GET books/:bookId/sessions',
  'GET books/:bookId/reading-attempts',
  'POST dashboard/scrollers/batch',
  'POST dashboard/widgets/batch',
  'POST dashboard/widgets/stream',
  'GET dashboard/scrollers/:type',
]);

// Readers and the player stream files; the download, OPDS, Kobo and send routes stay closed. The saves are the
// ones demo-restricted accounts already make: progress, sessions, positions, bookmarks, highlights and notes.
export const PUBLIC_DEMO_READ_ROUTES: ReadonlySet<string> = new Set([
  'GET books/files/:fileId/serve',
  'GET epub/:bookId/info',
  'GET epub/:bookId/file/*',
  'GET epub/:bookId/media-overlay',
  'GET epub/:bookId/media-overlay/file/*',
  'GET cbz/files/:fileId/pages',
  'GET cbz/files/:fileId/pages/:pageIndex',
  'GET djvu/files/:fileId/pages',
  'GET djvu/files/:fileId/pages/:pageIndex',
  'GET djvu/files/:fileId/pages/:pageIndex/text',
  'GET books/:id/narration-timings',
  'GET books/:id/narration-timings/:sectionIndex',
  'GET audiobooks/:bookId/manifest',
  'GET audiobooks/:bookId/assets/:assetId/content',
  'GET reader/defaults',
  'GET reader/preferences/:bookFileId',
  'GET fonts',
  'GET fonts/:id/file',
  'GET server-fonts',
  'GET server-fonts/:id/file',
  'GET user-preferences/server-fonts',
  'GET user-preferences/annotation-colors',
  'GET series/:seriesId/books/:bookId/next',
  'GET books/:bookId/story-guide',
  'PUT reading-progress',
  'GET books/:id/progress',
  'GET books/files/:fileId/progress',
  'POST books/files/:fileId/progress',
  'POST books/files/:fileId/sessions',
  'GET audiobooks/:bookId/playback-state',
  'PUT audiobooks/:bookId/playback-state',
  'GET audiobooks/up-next',
  'PUT audiobooks/up-next',
  'POST audiobooks/up-next/items',
  'DELETE audiobooks/up-next/items/:bookId',
  'GET books/:bookId/bookmarks',
  'POST books/:bookId/bookmarks',
  'PATCH books/:bookId/bookmarks/:bookmarkId',
  'DELETE books/:bookId/bookmarks/:bookmarkId',
  'GET books/:bookId/annotations',
  'POST books/:bookId/annotations',
  'PATCH books/:bookId/annotations/:annotationId',
  'DELETE books/:bookId/annotations/:annotationId',
  'GET audiobooks/:bookId/bookmarks',
  'POST audiobooks/:bookId/bookmarks',
  'PATCH audiobooks/:bookId/bookmarks/:bookmarkId',
  'DELETE audiobooks/:bookId/bookmarks/:bookmarkId',
]);

// The shared account's own reading (My Reading, Annotations, History, Achievements) and the personal edits a
// demo-restricted account can make. Edits land on the shared account, so every visitor sees them.
export const PUBLIC_DEMO_PERSONAL_ROUTES: ReadonlySet<string> = new Set([
  'GET user-statistics/activity-overview',
  'GET user-statistics/activity-calendar/:year',
  'GET user-statistics/activity-days/:day',
  'GET user-statistics/activity-details/session-patterns',
  'GET user-statistics/activity-details/completion-speed',
  'GET user-statistics/activity-details/genre-time',
  'GET user-statistics/activity-details/pace',
  'GET user-statistics/summary',
  'GET user-statistics/session-timeline',
  'PATCH user-statistics/session-timeline/:sessionId',
  'GET user-statistics/reading-year',
  'GET user-statistics/reading-calendar',
  'GET user-statistics/reading-day/:day',
  'GET user-statistics/reading-rhythm',
  'GET user-statistics/nightstand',
  'GET user-statistics/finished-books',
  'GET user-statistics/genre-hours',
  'GET user-statistics/where-you-stop',
  'GET user-statistics/where-you-stop/books',
  'GET user-statistics/session-length',
  'GET annotations',
  'GET annotations/overview',
  'GET annotations/books',
  'GET annotations/export',
  'GET annotations/:annotationId/sync-detail',
  'POST annotations/bulk',
  'POST annotations/:annotationId/restore',
  'POST annotations/:annotationId/positions/retry',
  'DELETE annotations/:annotationId',
  'GET achievements',
  'GET achievements/hints',
  'POST achievements/celebrations/claim',
  'POST achievements/celebrations/:claimId/acknowledge',
  'PATCH books/:id/personal-rating',
  'PATCH books/:id/status',
  'PUT books/:id/cawpile',
  'DELETE books/:id/cawpile',
  'GET books/:id/personal-note',
  'PATCH books/:id/personal-note',
  'POST books/:bookId/reading-attempts',
  'POST books/:bookId/reading-attempts/start-reread',
  'PATCH books/:bookId/reading-attempts/:attemptId',
  'DELETE books/:bookId/reading-attempts/:attemptId',
  'POST books/:bookId/sessions',
  'PATCH books/:bookId/sessions/:sessionId',
  'DELETE books/:bookId/sessions/:sessionId',
  'POST books/:bookId/sessions/move',
  'POST books/:bookId/sessions/delete',
  'GET reading-history/:attemptId/marks',
  'PATCH reading-history/:attemptId/rating',
  'PUT reading-history/:attemptId/cawpile',
  'DELETE reading-history/:attemptId/cawpile',
  'DELETE reading-history/:attemptId',
  'POST collections',
  'POST collections/reorder',
  'PATCH collections/:id',
  'DELETE collections/:id',
  'POST collections/:id/books',
  'DELETE collections/:id/books',
  'POST smart-scopes',
  'POST smart-scopes/reorder',
  'PATCH smart-scopes/:id',
  'DELETE smart-scopes/:id',
  'POST dashboard/refresh',
  'PATCH users/me/settings',
  'PATCH users/me/series-collapse-preferences',
]);

@Injectable()
export class PublicDemoGuard implements CanActivate {
  constructor(@Inject(authConfig.KEY) private readonly config: ConfigType<typeof authConfig>) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.config.publicDemo) return true;
    // Visitors never hold a socket: AuthenticatorService refuses their handshake.
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest<FastifyRequest & { user?: RequestUser }>();
    const user = request.user;
    if (!user || !isPublicDemoVisitor(this.config, user)) return true;

    const route = request.routeOptions.url;
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const key = route?.startsWith('/api/v1/') ? `${method} ${route.slice('/api/v1/'.length)}` : '';
    if (PUBLIC_DEMO_BOOTSTRAP_ROUTES.has(key)) return true;
    if (
      user.authenticationMethod !== AuthenticationMethod.MagicLink ||
      user.credential?.kind !== 'session' ||
      !hasDemoGrant(request, this.config, user.id, user.credential.sessionId)
    ) {
      throw new UnauthorizedException();
    }
    if (!PUBLIC_DEMO_BROWSE_ROUTES.has(key) && !PUBLIC_DEMO_READ_ROUTES.has(key) && !PUBLIC_DEMO_PERSONAL_ROUTES.has(key)) {
      throw new ForbiddenException({ errorCode: 'public_demo', message: 'Not available in the public demo' });
    }
    return true;
  }
}

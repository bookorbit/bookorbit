/**
 * Shared API types come from @bookorbit/types (the workspace source of truth).
 * Only client-auth credential shapes are local: the shared package models the
 * web login flow, while this tool uses native client mode where tokens are
 * returned in the response body.
 */

export type {
  AnnotationHubItem,
  AnnotationHubResponse,
  AnnotationHubStats,
  AuthUser,
  BookCard,
  BooksAddedDataPoint,
  CurrentlyReadingWidgetData,
  DashboardScrollerResponse,
  FormatDistributionItem,
  GenreDistributionItem,
  LibraryOverviewWidgetData,
  StatisticsResult,
  StatisticsSummary,
  TopAuthorItem,
  UserCompletionTimelinePoint,
  UserDailyReadingStat,
  UserGenreReadingTimeItem,
  UserGoalTrajectory,
  UserReadingSessionTimeline,
  UserReadingSessionTimelineItem,
  UserStatisticsSummary,
  YearProjectionWidgetData,
} from '@bookorbit/types';

/** Full credentials returned by native-mode login/refresh (tokens in the body). */
export interface TokenCredentials {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  sessionId: number | null;
  /** Normalized API base URL the credentials belong to. */
  serverUrl?: string;
  /** Username the credentials belong to. */
  username?: string;
}

export interface LoginResponse extends TokenCredentials {
  user: unknown;
}

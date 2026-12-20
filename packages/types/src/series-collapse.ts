export type SeriesCollapsePreferences = {
  global: boolean;
  libraries: Record<string, boolean>;
  collections: Record<string, boolean>;
  smartScopes?: Record<string, boolean>;
  /**
   * Author pages share one flag instead of a per-author bucket: the bucket would grow with every
   * author browsed, and "collapsed for King but not for Pratchett" is not a distinction anyone
   * asks for. Absent means off, so an upgrade leaves author pages flat even for a user whose
   * {@link SeriesCollapsePreferences.global} is on.
   */
  authorPages?: boolean;
  /** Genre and tag pages share one flag for the same reason author pages do. Absent means off. */
  taxonomyPages?: boolean;
  /** The books behind every Library Stats number share one flag: those pages have no id to key by. Absent means off. */
  statisticsPages?: boolean;
};

export type CollapsedSeriesInfo = {
  bookCount: number;
  readCount: number;
  coverBookIds: number[];
  coverUpdatedAtByBookId?: Record<number, string | null>;
  seriesLatestAddedAt: string | null;
  firstVolumeBookId?: number | null;
  latestVolumeBookId?: number | null;
  firstUnreadBookId?: number | null;
  /**
   * `periodical` when the group is a magazine: its covers and card are then newest first, and the
   * card's `issue` is the latest one. Absent from servers without `magazines`.
   */
  kind?: import("./periodical").SeriesKind;
  /** Years of a magazine's first and last dated issue. Absent in a book series, null when no issue has a date. */
  firstYear?: number | null;
  lastYear?: number | null;
};

export function resolveCollapsePreference(
  prefs: SeriesCollapsePreferences | undefined,
  ctx: {
    libraryId?: number;
    collectionId?: number;
    smartScopeId?: number;
    authorPages?: boolean;
    taxonomyPages?: boolean;
    statisticsPages?: boolean;
  },
): boolean {
  if (!prefs) return false;
  // Author pages resolve to their own flag and stop there - they deliberately do not inherit the
  // global default, and the library filter on an author page is a filter, not a scope to override.
  if (ctx.authorPages) return prefs.authorPages ?? false;
  if (ctx.taxonomyPages) return prefs.taxonomyPages ?? false;
  if (ctx.statisticsPages) return prefs.statisticsPages ?? false;
  if (ctx.smartScopeId !== undefined) {
    const override = prefs.smartScopes?.[String(ctx.smartScopeId)];
    if (override !== undefined) return override;
  }
  if (ctx.collectionId !== undefined) {
    const override = prefs.collections?.[String(ctx.collectionId)];
    if (override !== undefined) return override;
  }
  if (ctx.libraryId !== undefined) {
    const override = prefs.libraries?.[String(ctx.libraryId)];
    if (override !== undefined) return override;
  }
  return prefs.global ?? false;
}

export const FANFIC_SITES = ["ao3", "ffn", "wattpad", "unknown"] as const;
export type FanficSite = (typeof FANFIC_SITES)[number];

/** Per-user watch + baselines for a Linked fanfic book. */
export type FanficWatch = {
  id: number;
  bookId: number;
  libraryId: number;
  enabled: boolean;
  sourceUrl: string;
  site: FanficSite;
  bookTitle: string | null;
  organizationMode: "book_per_folder" | "book_per_file";
  /** True when Pull is blocked (book_per_file libraries). */
  pullUnsupported: boolean;
  baselineChapterCount: number | null;
  baselineUpdatedAt: string | null;
  baselineWordCount: number | null;
  remoteChapterCount: number | null;
  remoteUpdatedAt: string | null;
  remoteWordCount: number | null;
  updateAvailable: boolean;
  updateAvailableAt: string | null;
  lastCheckedAt: string | null;
  pullRequestedAt: string | null;
  lastPulledAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type FanficWatchListResponse = {
  items: FanficWatch[];
};

export type FanficWatchUpsertRequest = {
  enabled: boolean;
  /** Optional initial baselines when enabling (e.g. from the last Send). */
  baselineChapterCount?: number | null;
  baselineUpdatedAt?: string | null;
  baselineWordCount?: number | null;
  site?: FanficSite;
};

export type FanficWatchReportUpdateRequest = {
  chapterCount?: number | null;
  updatedAt?: string | null;
  wordCount?: number | null;
  site?: FanficSite;
  /** When true, treat this as a successful light check with no advance (updates lastCheckedAt only). */
  unchanged?: boolean;
};

export type FanficWatchPullRequestResponse = {
  watch: FanficWatch;
  /** Extension should full-scrape this URL and POST replace. */
  sourceUrl: string;
  bookId: number;
};

export type FanficWatchReplaceResult = {
  bookId: number;
  fileId: number;
  watch: FanficWatch;
  resume: {
    chapterIndex: number | null;
    percentage: number | null;
  };
};

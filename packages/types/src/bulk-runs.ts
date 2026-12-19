/**
 * Bulk runs: the bulk book and author actions, and book moves, run on the server in the background
 * and survive the tab that started them. Each is one row in the Jobs area as the `bulk-run` type.
 */

export const BULK_RUN_KINDS = [
  "book-refresh-metadata",
  "book-re-extract-cover",
  "book-embed-audio-cover",
  "author-refresh-metadata",
  "book-move",
  "book-read-aloud",
  "book-story-guide",
  "book-reset-sort-title",
] as const;
export type BulkRunKind = (typeof BULK_RUN_KINDS)[number];

/** `interrupted`: the server stopped while it ran; Continue resumes where it stopped. */
export const BULK_RUN_STATUSES = ["queued", "running", "completed", "failed", "cancelled", "interrupted"] as const;
export type BulkRunStatus = (typeof BULK_RUN_STATUSES)[number];

/** The response header that carries the run's id on every bulk route's event stream. */
export const BULK_RUN_ID_HEADER = "X-Bulk-Run-Id";

/** Queued or running runs one account may hold; the next one is refused with 429. */
export const BULK_RUN_MAX_UNFINISHED = 10;

export const BOOK_GENERATION_MAX = 50;
export const BOOK_GENERATION_KINDS = ["book-read-aloud", "book-story-guide"] as const;
export type BookGenerationKind = (typeof BOOK_GENERATION_KINDS)[number];

export interface BookGenerationRun {
  id: string;
  kind: BookGenerationKind;
  status: BulkRunStatus;
  total: number;
  processed: number;
  queued: number;
  skipped: number;
  failed: number;
  issues: { bookId: number; reason: string; title?: string }[];
}

export interface StoryGuideBatchPreview {
  selected: number;
  skipped: number;
  reasons: Record<string, number>;
  /** Omitted for viewers who cannot see prices, null when some prices or text are unavailable. */
  estimatedCost?: number | null;
}

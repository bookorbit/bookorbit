import type { ReadAloudAppInfo } from "./read-aloud";
import type { StoryGuidesAppInfo } from "./story-guide";
import type { ReadingHelpAppInfo } from "./reading-help";
import type { VisionScanAppInfo } from "./vision-scan";

/**
 * Capabilities this server supports, advertised so a client can tell a newer server from an
 * older one before sending a field or calling a route the older one would reject. Append only:
 * a released client reads this list, so a value is never renamed or removed.
 */
export const SERVER_FEATURES = [
  "annotation-stars",
  "annotation-color-names",
  "annotation-trash",
  "book-journal",
  "bookmark-edit",
  "notebook-hub",
  "book-request-pairs",
  /** Metadata searches (book and author) accept `cache=refresh` and mark candidates answered from the cache. */
  "metadata-search-cache",
  "read-aloud-delivery",
  "koreader-delivery-settings",
  "server-connection-identity",
  /** `GET /books/:id/annotations` and `/bookmarks` accept `readerFileId` and return positions for that file. */
  "reader-file-positions",
  /**
   * `POST .../grab` accepts `holdForReview`, release candidates carry `infoUrl`, and a held
   * review reports `heldOnRequest`, `releaseInfoUrl`, `edition` and `hasCover` with a cover route.
   */
  "book-request-review-hold",
  /**
   * `PATCH /authors/:id` accepts `website`, `birthDate`, `birthYear`, `deathDate`, `deathYear`,
   * `genres` and `influences`, and `PUT`/`DELETE /authors/:id/metadata-match` pin or unpin the
   * provider match.
   */
  "author-metadata-match",
  /** `PATCH /authors/:id` accepts `gender`, and book filters accept the `authorGender` field. */
  "author-gender",
  /** Book filters accept the `storyGuide` field for built Story Guide artifacts. */
  "story-guide-filter",
  /**
   * `GET /metadata-fetch/stream` accepts `resultsPerProvider` (up to
   * `METADATA_SEARCH_MAX_RESULTS_PER_PROVIDER`), and Open Library and Hardcover answer a search that
   * names an author but no title.
   */
  "metadata-search-results-per-provider",
  /** Book and custom date filters accept the `moreThanAgo` rolling-boundary operator. */
  "relative-date-ranges",
  /** The `format` book filter accepts `epub:readalong` for EPUBs with media overlays. */
  "read-along-filter",
  /** The `format` book filter accepts `epub:plain` for EPUBs without media overlays. */
  "plain-epub-filter",
  /**
   * `GET /reading-history` (offset pages, the first carrying every month's size), `/summary`,
   * `/:attemptId/marks` and `PATCH /:attemptId/rating`.
   */
  "reading-history",
  /**
   * `GET`/`PUT /reading-progress` and `DELETE /reading-progress/:fileId`: positions grouped by
   * kind, several files saved in one request, and `editedAt` so the newer of two saves wins.
   */
  "reading-progress",
  /** `POST /mobile/books/files/:fileId/locate-text` finds where text recognised on a photographed page appears in an EPUB. */
  "locate-text",
  /** `GET /mobile/year-review/:year`: a reader's year, for the app's Year in Review story. */
  "year-review",
  /**
   * `POST /mobile/visual-match` names the books in the reader's libraries that text recognised on a
   * photographed cover or spine, or its barcode, points to.
   */
  "visual-match",
  /**
   * `POST /mobile/shelf-match` names, for each spine in a photographed shelf, the books in the
   * reader's libraries that the text recognised on it points to.
   */
  "shelf-match",
  /**
   * `GET /mobile/books/:bookId/story-edits` pages a reader's corrections to a book's people, places
   * and terms by revision cursor, and `PUT /mobile/books/:bookId/story-edits/:id` writes one.
   */
  "story-edits",
  /**
   * `POST /books/merge/preview`, `POST /books/merge` and `GET /books/merge/jobs/:jobId`; a merged-away
   * book id answers 404 with `errorCode: "BOOK_MERGED"` and `errorMeta.targetBookId`, and queued writes
   * to it land on the kept book.
   */
  "book-merge",
  /**
   * `POST /books/links`, `PATCH /books/links/:groupId`, `DELETE /books/:id/link`; book queries accept
   * `collapseLinked`, cards carry `linked` and `BooksPage.bookTotal`, and book detail `linkedBooks`.
   */
  "book-links",
  /**
   * `POST /app-attest/android-keys` registers an Android Key Attestation key, and the routes App
   * Attest guards accept its signature with `X-BookOrbit-Attest-Nonce` beside the other three headers.
   */
  "android-key-attest",
  /**
   * `GET /books/:bookId/story-guide` with its build, retry, cancel and delete routes, and
   * `GET /mobile/books/files/:fileId/story-guide` for the guide itself. `app-info` carries
   * `storyGuides`.
   */
  "story-guides",
  "bulk-book-generation",
  /**
   * `GET /mobile/books/files/:fileId/story-guide/fixes` pages the fixes made to a text's story guide
   * for everyone by revision cursor, with the ones that find no target marked, and
   * `PUT /mobile/books/files/:fileId/story-guide/fixes/:id` writes one. The guide is served with them
   * applied, and its status carries `guide.orphanedFixes`.
   */
  "story-guide-fixes",
  /**
   * `POST /mobile/vision-scan` reads the books in a photo of a cover or a shelf with the admin's AI
   * model and matches them to the reader's libraries. `app-info` carries `visionScan`.
   */
  "vision-scan",
  /**
   * `POST /mobile/reading-help` writes a short answer about passages of a book with the admin's AI
   * model and streams it back. `app-info` carries `readingHelp`.
   */
  "reading-help",
  /**
   * `POST /mobile/reading-help` takes the `question` kind: a question the reader typed, with its
   * `question` and optional `notes` fields. A server without it refuses the kind with a 400.
   */
  "reading-help-questions",
  /**
   * `POST /books/:id/embed-audio-cover` and `POST /books/bulk-embed-audio-cover` write a book's square
   * audiobook cover into its read-along EPUBs. The single route answers a `WriteResult` with `code`
   * (`AudioCoverEmbedCode`), where a client that does not know a code reads `status`.
   */
  "audio-cover-embed",
  /**
   * Linked books are editions of one work. Book detail always carries `editionName` and
   * `originalPublishedYear` (null when unset) and both are editable and lockable; `linkedBooks`
   * members carry the edition fields and the viewer's progress; a folded card stands for the edition
   * the viewer read last; `GET /series/:id/books` and `GET /authors/:id/books` accept
   * `collapseLinked`; series and author summaries carry `workCount`.
   */
  "book-editions",
  /**
   * Book filters accept the `hasGaps` operator on the `seriesStatus` field: books in a series the
   * Series page lists under Gaps.
   */
  "series-gaps-filter",
  /** Book filters accept `storyArc` and `GET /metadata/story-arcs` suggests visible arc names. */
  "story-arc-filter",
  /**
   * Series books carry a unit (volume, chapter, issue or null). Series orders list volumes and
   * unclassified books before chapters and issues; next-in-series stays within the unit class of the
   * book being read. `GET /series/:id/books` accepts `unit=volume|chapter` (chapter includes issue);
   * `seriesInfo` carries `unitCounts` and `chapterGaps`, and `possibleGaps` covers volumes only.
   * Book cards carry `seriesUnit`, memberships carry `unit` and `volumeIndex`, series summaries carry
   * `unitCounts`, `chapterReadCount`, `chapterGaps`, `chapterGapCount` and `nextUnit`, and
   * `SeriesNextBook` carries `seriesUnit`. Metadata updates accept `unit` on each series membership.
   */
  "series-units",
  /**
   * Chapters and issues are ordered run by run: by `volumeIndex`, then number, with chapters that
   * name no volume after every run, so v2 #1, v2 #2, v3 #1. Next-in-series, counts, the ladder and
   * gaps follow runs; a chapter line with several runs reports its gaps only in
   * `chapterGapPositions`. Book cards carry `seriesVolumeIndex`, ladder slots `volumeIndex`, series
   * summaries `nextVolumeIndex`, `chapterGapPositions` and `chapterGapPositionCount`, `seriesInfo`
   * `chapterGapPositions`, and `SeriesNextBook` `seriesVolumeIndex`. Metadata updates accept
   * `volumeIndex` on each series membership; leaving it out keeps the stored one.
   */
  "series-runs",
  /**
   * `POST .../book-requests/:id/upload/plan` describes picked files, `POST .../:id/upload` starts an
   * `upload` attempt, `GET .../:id/upload` reads its manifest, and upload sessions accept a
   * `book_request` target. Download items carry `uploadedByName` and the upload's file counts.
   */
  "book-request-upload",
  "personal-book-rating",
  "half-star-ratings",
  /** Book filters accept `narrator`; `GET /metadata/narrators` suggests visible narrator names. */
  "narrator-filter",
  /**
   * A story guide is carried to the other copies of its book: other formats, other editions, a file
   * that replaced another. Its status carries `guide.origin`, `guide.source` and `guide.copies`, and
   * `offer` for one that fits only in part, answered by `POST /books/:bookId/story-guide/match`.
   * `DELETE /books/:bookId/story-guide` removes it from every copy, or with `copies=this` from one.
   */
  "story-guide-copies",
  /**
   * `guide.counts` on `GET /books/:bookId/story-guide` says how many people, places, terms, ties and
   * chapter summaries a guide holds, to anyone who can see the book; book cards carry
   * `hasStoryGuide` for a book that has one; and `story-guide` is a card overlay a person may turn on.
   */
  "story-guide-counts",
  /**
   * `PUT`/`DELETE books/:id/cawpile` and `reading-history/:attemptId/cawpile` save or remove a
   * CAWPILE rating, which sets the stars. Book detail, reading attempts, History items and the read
   * rating answer carry `cawpile`, and account settings take `cawpileRatings`.
   */
  "cawpile-ratings",
  /**
   * Book filters and Smart Scopes accept the `CAWPILE_RULE_FIELDS` and sorts the `CAWPILE_SORT_FIELDS`,
   * read from the requesting reader's book-level CAWPILE rating.
   */
  "cawpile-rules",
  /**
   * `POST /books/:id/bookmarks` accepts `page` with `bookFileId` for a PDF, `GET /books/:id/bookmarks`
   * accepts `kind=page`, and bookmark responses carry `bookFileId` and `pageIndex`.
   */
  "pdf-page-bookmarks",
  /** The web and iOS Series pages can send `sort=publishedDate` to `GET /series/:id/books`. */
  "series-publication-date-sort",
  /** Magazines and newspapers: series of kind `periodical`, issue dates, year groups and the issue dates window. */
  "magazines",
  /**
   * The account's audiobook Up Next queue is kept on the server: `GET`/`PUT /audiobooks/up-next`,
   * `POST /audiobooks/up-next/items` and `DELETE /audiobooks/up-next/items/:bookId`. Playback states
   * carry `clientKind`, and audio reader preferences accept speeds up to 4.
   */
  "audiobook-up-next",
  /**
   * CAWPILE scores set half stars from 0.5 to 5, the score rounded to a whole number and halved
   * (`cawpileStars`). Servers without it band scores into whole stars: 9.0 and up five, 7.0 four,
   * 4.6 three, 2.3 two, anything lower one.
   */
  "cawpile-half-stars",
  /**
   * Books from outside the library: `GET /discover/status` and the other `discover/*` routes, for
   * readers with `discover_external`. Lookups answer 403 until the account setting
   * `discoveryAcknowledged` is true, which `PATCH /users/me/settings` accepts.
   */
  "discover",
  /**
   * Titles and series are filed under a Sort Title and a Sort Name, and every digit run compares as a
   * number. Book detail carries `sortTitle`, `sortTitleSource` and `sortTitleLanguage`; metadata
   * updates accept `sortTitle` (omitted leaves it, null returns it to automatic); `seriesInfo` carries
   * `sortName`, `sortNameSource` and `sortNameLanguage`; `PUT /series/:seriesId/sort-name` sets or
   * resets a Sort Name; `GET`/`PUT /user-preferences/title-order` choose Library Order or Original
   * Title Order; and `POST /books/bulk-reset-sort-title` returns books to automatic sort titles.
   */
  "title-sorting",
  /**
   * `GET`/`PUT /user-preferences/book-requests` carry `librarySetups`, what a person asks for per
   * library, a save keeps the fields it leaves out, and Discover reasons carry `libraryId`.
   */
  "book-request-library-setups",
  /**
   * `GET /reading-timeline/calendar`, `/reading-timeline/days` and `/reading-timeline/days/:day` answer
   * every reading day; `PATCH /books/:bookId/sessions/:sessionId`, `POST /books/:bookId/sessions/move`
   * and `/delete` change recorded sessions, which no device sync undoes; and `/reading-history` and its
   * summary accept `libraryId`.
   */
  "reading-timeline",
  /**
   * An audiobook request can name a narrator: `narrator` on `POST /book-requests`, on the `audiobook`
   * half of `POST /book-requests/pairs` and on every request returned, changed later with
   * `POST /book-requests/:id/narrator`. Automation then grabs only a release that names them.
   */
  "book-request-narrator",
  /**
   * `GET /books/:id/narration-timings` and `/narration-timings/:sectionIndex` say which stretch of a
   * plain EPUB is spoken when in the book's audiobook, for highlighting the text while it plays.
   */
  "narration-timings",
] as const;

export type ServerFeature = (typeof SERVER_FEATURES)[number];

export interface AppInfoResponse {
  /** Stable installation identity, absent on older servers. */
  instanceId?: string;
  version: string;
  updateAvailable: boolean | null;
  latestVersion: string | null;
  maxUploadSizeMb: number;
  /** Absent on servers older than the field itself, which a client treats as an empty list. */
  features?: ServerFeature[];
  /** Whether story guides can be built and whether any exists; absent on servers without them. */
  storyGuides?: StoryGuidesAppInfo;
  /** Whether photo scans can run now; absent on servers without them. */
  visionScan?: VisionScanAppInfo;
  /** Whether reading help can answer now; absent on servers without it. */
  readingHelp?: ReadingHelpAppInfo;
  /** Whether a read-aloud worker is set up; absent on servers older than the field. */
  readAloud?: ReadAloudAppInfo;
}

/** Public, credential-free identity check for explicitly enrolled connection aliases. */
export interface ServerIdentityResponse {
  product: "bookorbit";
  protocolVersion: 1;
  instanceId: string;
}

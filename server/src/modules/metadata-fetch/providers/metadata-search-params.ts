import { MetadataProviderKey, type ConcreteBookMediaKind } from '@bookorbit/types';

export interface MetadataSearchParams {
  title?: string;
  author?: string;
  isbn?: string;
  // Series context for providers that address records by series plus position rather than by title
  // (e.g. ComicVine volume plus issue number). A comic title holds only the issue name, so the
  // pairing cannot be recovered from it.
  seriesName?: string;
  seriesIndex?: string;
  // True when `title` is a query the caller typed rather than the book's own stored title. Stored
  // series context may then fill in what the query omits, but must not override what it states.
  titleIsExplicitQuery?: boolean;
  // Presence, including an empty map, identifies a refresh of an established book. Discovery
  // flows omit this property because they have no stored provider identity to preserve.
  existingProviderIds?: Partial<Record<MetadataProviderKey, string>>;
  // An automatic audiobook refresh can trust an exact Audible ASIN even when the stored title differs.
  preferStoredAudibleId?: boolean;
  // Restricts refreshes to exact stored identities. Providers must not fall back to search when an
  // ID lookup returns no usable candidate.
  existingProviderIdsOnly?: boolean;
  // Pins a Hardcover refresh to a previously chosen edition instead of re-deriving one by ISBN.
  hardcoverEditionId?: string;
  // Media type of the edition being searched. Providers that carry both editions of a title use it to
  // pick one (e.g. the iTunes ebook vs audiobook entity), so it must describe the book, not the provider set.
  isAudiobook?: boolean;
  // The medium of the book the search is for, when known. Ranking prefers a candidate of that medium
  // over one its provider says is another (a light novel over its manga, for an EPUB), and never
  // drops a candidate for it.
  mediaKind?: ConcreteBookMediaKind;
  // Lets audiobook-only providers run for a book that is not an audiobook, for the flows where they were
  // explicitly asked for. Defaults to isAudiobook.
  includeAudiobookProviders?: boolean;
  // Hint for providers to cap deep candidate exploration in non-interactive flows
  // (e.g. auto-fill/background refresh where there is no manual candidate picking).
  maxCandidatesPerProvider?: number;
  // How many ranked candidates each provider contributes. Browsing searches ask for more than matching
  // one book needs; providers that can return that many from one request widen their page to match.
  resultsPerProvider?: number;
  // Automatic pipelines must not select a ComicVine run from equally plausible volume matches.
  requireUnambiguousMatch?: boolean;
  // Interactive result lists can afford bounded cover checks. Bulk metadata pipelines must not
  // multiply one provider lookup into many thumbnail requests.
  validateCoverPlaceholders?: boolean;
  // Internal-only signal used by orchestration timeout/cancellation.
  signal?: AbortSignal;
}

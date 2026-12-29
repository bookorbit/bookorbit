import { MetadataProviderKey, parseSeriesIndex, type MetadataCandidate } from '@bookorbit/types';
import { stripHtml } from '../provider-utils';

const MAX_BOOKS = 25;
const NUMERIC_ID = /^\d{1,12}$/;
// Each list on "Readers who enjoyed" is a React component whose props carry the books as JSON.
const SIMILAR_LIST = /data-react-class="ReactComponents\.SimilarBooksList"\s+data-react-props="([^"]*)"/g;

interface SimilarBook {
  bookId?: unknown;
  workId?: unknown;
  title?: unknown;
  bookTitleBare?: unknown;
  author?: { name?: unknown };
  imageUrl?: unknown;
  avgRating?: unknown;
  ratingsCount?: unknown;
  description?: { truncatedHtml?: unknown; html?: unknown };
}

export interface GoodreadsSimilarPage {
  candidates: MetadataCandidate[];
  /** Books dropped because a field was missing or out of range. */
  malformed: number;
}

function decodeAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : undefined;
}

function id(value: unknown): string | undefined {
  const raw = typeof value === 'number' ? String(value) : value;
  return typeof raw === 'string' && NUMERIC_ID.test(raw) ? raw : undefined;
}

// Goodreads prints the series after the bare title: "The Way of Kings (The Stormlight Archive, #1)".
const SERIES_SUFFIX = /^\((.{1,300}?),\s*#([\d.]{1,8}(?:-[\d.]{1,8})?)\)$/;

function series(title: string | undefined, bare: string): Pick<MetadataCandidate, 'seriesName' | 'seriesIndex'> {
  const suffix = title?.startsWith(bare) ? title.slice(bare.length).trim() : '';
  const match = SERIES_SUFFIX.exec(suffix);
  if (!match) return {};
  const index = parseSeriesIndex(match[2]);
  return { seriesName: match[1].trim(), ...(index !== null ? { seriesIndex: index } : {}) };
}

function toCandidate(book: SimilarBook): MetadataCandidate | null {
  const bookId = id(book.bookId);
  const bare = text(book.bookTitleBare, 1000);
  const title = bare ?? text(book.title, 1000);
  const author = text(book.author?.name, 500);
  if (!bookId || !id(book.workId) || !title || !author) return null;
  const candidate: MetadataCandidate = {
    provider: MetadataProviderKey.GOODREADS,
    providerId: bookId,
    title,
    authors: [author],
    sourceUrl: `https://www.goodreads.com/book/show/${bookId}`,
    ...(bare ? series(text(book.title, 1400), bare) : {}),
  };
  const cover = text(book.imageUrl, 2048);
  if (cover) candidate.coverUrl = cover;
  if (typeof book.avgRating === 'number' && book.avgRating > 0 && book.avgRating <= 5) candidate.communityRating = book.avgRating;
  if (Number.isSafeInteger(book.ratingsCount) && (book.ratingsCount as number) > 0) candidate.communityRatingCount = book.ratingsCount as number;
  const html = text(book.description?.truncatedHtml, 20_000) ?? text(book.description?.html, 20_000);
  const description = html ? stripHtml(html).trim() : '';
  if (description) candidate.description = description.slice(0, 4000);
  return candidate;
}

/**
 * Reads the related books from a Goodreads "Readers who enjoyed" page. Returns null when the page
 * holds no list at all, which means Goodreads changed the page rather than found nothing.
 */
export function parseGoodreadsSimilarPage(html: string, workId: string): GoodreadsSimilarPage | null {
  const lists = [...html.matchAll(SIMILAR_LIST)];
  if (!lists.length) return null;
  const candidates: MetadataCandidate[] = [];
  const works = new Set([workId]);
  let malformed = 0;
  let parsed = 0;
  for (const [, props] of lists) {
    let entries: unknown;
    try {
      entries = (JSON.parse(decodeAttribute(props)) as { similarBooks?: unknown }).similarBooks;
    } catch {
      malformed++;
      continue;
    }
    if (!Array.isArray(entries)) {
      malformed++;
      continue;
    }
    parsed++;
    for (const entry of entries as Array<{ book?: SimilarBook }>) {
      const book = entry?.book;
      // The first list is the source book itself; other editions of it share its work id.
      const work = id(book?.workId);
      if (work && works.has(work)) continue;
      const candidate = book ? toCandidate(book) : null;
      if (!candidate || !work) {
        malformed++;
        continue;
      }
      works.add(work);
      if (candidates.length < MAX_BOOKS) candidates.push(candidate);
    }
  }
  return parsed ? { candidates, malformed } : null;
}

import { DISCOVERY_SOURCES, type DiscoveryConfig, type DiscoverySource, type DiscoveryWork } from '@bookorbit/types';
import type { StoredDiscoveryWork } from '../../db/schema';
import { coverSourceUrl } from './discover-covers';
import { storefront } from './discover-ranking';

const IDS: Record<DiscoverySource, RegExp> = { audible: /^[A-Z0-9]{10}$/, goodreads: /^\d{1,12}$/ };
const COVER = /^\/api\/v1\/discover\/covers\/([a-z]+)\/([^/]+)$/;

function knownSource(value: string): value is DiscoverySource {
  return (DISCOVERY_SOURCES as readonly string[]).includes(value);
}

/** A cover the proxy itself would serve, or nothing: a stored work never points a browser elsewhere. */
function proxiedCover(path: string | null): string | null {
  const match = path ? COVER.exec(path) : null;
  if (!match || !knownSource(match[1])) return null;
  try {
    return coverSourceUrl(match[1], decodeURIComponent(match[2])) ? path : null;
  } catch {
    return null;
  }
}

/** What a reader's Saved and Hidden lists keep of a suggestion the client sent back. Null when it names no site. */
export function storeWork(work: DiscoveryWork): StoredDiscoveryWork | null {
  const links = work.links.flatMap((link) =>
    knownSource(link.source) && IDS[link.source].test(link.id) ? [{ source: link.source, id: link.id }] : [],
  );
  if (!links.length) return null;
  return {
    workKey: work.workKey,
    title: work.title,
    authors: work.authors,
    coverUrl: proxiedCover(work.coverUrl),
    coverShape: work.coverShape,
    links,
    ...(work.seriesName ? { seriesName: work.seriesName } : {}),
    ...(work.seriesIndex ? { seriesIndex: work.seriesIndex } : {}),
  };
}

/** Store links are rebuilt for the storefront configured today. */
export function restoreWork(stored: StoredDiscoveryWork, config: DiscoveryConfig): DiscoveryWork {
  return { ...stored, links: stored.links.map((link) => ({ ...link, url: storefront(link.source, link.id, config) })) };
}

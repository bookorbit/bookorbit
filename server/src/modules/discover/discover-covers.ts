import type { DiscoverySource } from '@bookorbit/types';

/**
 * Covers reach readers through the server so their browsers never contact the site. Only a token
 * travels in the URL, and each site rebuilds its own image host from it, so the proxy cannot be
 * pointed anywhere else.
 */
const COVERS: Record<DiscoverySource, { read: RegExp; token: RegExp; url: (token: string) => string; shape: 'square' | 'portrait' }> = {
  audible: {
    read: /^https:\/\/m\.media-amazon\.com\/images\/I\/([a-zA-Z0-9+_-]{1,100})(?:\._SL\d+_)?\.jpg$/,
    token: /^[a-zA-Z0-9+_-]{1,100}$/,
    url: (token) => `https://m.media-amazon.com/images/I/${token}._SL500_.jpg`,
    shape: 'square',
  },
  goodreads: {
    read: /^https:\/\/i\.gr-assets\.com\/images\/S\/compressed\.photo\.goodreads\.com\/books\/(\d{1,12}[il])\/(\d{1,12})(?:\._S[XY]\d{1,4}_(?:S[XY]\d{1,4}_)?)?\.jpg$/,
    token: /^\d{1,12}[il]-\d{1,12}$/,
    url: (token) => {
      const [folder, id] = token.split('-');
      return `https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/${folder}/${id}._SY475_.jpg`;
    },
    shape: 'portrait',
  },
};

export function coverShape(source: DiscoverySource) {
  return COVERS[source].shape;
}

export function coverPath(source: DiscoverySource, url: string | undefined): string | null {
  const match = url ? COVERS[source].read.exec(url) : null;
  if (!match) return null;
  return `/api/v1/discover/covers/${source}/${encodeURIComponent(match.slice(1).join('-'))}`;
}

export function coverSourceUrl(source: DiscoverySource, token: string): string | null {
  const cover = COVERS[source];
  return cover.token.test(token) ? cover.url(token) : null;
}

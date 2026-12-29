import { XMLParser } from 'fast-xml-parser';

import { MAX_EMBEDDED_COVER_BYTES } from './embedded-cover';
import { Fb2Document } from './fb2-document';

/** Base64 writes three bytes as four characters; the rest is room for line breaks. */
const MAX_COVER_CHARS = Math.ceil(MAX_EMBEDDED_COVER_BYTES * 1.4);
const BINARY_START = /<(?:[\w.-]+:)?binary\s[^<>]*>/;
const BINARY_END = /<\/(?:[\w.-]+:)?binary\s*>/;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  textNodeName: '#text',
});

function attr(obj: unknown, key: string): string {
  if (obj == null || typeof obj !== 'object') return '';
  const v = (obj as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : '';
}

function toArray(val: unknown): unknown[] {
  if (Array.isArray(val)) return val;
  if (val != null) return [val];
  return [];
}

/** The id of the image the description names as the cover. */
function coverImageId(head: string): string | null {
  const doc = parser.parse(head) as Record<string, unknown>;
  const fb = (doc['FictionBook'] ?? doc['fictionbook']) as Record<string, unknown> | undefined;
  const description = fb?.['description'] as Record<string, unknown> | undefined;
  const titleInfo = description?.['title-info'] as Record<string, unknown> | undefined;
  const coverpage = titleInfo?.['coverpage'] as Record<string, unknown> | undefined;

  const firstImage = toArray(coverpage?.['image'])[0];
  const href = attr(firstImage, '@_href') || attr(firstImage, '@_l:href');
  return (href.startsWith('#') ? href.slice(1) : href) || null;
}

function parseBinary(markup: string): unknown {
  return (parser.parse(markup) as Record<string, unknown>)['binary'];
}

/**
 * Extract the cover image bytes from an FB2 file.
 * Finds the image referenced by <coverpage><image l:href="#id"/></coverpage>
 * and decodes the matching <binary id="id"> element, passing over every other image unread.
 */
export async function extractFb2Cover(absolutePath: string): Promise<Buffer | null> {
  try {
    return await Fb2Document.read(absolutePath, async (document) => {
      const imageId = coverImageId(await document.readHead());
      if (!imageId) return null;

      let start = await document.passTo(BINARY_START);
      while (start !== null && attr(parseBinary(start.replace(/\/?>$/, '/>')), '@_id') !== imageId) {
        start = await document.passTo(BINARY_START);
      }
      if (start === null || start.endsWith('/>')) return null;

      const { text, end } = await document.collect(BINARY_END, MAX_COVER_CHARS);
      if (end === null) return null;
      const b64 = attr(parseBinary(start + text + end), '#text');
      return b64.trim() ? Buffer.from(b64.replace(/\s+/g, ''), 'base64') : null;
    });
  } catch {
    return null;
  }
}

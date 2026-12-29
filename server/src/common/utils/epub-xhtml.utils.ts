import type { EpubTocItem } from '@bookorbit/types';
import { load, type CheerioAPI } from 'cheerio';

const RUBY_ANNOTATION_ELEMENTS = new Set(['rt', 'rp', 'rtc']);
const RUBY_ANNOTATION_SELECTOR = [...RUBY_ANNOTATION_ELEMENTS].join(', ');

export function isRubyAnnotationElement(name: string): boolean {
  return RUBY_ANNOTATION_ELEMENTS.has(name);
}

export function parseEpubNavigation(xhtml: Buffer, resolveHref: (href: string) => string | undefined): EpubTocItem[] | null {
  const $ = load(xhtml.toString('utf8'), { xml: true });
  const navs = $('body nav');
  const toc = navs
    .filter((_index, nav) => {
      const type = $(nav).attr('epub:type') ?? $(nav).attr('type');
      return type?.split(/\s+/).includes('toc') ?? false;
    })
    .first();
  const list = (toc.length ? toc : navs.first()).children('ol').first();
  return list.length ? readEntries($, list, resolveHref) : null;
}

function readEntries($: CheerioAPI, list: ReturnType<CheerioAPI>, resolveHref: (href: string) => string | undefined): EpubTocItem[] {
  const entries: EpubTocItem[] = [];
  list.children('li').each((_index, item) => {
    const li = $(item);
    const labelNode = li.children('a, span').first();
    labelNode.find(RUBY_ANNOTATION_SELECTOR).remove();
    const label = labelNode.text().replace(/\s+/g, ' ').trim();
    const rawHref = labelNode.is('a') ? labelNode.attr('href')?.trim() : undefined;
    const nested = li.children('ol');
    const children = nested.length ? readEntries($, nested, resolveHref) : [];
    if (label) {
      entries.push({ label, href: rawHref ? resolveHref(rawHref) : undefined, children: children.length ? children : undefined });
    } else {
      for (const child of children) entries.push(child);
    }
  });
  return entries;
}

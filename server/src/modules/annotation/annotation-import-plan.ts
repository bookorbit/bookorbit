import type { AnnotationImportRow } from '@bookorbit/types';

import { quoteKey } from '../position-converter/quote-locator.core';
import type { ExistingQuote } from './annotation-import.repository';

type QuoteRow = Pick<AnnotationImportRow, 'text' | 'cfi'>;

export interface ImportPlan {
  /** Rows the book does not hold, by their place in the list. */
  added: number[];
  /** Trashed highlights the file also holds. */
  deleted: ExistingQuote[];
  /** Rows the book already holds. */
  present: number;
}

/**
 * Sorts a book's rows into new, already there and in the trash. A highlight is the same when its words
 * are. The same words can be marked in several places, so they are counted: a file with two of them
 * against one in the book brings one more, and running the same file again brings none.
 */
export function planImport(rows: readonly QuoteRow[], existing: readonly ExistingQuote[]): ImportPlan {
  const held = new Map<string, ExistingQuote[]>();
  for (const quote of existing) {
    const key = quoteKey(quote.text);
    const list = held.get(key);
    if (list) list.push(quote);
    else held.set(key, [quote]);
  }
  const asked = new Map<string, number[]>();
  for (const [at, row] of rows.entries()) {
    const key = quoteKey(row.text);
    const list = asked.get(key);
    if (list) list.push(at);
    else asked.set(key, [at]);
  }

  const plan: ImportPlan = { added: [], deleted: [], present: 0 };
  for (const [key, places] of asked) {
    const quotes = held.get(key) ?? [];
    const active = quotes.filter((quote) => !quote.deleted).length;
    const present = Math.min(places.length, active);
    const deleted = quotes.filter((quote) => quote.deleted).slice(0, places.length - present);
    const added = places.length - present - deleted.length;
    plan.present += present;
    plan.deleted.push(...deleted);
    if (added === 0) continue;
    // Of several rows with these words, the new ones are those whose place the book does not hold.
    const known = new Set(quotes.map((quote) => quote.cfi));
    const ranked = [...places].sort((a, b) => Number(known.has(rows[a].cfi)) - Number(known.has(rows[b].cfi)) || a - b);
    plan.added.push(...ranked.slice(0, added));
  }
  plan.added.sort((a, b) => a - b);
  return plan;
}

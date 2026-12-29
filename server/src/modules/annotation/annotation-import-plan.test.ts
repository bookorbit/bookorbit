import { describe, expect, it } from 'vitest';

import { planImport } from './annotation-import-plan';
import type { ExistingQuote } from './annotation-import.repository';

let nextId = 1;
function held(text: string, overrides: Partial<ExistingQuote> = {}): ExistingQuote {
  return { id: nextId++, text, cfi: null, deleted: false, ...overrides };
}
const row = (text: string, cfi: string | null = null) => ({ text, cfi });

describe('planImport', () => {
  it('adds only what the book does not hold, reading past case and punctuation', () => {
    const plan = planImport([row('“Simplify, simplify.”'), row('Wait and hope.')], [held('simplify simplify')]);
    expect(plan).toEqual({ added: [1], deleted: [], present: 1 });
  });

  it('keeps trashed highlights apart from new ones', () => {
    const trashed = held('Wait and hope', { deleted: true });
    expect(planImport([row('Wait and hope.'), row('New')], [trashed])).toEqual({ added: [1], deleted: [trashed], present: 0 });
  });

  it('leaves the trash alone when the same words are also in the book', () => {
    expect(planImport([row('Emma')], [held('Emma', { deleted: true }), held('Emma')])).toEqual({ added: [], deleted: [], present: 1 });
  });

  it('adds the same words marked in another place, and nothing when run again', () => {
    const rows = [row('Emma', 'epubcfi(/6/2!/4/2)'), row('Emma', 'epubcfi(/6/4!/4/2)')];
    const first = held('Emma', { cfi: 'epubcfi(/6/2!/4/2)' });
    expect(planImport(rows, [])).toEqual({ added: [0, 1], deleted: [], present: 0 });
    expect(planImport(rows, [first])).toEqual({ added: [1], deleted: [], present: 1 });
    expect(planImport(rows, [first, held('Emma', { cfi: 'epubcfi(/6/4!/4/2)' })])).toEqual({ added: [], deleted: [], present: 2 });
    expect(planImport(rows, [first, held('Emma')])).toEqual({ added: [], deleted: [], present: 2 });
  });
});

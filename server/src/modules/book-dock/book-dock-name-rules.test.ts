import type { BookDockMetadata } from '@bookorbit/types';

import { NameRuleSet, type StoredNameRule } from '../name-rules/name-rule-set';
import { applyNameRulesToDock } from './book-dock-name-rules';

const RULES: StoredNameRule[] = [
  { kind: 'author', fromKey: 'steve king', toNames: ['Stephen King'] },
  { kind: 'narrator', fromKey: 'f. muller', toNames: ['Frank Muller'] },
  { kind: 'tag', fromKey: 'magic; dragons', toNames: ['Magic', 'Dragons'] },
  { kind: 'series', fromKey: 'dt', toNames: ['The Dark Tower'] },
  { kind: 'publisher', fromKey: 'orbit uk', toNames: ['Orbit'] },
  { kind: 'language', fromKey: 'eng', toNames: ['English'] },
];

const rules = new NameRuleSet(RULES, new Set(['ebooks']));

function dock(row: { embedded?: BookDockMetadata; fetched?: BookDockMetadata; selected?: BookDockMetadata }) {
  return applyNameRulesToDock(rules, {
    embeddedMetadata: row.embedded ?? null,
    fetchedMetadata: row.fetched ?? null,
    selectedMetadata: row.selected ?? null,
  });
}

describe('applyNameRulesToDock', () => {
  it('rewrites the names the file brought', () => {
    const embedded = {
      title: 'The Gunslinger',
      authors: ['Steve King'],
      tags: ['Magic; Dragons'],
      seriesName: 'DT',
      publisher: 'Orbit UK',
      language: 'eng',
    };

    expect(dock({ embedded })).toEqual({
      title: 'The Gunslinger',
      authors: ['Stephen King'],
      tags: ['Magic', 'Dragons'],
      seriesName: 'The Dark Tower',
      publisher: 'Orbit',
      language: 'English',
    });
  });

  it('rewrites names a lookup brought into what was picked', () => {
    expect(dock({ fetched: { authors: ['Steve King'] }, selected: { authors: ['Steve King'] } })).toEqual({ authors: ['Stephen King'] });
  });

  it('leaves what a person typed as typed', () => {
    const selected = { authors: ['Steve King'], publisher: 'Orbit UK', genres: ['Ebooks'], seriesMemberships: [{ seriesName: 'DT' }] };

    expect(dock({ embedded: { authors: ['Someone Else'] }, selected: selected as BookDockMetadata })).toBeNull();
  });

  it('rewrites only the arriving names of a list that also holds a typed one', () => {
    expect(
      dock({
        embedded: { genres: ['Ebooks', 'Western'] },
        selected: { genres: ['Ebooks', 'Western', 'Weird West'] },
      }),
    ).toEqual({ genres: ['Western', 'Weird West'] });
  });

  it('keeps one of two names that became the same', () => {
    expect(dock({ embedded: { authors: ['Steve King', 'Stephen King'] } })).toEqual({ authors: ['Stephen King'] });
  });

  it('reads the narrators from the file when none were picked', () => {
    expect(dock({ embedded: { narrators: ['F. Muller'] }, selected: { title: 'Picked' } })).toEqual({
      title: 'Picked',
      narrators: ['Frank Muller'],
    });
  });

  it('rewrites series memberships and keeps the first of two that became one', () => {
    const embedded = {
      seriesMemberships: [
        { seriesName: 'The Dark Tower', seriesIndex: '1' },
        { seriesName: 'DT', seriesIndex: '2' },
      ],
    } as BookDockMetadata;

    expect(dock({ embedded })).toEqual({ seriesMemberships: [{ seriesName: 'The Dark Tower', seriesIndex: '1' }] });
  });

  it.each([
    ['nothing is remembered for the names', { embedded: { authors: ['Ann Leckie'], genres: ['Western'] } }],
    ['there is no metadata', {}],
  ])('answers null when %s', (_label, row) => {
    expect(dock(row)).toBeNull();
  });

  it('answers null when nothing is remembered at all', () => {
    const none = new NameRuleSet([], new Set());

    expect(applyNameRulesToDock(none, { embeddedMetadata: { authors: ['A', 'a'] }, fetchedMetadata: null, selectedMetadata: null })).toBeNull();
  });
});

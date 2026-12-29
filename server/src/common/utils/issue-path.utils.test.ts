import { keepIssueFolders } from './issue-path.utils';

const wired = { seriesMemberships: [{ seriesName: 'Wired', seriesIndex: null, kind: 'periodical' as const }] };

describe('keepIssueFolders', () => {
  it.each([
    ['the year a month sits in', 'Wired/03.pdf', 'Wired/2024/03.pdf', 'Wired/2024/03.pdf'],
    ['the same below a magazine with a new name', 'WIRED UK/03.pdf', 'Wired/2024/03.pdf', 'WIRED UK/2024/03.pdf'],
    ['as many folders as the date needs', 'Wired/01.pdf', 'Scans/Wired/2024/03/01.pdf', 'Wired/2024/03/01.pdf'],
  ])('keeps %s', (_name, target, current, expected) => {
    expect(keepIssueFolders(target, current, wired)).toBe(expected);
  });

  it.each([
    ['a name that has its own date', 'Wired/Wired 2024-03.pdf', 'Wired/2024/Wired 2024-03.pdf'],
    ['a name without any date', 'Wired/Cover story.pdf', 'Wired/Scans/Cover story.pdf'],
    ['a pattern that names the file anew', 'Wired/My favourite.pdf', 'Wired/Wired 2024-03.pdf'],
  ])('files %s where the pattern says', (_name, target, current) => {
    expect(keepIssueFolders(target, current, wired)).toBe(target);
  });

  it('leaves the books of a series alone', () => {
    const series = { seriesMemberships: [{ seriesName: 'Wired', seriesIndex: '3', kind: 'books' as const }] };
    expect(keepIssueFolders('Wired/03.pdf', 'Wired/2024/03.pdf', series)).toBe('Wired/03.pdf');
    expect(keepIssueFolders('Wired/03.pdf', 'Wired/2024/03.pdf', {})).toBe('Wired/03.pdf');
  });
});

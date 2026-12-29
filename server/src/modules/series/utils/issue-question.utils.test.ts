import { readIssuePath } from '@bookorbit/types';

import { askedNumber, clearestExample, datedPartOf } from './issue-question.utils';

function nameOf(relPath: string) {
  const { twoWay } = readIssuePath(relPath, { seriesName: 'Amazing Stories' });
  if (!twoWay) throw new Error(`${relPath} can only be read one way`);
  return { relPath, twoWay };
}

describe('issue question examples', () => {
  it.each([
    ['Amazing Stories/Amazing Stories 07-1928.pdf', '07-1928', '07'],
    ['Amazing Stories/Amazing Stories 07.1928.pdf', '07.1928', '07'],
    ['Amazing Stories/Amazing Stories 07 1928.pdf', '07 1928', '07'],
    ['Amazing Stories/Amazing Stories 1928_07.pdf', '1928_07', '07'],
    ['Amazing Stories/192807.pdf', '192807', '07'],
    ['Amazing Stories/Amazing Stories 1923-07-08.pdf', '1923-07-08', '08'],
    ['Amazing Stories/Amazing Stories 03-12-1927.pdf', '03-12-1927', null],
    ['Amazing Stories/Amazing Stories 03.12.1927.pdf', '03.12.1927', null],
  ])('cuts %s to %s', (path, example, asked) => {
    const name = nameOf(path);
    expect(datedPartOf(name)).toBe(example);
    expect(askedNumber(name.twoWay)).toBe(asked);
  });

  it('writes out a date whose year stands on a folder', () => {
    const { twoWay } = nameOf('Amazing Stories/Amazing Stories 07-1928.pdf');
    expect(datedPartOf({ relPath: 'Amazing Stories/1928/07.pdf', twoWay: { ...twoWay, shape: 'YYYY/NN' } })).toBe('1928/07');
    expect(datedPartOf({ relPath: null, twoWay })).toBe('07-1928');
  });

  it('asks with the first name whose readings are plainly different', () => {
    const names = ['01-08-1927', '05-01-1926', '03-12-1927', '04-02-1927'].map((date) => nameOf(`Amazing Stories/Amazing Stories ${date}.pdf`));
    expect(datedPartOf(clearestExample(names))).toBe('03-12-1927');
    expect(datedPartOf(clearestExample(names.slice(0, 2)))).toBe('01-08-1927');
  });
});

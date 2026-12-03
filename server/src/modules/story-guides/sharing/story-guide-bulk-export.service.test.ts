import { uniqueName } from './story-guide-bulk-export.service';

describe('uniqueName', () => {
  it('numbers names that a computer would hold for the same, and keeps the ending', () => {
    const taken = new Set<string>();
    expect(['Dune.storyguide', 'dune.storyguide', 'DUNE.storyguide', 'Dune Vol. 2.storyguide'].map((name) => uniqueName(name, taken))).toEqual([
      'Dune.storyguide',
      'dune (2).storyguide',
      'DUNE (3).storyguide',
      'Dune Vol. 2.storyguide',
    ]);
  });

  it('steps over a number that a title has of its own', () => {
    const taken = new Set<string>();
    expect(['It (2).storyguide', 'It.storyguide', 'It.storyguide'].map((name) => uniqueName(name, taken))).toEqual([
      'It (2).storyguide',
      'It.storyguide',
      'It (3).storyguide',
    ]);
  });
});

import { guideFileName } from './story-guide-export.service';
import { cleanFileName } from './story-guide-imports.service';

describe('the name of an exported guide', () => {
  const name = (title: string | null, author?: string) => guideFileName({ title, authors: author ? [author, 'Somebody Else'] : [] });

  it('is the title and the first author', () => {
    expect(name('A Study in Scarlet', 'Arthur Conan Doyle')).toBe('A Study in Scarlet - Arthur Conan Doyle.storyguide');
    expect(name('Walden')).toBe('Walden.storyguide');
    expect(name(null)).toBe('Story guide.storyguide');
  });

  it('has nothing a file system refuses, and is never too long', () => {
    expect(name('Who/What: "Why"? <b> \u0000|*', 'A\\B')).toBe('Who What Why b - A B.storyguide');
    expect(name('../../etc/passwd')).toBe('etc passwd.storyguide');
    expect(name('...')).toBe('Story guide.storyguide');
    expect(name('\ud800 half 😀')).toBe('half 😀.storyguide');
    const long = name('😀'.repeat(300));
    expect([...long]).toHaveLength(150 + '.storyguide'.length);
  });
});

describe('the name of a file that was sent', () => {
  it('is shown as it was, without folders and characters that cannot be stored', () => {
    expect(cleanFileName('Dune.storyguide')).toBe('Dune.storyguide');
    expect(cleanFileName('C:\\fakepath\\Dune.storyguide')).toBe('Dune.storyguide');
    expect(cleanFileName('/tmp/\u0000a\ud800b')).toBe('a b');
    expect(cleanFileName('')).toBe('guide.storyguide');
    expect(cleanFileName('x'.repeat(5_000)).length).toBeLessThanOrEqual(255);
    expect(cleanFileName('😀'.repeat(500)).length).toBeLessThanOrEqual(255);
    expect(cleanFileName('😀'.repeat(500)).isWellFormed()).toBe(true);
  });
});

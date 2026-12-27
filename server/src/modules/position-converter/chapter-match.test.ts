import { chapterTextHash, namesakeIndex } from './chapter-match';
import { parseChapterDocument } from './position-converter.core';

const chapter = (body: string) => parseChapterDocument(`<html><head><title>T</title></head><body>${body}</body></html>`);

describe('chapterTextHash', () => {
  it('names the text a reader sees, whatever marks it up', () => {
    const plain = chapterTextHash(chapter('<p>One line. Another.</p>'));
    expect(chapterTextHash(chapter('<p><span id="a">One line.</span>\n   <span id="b">Another.</span></p>'))).toBe(plain);
    expect(chapterTextHash(chapter('<p>One line. Another!</p>'))).not.toBe(plain);
  });
});

describe('namesakeIndex', () => {
  const hrefs = ['OEBPS/text/one.xhtml', 'OEBPS/text/My%20Chapter.xhtml', 'OEBPS/a/same.xhtml', 'OEBPS/b/same.xhtml'];

  it('goes by full path, then by a file name only one item has', () => {
    expect(namesakeIndex(hrefs, 'OEBPS/b/same.xhtml')).toBe(3);
    expect(namesakeIndex(hrefs, 'EPUB/one.xhtml')).toBe(0);
    expect(namesakeIndex(hrefs, 'EPUB/My Chapter.xhtml')).toBe(1);
  });

  it('does not guess between two items with the name, or without one', () => {
    expect(namesakeIndex(hrefs, 'EPUB/same.xhtml')).toBeNull();
    expect(namesakeIndex(hrefs, 'OEBPS/text/two.xhtml')).toBeNull();
    expect(namesakeIndex(['a%zz.xhtml'], 'a%zz.xhtml')).toBe(0);
  });
});

import { parsePdfInfoOutput } from './pdf-poppler-metadata';

describe('parsePdfInfoOutput', () => {
  it('extracts metadata fields from pdfinfo output', () => {
    const parsed = parsePdfInfoOutput(`
Title:           Lonely Planet - Southern Italy
Keywords:        Magazine, Travel
Author:          Lonely Planet
Subject:         Travel guide
Creator:         Adobe InDesign CS6 (Windows)
Producer:        Adobe PDF Library 10.0.1
Pages:           299
Encrypted:       yes (print:yes copy:no change:no addNotes:yes algorithm:RC4)
`);

    expect(parsed).toEqual({
      title: 'Lonely Planet - Southern Italy',
      author: 'Lonely Planet',
      subject: 'Travel guide',
      keywords: 'Magazine, Travel',
      creator: 'Adobe InDesign CS6 (Windows)',
      producer: 'Adobe PDF Library 10.0.1',
      pageCount: 299,
    });
  });

  it('returns nulls for missing or blank fields', () => {
    const parsed = parsePdfInfoOutput(`
Title:
Pages:           unknown
`);

    expect(parsed).toEqual({
      title: null,
      author: null,
      subject: null,
      keywords: null,
      creator: null,
      producer: null,
      pageCount: null,
    });
  });

  it('keeps a text that runs over several lines, and what looks like a field in it', () => {
    const parsed = parsePdfInfoOutput(
      [
        'Title:           One',
        'Two',
        'Subject:         First\r',
        '',
        'Author: not a field',
        'Author:          Someone',
        'Custom Metadata: no',
        'Pages:           3',
      ].join('\n'),
    );

    expect(parsed).toMatchObject({ title: 'One\nTwo', subject: 'First\r\n\nAuthor: not a field', author: 'Someone', pageCount: 3 });
  });

  it('does not take the title of the standard a PDF/X file follows for its own', () => {
    const block = 'PDF subtype:    PDF/X-3:2002\n    Title:         ISO 15930 - Electronic document file format\n';

    expect(parsePdfInfoOutput(`Title:           Why\nPages:           35\n${block}`)).toMatchObject({ title: 'Why', pageCount: 35 });
    expect(parsePdfInfoOutput(`Pages:           35\n${block}`).title).toBeNull();
  });
});

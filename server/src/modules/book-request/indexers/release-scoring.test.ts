import type { ReleaseCandidate } from './indexer-adapter';
import { rejectRelease, scoreRelease, toReleaseItem, type ScoringRequest } from './release-scoring';

function request(overrides: Partial<ScoringRequest> = {}): ScoringRequest {
  return {
    title: 'Dune',
    authors: ['Frank Herbert'],
    seriesName: null,
    seriesIndex: null,
    isbn13: null,
    isbn10: null,
    isbns: [],
    mediaKind: 'ebook',
    preferredFormats: [],
    language: null,
    tiers: [],
    ...overrides,
  };
}

function release(overrides: Partial<ReleaseCandidate> = {}): ReleaseCandidate {
  return {
    indexerId: 1,
    guid: 'g1',
    title: 'Frank Herbert - Dune (2005) [EPUB]',
    sizeBytes: 2 * 1024 * 1024,
    seeders: 20,
    leechers: 3,
    ...overrides,
  };
}

function pointsFor(scored: ReturnType<typeof scoreRelease>, code: string): number | undefined {
  return scored.reasons.find((reason) => reason.code === code)?.points;
}

describe('rejectRelease', () => {
  it('drops a release nobody is seeding', () => {
    expect(rejectRelease(release({ seeders: 0 }), request())).toBe('no seeders');
  });

  it('drops a release whose format belongs to a different medium', () => {
    expect(rejectRelease(release({ format: 'mp3' }), request({ mediaKind: 'ebook' }))).toContain('not a ebook format');
    expect(rejectRelease(release({ format: 'epub' }), request({ mediaKind: 'audiobook' }))).toContain('not a audiobook format');
  });

  it('accepts pdf as an ebook format', () => {
    expect(rejectRelease(release({ format: 'pdf' }), request({ mediaKind: 'ebook' }))).toBeNull();
  });

  it.each(['cbz', 'cbr', 'cb7', 'cbx'])('accepts %s for non-audio requests but rejects it for audiobooks', (format) => {
    const candidate = release({ format, title: `Saga [${format.toUpperCase()}]` });
    expect(rejectRelease(candidate, request())).toBeNull();
    expect(rejectRelease(candidate, request({ mediaKind: 'audiobook' }))).toContain('not a audiobook format');
  });

  it('recognizes comic archives from scene names when the provider omits the format', () => {
    const candidate = release({ title: 'Saga - Brian K Vaughan [CBZ]', format: undefined });
    const criteria = request({ title: 'Saga', authors: ['Brian K Vaughan'], preferredFormats: ['cbz'] });
    expect(rejectRelease(candidate, criteria)).toBeNull();
    expect(toReleaseItem(scoreRelease(candidate, criteria), 'example', criteria)).toMatchObject({ format: 'cbz', formats: ['cbz'] });
  });

  it('accepts mixed book and comic formats while keeping audio-only releases out', () => {
    expect(rejectRelease(release({ format: 'CBR PDF' }), request())).toBeNull();
    expect(rejectRelease(release({ format: 'CBZ EPUB' }), request())).toBeNull();
    expect(rejectRelease(release({ format: 'm4b mp3', title: 'Saga' }), request())).toContain('not a ebook format');
  });

  it('matches a comic format preference and release profile for a non-audio request', () => {
    const criteria = request({
      title: 'Saga',
      authors: ['Brian K Vaughan'],
      preferredFormats: ['cbz'],
      tiers: [{ id: 'comic', name: 'Comic archives', conditions: { formats: ['cbz', 'cbr'] } }],
    });
    const candidate = release({ format: 'cbz', title: 'Saga - Brian K Vaughan [CBZ]' });
    expect(rejectRelease(candidate, criteria)).toBeNull();
    const scored = scoreRelease(candidate, criteria);
    expect(pointsFor(scored, 'preferredFormat')).toBeGreaterThan(0);
    expect(toReleaseItem(scored, 'example', criteria)).toMatchObject({ tier: 0, formats: ['cbz'] });
  });

  it('compares only the language subtag, so eng and en agree', () => {
    expect(rejectRelease(release({ language: 'ENG' }), request({ language: 'en' }))).toBeNull();
    expect(rejectRelease(release({ language: 'de' }), request({ language: 'en' }))).toContain('not en');
  });

  /**
   * A tracker states ISO 639-2 while a request states ISO 639-1, and most of the pairs that do not
   * share a prefix are major languages. Truncating "spa" to "sp" would drop every Spanish release.
   */
  it('maps a three-letter code that does not truncate to its two-letter form', () => {
    for (const [released, requested] of [
      ['spa', 'es'],
      ['ger', 'de'],
      ['deu', 'de'],
      ['swe', 'sv'],
      ['jpn', 'ja'],
      ['dut', 'nl'],
      ['zho', 'zh'],
    ]) {
      expect(rejectRelease(release({ language: released }), request({ language: requested }))).toBeNull();
    }

    expect(rejectRelease(release({ language: 'spa' }), request({ language: 'de' }))).toContain('not de');
  });

  /**
   * A torznab proxy publishes the language in the release title rather than as an attribute, so
   * without this fallback the filter above silently stops running for every torznab indexer.
   * Titles are real Prowlarr output.
   */
  it('reads the language from a title flag when the indexer stated no attribute', () => {
    const audiobook = (title: string) => release({ title, sizeBytes: 900 * 1024 * 1024, language: undefined });
    const asked = (language: string) => request({ title: 'Project Hail Mary', mediaKind: 'audiobook', language });

    const dutch = audiobook('Project Hail Mary by Andy Weir [DUT / M4B]');
    expect(rejectRelease(dutch, asked('en'))).toContain('not en');
    expect(rejectRelease(dutch, asked('nl'))).toBeNull();

    expect(rejectRelease(audiobook('Project Hail Mary by Andy Weir [ENG / MP3]'), asked('en'))).toBeNull();
    expect(rejectRelease(audiobook('Project Hail Mary by Andy Weir [DAN / MP3]'), asked('en'))).toContain('not en');
  });

  it('prefers a stated language attribute over the title flag', () => {
    const candidate = release({ title: 'Dune [DUT / EPUB]', language: 'eng' });
    expect(rejectRelease(candidate, request({ language: 'en' }))).toBeNull();
  });

  it('reads a full scene language flag when a release label follows it', () => {
    const danish = release({ title: 'Hilary.Mantel.Wolf.Hall.2011.DANiSH.RETAiL.ePub.eBOOK-DECiPHER', language: undefined });

    expect(rejectRelease(danish, request({ title: 'Wolf Hall', authors: ['Hilary Mantel'], language: 'en' }))).toContain('not en');
    expect(rejectRelease(danish, request({ title: 'Wolf Hall', authors: ['Hilary Mantel'], language: 'da' }))).toBeNull();
  });

  it('does not read a full language name in the work title as a scene flag', () => {
    const titled = release({ title: 'Peter Ho Davies - The Welsh Girl [EPUB]', language: undefined });

    expect(rejectRelease(titled, request({ title: 'The Welsh Girl', authors: ['Peter Ho Davies'], language: 'en' }))).toBeNull();
  });

  /**
   * The filter must stay skipped rather than reject on a language it invented. `normalizeLanguage`
   * truncates an unknown token to two letters, which would otherwise read "[VIP]" as Vietnamese.
   */
  it('leaves the language unstated when no bracketed flag is a known code', () => {
    for (const title of [
      'Frank Herbert - Dune (2005) [EPUB]',
      'Dune [VIP]',
      'Dune [HQ / EPUB]',
      'Dune Messiah',
      '[1818] Mary Shelley - Frankenstein',
    ]) {
      expect(rejectRelease(release({ title, format: undefined, language: undefined }), request({ language: 'en' }))).toBeNull();
    }
  });

  /** "lit" is Lithuanian and also the Microsoft Reader format; on a book tracker it is the format. */
  it('does not read a format token in brackets as a language', () => {
    const candidate = release({ title: 'Dune [EPUB / LIT]', format: undefined, language: undefined });
    expect(rejectRelease(candidate, request({ language: 'en' }))).toBeNull();
  });

  it('keeps a release whose indexer reported no seeder count at all', () => {
    expect(rejectRelease(release({ seeders: null }), request())).toBeNull();
  });

  it('keeps a release stating several formats when one of them fits the medium', () => {
    expect(rejectRelease(release({ format: 'm4a mp3' }), request({ mediaKind: 'audiobook' }))).toBeNull();
    expect(rejectRelease(release({ format: 'm4a mp3' }), request({ mediaKind: 'ebook' }))).toContain('not a ebook format');
  });

  /**
   * This used to be a hard filter, back when the dock was one row per file and a thirty-track
   * release imported track one and reported success. The dock holds units now, so hiding these
   * would hide the multi-format releases that are the best thing a tracker can offer.
   */
  it('keeps a release the indexer says holds more than one primary file', () => {
    expect(rejectRelease(release({ primaryFileCount: 30 }), request())).toBeNull();
    expect(rejectRelease(release({ primaryFileCount: 1 }), request())).toBeNull();
  });

  it('keeps a release whose only file signal is a bare count, which scoring penalises instead', () => {
    expect(rejectRelease(release({ fileCount: 30 }), request())).toBeNull();
  });
});

describe('scoreRelease', () => {
  it('scores a clean title and author match well above a title-only one', () => {
    const matched = scoreRelease(release(), request());
    const wrongAuthor = scoreRelease(release({ title: 'Dune - Someone Else [EPUB]' }), request());

    expect(matched.score).toBeGreaterThan(wrongAuthor.score);
  });

  it('ranks an exact work above related titles from the same author and series', () => {
    const asked = request({ title: 'Wolf Hall', authors: ['Hilary Mantel'] });
    const exact = scoreRelease(release({ title: 'Hilary Mantel - [Wolf Hall 01] - Wolf Hall (epub)', seeders: null }), asked);
    const pictureBook = scoreRelease(
      release({ title: 'Hilary.Mantel.Ben.Miles.-.The.Wolf.Hall.Picture.Book.2022.RETAIL.EPUB.eBook-CTO', seeders: null }),
      asked,
    );
    const sequel = scoreRelease(
      release({ title: 'Hilary Mantel - [The Wolf Hall Trilogy 03] - The Mirror and the Light (epub)', seeders: null }),
      asked,
    );

    expect(pointsFor(exact, 'authorMatch')).toBe(61);
    expect(exact.score).toBeGreaterThan(pictureBook.score);
    expect(exact.score).toBeGreaterThan(sequel.score);
    expect(new Set([exact.score, pictureBook.score, sequel.score]).size).toBe(3);
  });

  it('retains numbers that are part of the requested title', () => {
    const scored = scoreRelease(
      release({ title: 'George Orwell - 1984 (Retail EPUB)', seeders: null }),
      request({ title: '1984', authors: ['George Orwell'] }),
    );

    expect(pointsFor(scored, 'authorMatch')).toBe(61);
  });

  it('removes the match points from a different volume of the requested series', () => {
    const asked = request({ title: 'Example Title', authors: ['Author Name'], seriesName: 'Example Title', seriesIndex: 1 });
    const wrongVolume = scoreRelease(release({ title: 'Example Title 3 - Author Name [M4B]', format: 'm4b' }), asked);
    const requestedVolume = scoreRelease(release({ title: 'Example Title 1 - Author Name [M4B]', format: 'm4b' }), asked);
    const unnumbered = scoreRelease(release({ title: 'Example Title - Author Name [M4B]', format: 'm4b' }), asked);

    expect(pointsFor(wrongVolume, 'titleMatch')).toBe(0);
    expect(wrongVolume.score).toBeLessThan(50);
    expect(pointsFor(requestedVolume, 'authorMatch')).toBe(61);
    expect(pointsFor(unnumbered, 'authorMatch')).toBe(61);
  });

  /** A tracker that states the series outright is believed over a number guessed out of the name. */
  describe('umlauts a release name spells out', () => {
    const asked = request({ title: 'Phönix', authors: ['Frank Schätzing'], mediaKind: 'audiobook', preferredFormats: ['m4b'] });

    it.each(['Frank.Schaetzing.-.Phoenix.German.M4B-GRP', 'Frank.Schätzing.-.Phönix.German.M4B-GRP', 'Frank.Schatzing.-.Phonix.German.M4B-GRP'])(
      'gives %s the full match',
      (title) => {
        expect(pointsFor(scoreRelease(release({ title }), asked), 'authorMatch')).toBe(61);
      },
    );

    it('matches a request typed in plain letters against a release that kept the umlauts', () => {
      const plain = { ...asked, title: 'Phoenix', authors: ['Frank Schaetzing'] };
      const stated = release({ bookTitle: 'Phönix', author: 'Frank Schätzing', format: 'm4b' });
      expect(pointsFor(scoreRelease(stated, plain), 'authorMatch')).toBe(61);
    });

    it('still marks a different book down', () => {
      const other = scoreRelease(release({ title: 'Frank.Schaetzing.-.Der.Schwarm.German.M4B-GRP' }), asked);
      expect(other.reasons[0].points).toBeLessThan(25);
    });
  });

  describe('a volume or pack in a release name', () => {
    const seriesName = 'Sousou no Frieren';
    const asked = request({ title: seriesName, authors: [], seriesName, seriesIndex: 4 });
    const score = (suffix: string, overrides: Partial<ReleaseCandidate> = {}) =>
      scoreRelease(release({ title: `${seriesName} ${suffix}`, seeders: 60, ...overrides }), asked);

    it('keeps the requested volume eligible and puts a different one below the auto-grab floor', () => {
      const right = score('v04 (2023) (Digital)');
      const wrong = score('v08 (2023) (Digital)');
      expect(pointsFor(right, 'titleMatch')).toBe(61);
      expect(pointsFor(wrong, 'titleMatch')).toBe(0);
      expect(wrong.score).toBeLessThan(50);
    });

    it.each(['v01-10 (Digital)', 'Vol. 1-10', '01-10', 'V.04-08', 'v01-04', 'Vol. 3.5 - 4.5', 'v4.5'])('keeps match points for %s', (suffix) => {
      expect(pointsFor(score(suffix), 'titleMatch')).toBeGreaterThan(0);
    });

    it.each(['v05-10 (Digital)', 'Vol. 1-3', '01-03', 'V.08', 'v5.5', 'v08 (2023) (Digital) (1r0n)'])('removes match points for %s', (suffix) => {
      expect(pointsFor(score(suffix), 'titleMatch')).toBe(0);
    });

    it('prefers a stated position over the title in either direction', () => {
      expect(pointsFor(score('v08', { series: [{ name: seriesName, position: '1-10' }] }), 'titleMatch')).toBe(61);
      expect(pointsFor(score('v01-10', { series: [{ name: seriesName, position: '8' }] }), 'titleMatch')).toBe(0);
    });

    it('still gives a matching ISBN priority over a conflicting volume', () => {
      const scored = scoreRelease(release({ title: `${seriesName} v08`, isbn: '9780441013593' }), { ...asked, isbn13: '9780441013593' });
      expect(pointsFor(scored, 'isbnMatch')).toBe(61);
    });

    it('checks the book title before the decorated release name', () => {
      expect(pointsFor(score('v04', { bookTitle: `${seriesName} v08` }), 'titleMatch')).toBe(0);
      expect(pointsFor(score('v08', { bookTitle: seriesName }), 'titleMatch')).toBe(0);
    });
  });

  describe('a series position the source states', () => {
    const asked = request({ title: 'Be Still My Vampire Heart', authors: ['Kerrelyn Sparks'], seriesName: 'Love at Stake', seriesIndex: 3 });
    const title = 'Kerrelyn Sparks - Be Still My Vampire Heart [M4B]';

    it('removes the match points from a stated different volume', () => {
      const scored = scoreRelease(release({ title, format: 'm4b', series: [{ name: 'Love at Stake', position: '4' }] }), asked);
      expect(pointsFor(scored, 'titleMatch')).toBe(0);
    });

    it('keeps them for the stated requested volume, however the source pads it', () => {
      const scored = scoreRelease(release({ title, format: 'm4b', series: [{ name: 'love at stake', position: '03' }] }), asked);
      expect(pointsFor(scored, 'authorMatch')).toBe(61);
    });

    it('scores the same pack range equally in the title and in the stated position', () => {
      const pack = release({
        title: 'Love at Stake Book 1-16 - Kerrelyn Sparks [M4B]',
        format: 'm4b',
        series: [{ name: 'Love at Stake', position: '1-16, 13.5' }],
      });
      const unstated = release({ title: pack.title, format: 'm4b' });
      const packAsked = request({ ...asked, title: 'Love at Stake' });

      const statedPoints = pointsFor(scoreRelease(pack, packAsked), 'authorMatch');
      expect(statedPoints).toBeGreaterThan(0);
      expect(pointsFor(scoreRelease(unstated, packAsked), 'authorMatch')).toBe(statedPoints);
    });

    it('removes them from a pack whose stated range leaves the requested book out', () => {
      const scored = scoreRelease(release({ title, format: 'm4b', series: [{ name: 'Love at Stake', position: '5-8' }] }), asked);
      expect(pointsFor(scored, 'titleMatch')).toBe(0);
    });

    /**
     * Seen live on 2026-12-01: "Threshing Day" is The Empyrean 3.5, the request form stored it as 3,
     * and the tracker's stated 3.5 marked the right release as another volume.
     */
    it('keeps them for a half-numbered book the request could only store as a whole number', () => {
      const novella = request({ title: 'Threshing Day', authors: ['Rebecca Yarros'], seriesName: 'The Empyrean', seriesIndex: 3 });
      const stated = (position: string) =>
        scoreRelease(
          release({ title: 'Rebecca Yarros - Threshing Day [M4B]', format: 'm4b', series: [{ name: 'The Empyrean', position }] }),
          novella,
        );

      expect(pointsFor(stated('3.5'), 'authorMatch')).toBe(61);
      expect(pointsFor(stated('1-2, 3.5'), 'authorMatch')).toBe(61);
      expect(pointsFor(stated('3.5-5'), 'authorMatch')).toBe(61);
      expect(pointsFor(stated('2.5'), 'titleMatch')).toBe(0);
      expect(pointsFor(stated('4'), 'titleMatch')).toBe(0);
      expect(pointsFor(stated('1-2'), 'titleMatch')).toBe(0);
    });

    it('ignores a position stated for another series, or one it cannot read', () => {
      const otherSeries = scoreRelease(release({ title, format: 'm4b', series: [{ name: 'Vampire Universe', position: '9' }] }), asked);
      const unreadable = scoreRelease(release({ title, format: 'm4b', series: [{ name: 'Love at Stake', position: 'omnibus' }] }), asked);

      expect(pointsFor(otherSeries, 'authorMatch')).toBe(61);
      expect(pointsFor(unreadable, 'authorMatch')).toBe(61);
    });
  });

  it('does not mistake a publication year after the series name for a volume', () => {
    const scored = scoreRelease(
      release({ title: 'Example Title 2020 - Author Name [EPUB]' }),
      request({ title: 'Example Title', authors: ['Author Name'], seriesName: 'Example Title', seriesIndex: 1 }),
    );

    expect(pointsFor(scored, 'authorMatch')).toBe(61);
  });

  it('does not count a terminal scene group as part of the work title', () => {
    const scored = scoreRelease(
      release({ title: 'Hilary.Mantel.Wolf.Hall.2011.DANiSH.RETAiL.ePub.eBOOK-DECiPHER', seeders: null }),
      request({ title: 'Wolf Hall', authors: ['Hilary Mantel'] }),
    );

    expect(pointsFor(scored, 'authorMatch')).toBe(61);
  });

  it('treats an ISBN in the release name as decisive', () => {
    const scored = scoreRelease(release({ title: 'Dune 9780441013593 [EPUB]' }), request({ isbn13: '978-0-441-01359-3' }));

    expect(pointsFor(scored, 'isbnMatch')).toBe(61);
  });

  /**
   * Library Genesis prints every ISBN it holds against a row, and it holds some against the wrong
   * one. Such a row used to take a full match and lead the picker ahead of the right book.
   */
  it('refuses to let a matching ISBN carry a release about a different book', () => {
    const scored = scoreRelease(
      release({ title: 'Cooking for Beginners', bookTitle: 'Cooking for Beginners', author: 'Someone Else', isbn: '9780441013593' }),
      request({ isbn13: '978-0-441-01359-3' }),
    );

    expect(pointsFor(scored, 'isbnMatch')).toBeUndefined();
    expect(pointsFor(scored, 'titleMatch')).toBe(0);
  });

  it('still takes an ISBN stated beside a title that agrees at all', () => {
    const scored = scoreRelease(
      release({ title: 'Dune Messiah', bookTitle: 'Dune Messiah', author: 'Frank Herbert', isbn: '9780441013593' }),
      request({ isbn13: '978-0-441-01359-3' }),
    );

    expect(pointsFor(scored, 'isbnMatch')).toBe(61);
  });

  /**
   * A request holds the canonical ISBN-13, while catalogues that predate it print the 10 the book
   * was published under. Without converting the printed one, the two never compare equal and the
   * decisive sixty-one points were missed on exactly the sources most likely to state an ISBN.
   */
  it('matches an ISBN-10 a release prints against the canonical ISBN-13 requested', () => {
    const scored = scoreRelease(
      release({ title: 'Dune', bookTitle: 'Dune', author: 'Frank Herbert', isbn: '0441013597' }),
      request({ isbn13: '9780441013593' }),
    );

    expect(pointsFor(scored, 'isbnMatch')).toBe(61);
  });

  /**
   * Checksum-gated: an unvalidated ten-digit run is as likely to be an ASIN or a catalogue number,
   * and converting one would manufacture a 13 that matches a different book outright.
   */
  it('does not convert a ten-digit run that is not a valid ISBN-10', () => {
    const scored = scoreRelease(
      release({ title: 'Dune', bookTitle: 'Dune', author: 'Frank Herbert', isbn: '0441013590' }),
      request({ isbn13: '9780441013593' }),
    );

    expect(pointsFor(scored, 'isbnMatch')).toBeUndefined();
  });

  it('rewards a preferred format over a merely acceptable one', () => {
    const preferred = scoreRelease(release({ format: 'epub' }), request({ preferredFormats: ['epub'] }));
    const acceptable = scoreRelease(release({ format: 'epub' }), request({ preferredFormats: ['azw3'] }));

    expect(pointsFor(preferred, 'preferredFormat')).toBeGreaterThan(pointsFor(acceptable, 'knownFormat')!);
  });

  it('reads the format out of the scene name when the indexer states none', () => {
    const scored = scoreRelease(release({ title: 'Dune - Frank Herbert [AZW3]' }), request({ preferredFormats: ['azw3'] }));

    expect(scored.reasons.find((reason) => reason.code === 'preferredFormat')?.detail).toBe('azw3');
  });

  /** MyAnonaMouse states file types as "m4a mp3"; scoring that as unknown throws away the signal. */
  it('reads a preferred format out of a multi-format field', () => {
    const scored = scoreRelease(release({ title: 'Dune', format: 'm4a mp3' }), request({ mediaKind: 'audiobook', preferredFormats: ['mp3'] }));

    expect(scored.reasons.find((reason) => reason.code === 'preferredFormat')?.detail).toBe('mp3');
  });

  it('scores no seeder bonus when the indexer reported no count, rather than a zero-seeder one', () => {
    const scored = scoreRelease(release({ seeders: null }), request());

    expect(scored.reasons.some((reason) => reason.code === 'seeders')).toBe(false);
  });

  it('penalises a size that cannot be the requested medium', () => {
    const sample = scoreRelease(release({ sizeBytes: 4 * 1024 }), request());

    expect(pointsFor(sample, 'suspiciousSize')).toBeLessThan(0);
    expect(sample.score).toBeLessThan(scoreRelease(release(), request()).score);
  });

  it('saturates the seeder bonus, so 200 against 400 barely differs but 1 against 20 does', () => {
    const one = pointsFor(scoreRelease(release({ seeders: 1 }), request()), 'seeders')!;
    const twenty = pointsFor(scoreRelease(release({ seeders: 20 }), request()), 'seeders')!;
    const twoHundred = pointsFor(scoreRelease(release({ seeders: 200 }), request()), 'seeders')!;
    const fourHundred = pointsFor(scoreRelease(release({ seeders: 400 }), request()), 'seeders')!;

    expect(twenty - one).toBeGreaterThan(5);
    expect(fourHundred - twoHundred).toBe(0);
  });

  it('penalises a release carrying far more files than one book in several formats', () => {
    const scored = scoreRelease(release({ fileCount: 30 }), request());

    expect(pointsFor(scored, 'likelySeveralBooks')).toBeLessThan(0);
  });

  /**
   * Three formats plus a cover and an `.opf` is five files and one perfectly ordinary book. It
   * used to lose twenty points for that, which was enough to drop it under an 80 auto-grab floor.
   */
  it('does not penalise one book carried in several formats', () => {
    const scored = scoreRelease(release({ fileCount: 5 }), request());

    expect(pointsFor(scored, 'likelySeveralBooks')).toBeUndefined();
  });

  /** A release holding several book files is ordinary now, and must not be hidden from the list. */
  it('keeps a multi-file release in the results rather than filtering it out', () => {
    const scored = scoreRelease(release({ fileCount: 5, primaryFileCount: 3 }), request());

    expect(scored.score).toBeGreaterThan(0);
  });

  /**
   * The ceiling is the point of the weight table, not an incidental bound: every reason is rounded
   * on its own, so a fractional weight would land this on 99 or 101 and quietly stop the score
   * reading as a percentage. Asserting the exact number is what catches that.
   */
  it('reaches exactly 100 when everything goes right, and never drops below 0', () => {
    const best = scoreRelease(
      release({ title: 'Dune - Frank Herbert 9780441013593 [EPUB]', seeders: 900, freeleech: true, format: 'epub' }),
      request({ isbn13: '9780441013593', preferredFormats: ['epub'] }),
    );
    const worst = scoreRelease(release({ title: 'Unrelated', sizeBytes: 1, seeders: 1, fileCount: 40 }), request());

    expect(best.score).toBe(100);
    expect(worst.score).toBeGreaterThanOrEqual(0);
  });

  /** Freeleech is five of the hundred, so the same release without it tops out five short. */
  describe('abridged', () => {
    const asked = request({ mediaKind: 'audiobook', preferredFormats: ['m4b'] });
    const perfect = { title: 'Frank Herbert - Dune [M4B]', format: 'm4b', sizeBytes: 900 * 1024 * 1024, seeders: 200, freeleech: true };

    it('penalises a release the source calls abridged, enough to fall below the default automatic floor', () => {
      const scored = scoreRelease(release({ ...perfect, abridged: true }), asked);
      expect(pointsFor(scored, 'abridged')).toBe(-25);
      expect(scored.score).toBeLessThan(80);
    });

    it('reads it from the release name where the source has no field for it', () => {
      expect(pointsFor(scoreRelease(release({ ...perfect, title: 'Frank Herbert - Dune (Abridged) [M4B]' }), asked), 'abridged')).toBe(-25);
    });

    it('leaves an unabridged release, or one that says neither, alone', () => {
      expect(pointsFor(scoreRelease(release({ ...perfect, abridged: false }), asked), 'abridged')).toBeUndefined();
      expect(pointsFor(scoreRelease(release({ ...perfect, title: 'Frank Herbert - Dune (Unabridged) [M4B]' }), asked), 'abridged')).toBeUndefined();
      expect(pointsFor(scoreRelease(release(perfect), asked), 'abridged')).toBeUndefined();
    });

    it('believes the source over the name', () => {
      expect(pointsFor(scoreRelease(release({ ...perfect, title: 'Dune (Abridged)', abridged: false }), asked), 'abridged')).toBeUndefined();
    });
  });

  it('caps an otherwise perfect release at 95 when it is not freeleech', () => {
    const scored = scoreRelease(
      release({ title: 'Dune - Frank Herbert 9780441013593 [EPUB]', seeders: 900, freeleech: false, format: 'epub' }),
      request({ isbn13: '9780441013593', preferredFormats: ['epub'] }),
    );

    expect(scored.score).toBe(95);
  });
});

describe('toReleaseItem', () => {
  /**
   * MyAnonaMouse publishes `filetypes` alphabetically, so leading with the indexer's first token
   * labelled a release holding the requested epub as an AZW3, and faceting on that one value hid
   * it from a filter on EPUB entirely.
   */
  it('carries every format the release claims, the requested ones first', () => {
    const candidate = release({ title: 'Frank Herbert - Dune', format: 'azw3 epub mobi' });
    const scored = scoreRelease(candidate, request({ preferredFormats: ['epub'] }));

    const item = toReleaseItem(scored, 'myanonamouse', request({ preferredFormats: ['epub'] }));

    expect(item.formats).toEqual(['epub', 'azw3', 'mobi']);
    expect(item.format).toBe('epub');
  });

  /** Shown and filtered on by the picker, never scored: who reads a recording says nothing about its match. */
  it('carries the narrators an indexer names without scoring them, and an empty list where it names none', () => {
    const named = release({ title: 'J.R.R. Tolkien - The Hobbit', narrators: ['Andy Serkis', 'Rob Inglis'] });
    const unnamed = release({ title: 'J.R.R. Tolkien - The Hobbit' });

    const namedItem = toReleaseItem(scoreRelease(named, request()), 'myanonamouse', request());
    const unnamedItem = toReleaseItem(scoreRelease(unnamed, request()), 'myanonamouse', request());

    expect(namedItem.narrators).toEqual(['Andy Serkis', 'Rob Inglis']);
    expect(unnamedItem.narrators).toEqual([]);
    expect(namedItem.score).toBe(unnamedItem.score);
    expect(namedItem.reasons).toEqual(unnamedItem.reasons);
  });

  it('carries series, edition markers, completed downloads and whether there is a cover', () => {
    const described = release({
      series: [{ name: 'Dune', position: '1' }, { name: 'Dune Universe' }],
      abridged: false,
      dramatized: true,
      grabs: 1240,
      coverUrl: 'https://cdn.example.com/1.webp',
    });
    const bare = release();

    const item = toReleaseItem(scoreRelease(described, request()), 'myanonamouse', request());
    const bareItem = toReleaseItem(scoreRelease(bare, request()), 'myanonamouse', request());

    expect(item).toMatchObject({
      series: [
        { name: 'Dune', position: '1' },
        { name: 'Dune Universe', position: null },
      ],
      abridged: false,
      dramatized: true,
      grabs: 1240,
      hasCover: true,
    });
    expect(item).not.toHaveProperty('coverUrl');
    expect(bareItem).toMatchObject({ series: [], abridged: null, dramatized: false, grabs: null, hasCover: false });
  });

  /** With nothing preferred there is nothing to promote, so the indexer's order stands. */
  it('keeps the indexer order where the request prefers no format', () => {
    const candidate = release({ title: 'Frank Herbert - Dune', format: 'azw3 epub mobi' });
    const scored = scoreRelease(candidate, request());

    expect(toReleaseItem(scored, 'myanonamouse', request()).formats).toEqual(['azw3', 'epub', 'mobi']);
  });

  /** Several preferred formats rank against each other in the order the request asked for them. */
  it('orders the preferred formats by preference', () => {
    const candidate = release({ title: 'Frank Herbert - Dune', format: 'azw3 epub mobi' });
    const scoringRequest = request({ preferredFormats: ['mobi', 'epub'] });
    const scored = scoreRelease(candidate, scoringRequest);

    expect(toReleaseItem(scored, 'myanonamouse', scoringRequest).formats).toEqual(['mobi', 'epub', 'azw3']);
  });

  it('falls back to the formats named in the release title', () => {
    const scored = scoreRelease(release(), request({ preferredFormats: ['epub'] }));

    expect(toReleaseItem(scored, 'jackett', request({ preferredFormats: ['epub'] })).formats).toEqual(['epub']);
  });

  it('states no format where neither the field nor the title names one', () => {
    const scored = scoreRelease(release({ title: 'Frank Herbert - Dune' }), request());
    const item = toReleaseItem(scored, 'jackett', request());

    expect(item.formats).toEqual([]);
    expect(item.format).toBeNull();
  });

  it('carries the closest profile tier and why an unknown format missed it', () => {
    const scoringRequest = request({
      tiers: [
        { id: 'strict', name: 'Strict EPUB', conditions: { formats: ['epub'], languages: ['en'] } },
        { id: 'everyday', name: 'Everyday EPUB', conditions: { formats: ['epub'] } },
      ],
    });
    const scored = scoreRelease(release({ title: 'Frank Herbert - Dune', format: null }), scoringRequest);

    expect(toReleaseItem(scored, 'nzb.life', scoringRequest).profileMismatch).toEqual({
      tier: 1,
      tierName: 'Everyday EPUB',
      failures: [{ code: 'formatUnknown', expected: ['epub'] }],
    });
  });
});

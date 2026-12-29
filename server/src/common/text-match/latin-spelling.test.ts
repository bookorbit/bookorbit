import { spellOutUmlauts, toPlainLatin } from './latin-spelling';

describe('spellOutUmlauts', () => {
  it('writes each umlaut as two letters, keeping the case readable', () => {
    expect(spellOutUmlauts('Ärger, Öl und Übermut für schöne Bären')).toBe('Aerger, Oel und Uebermut fuer schoene Baeren');
  });

  it('reads an umlaut stored as a letter and a separate mark', () => {
    expect(spellOutUmlauts('Heiligtu\u0308mer')).toBe('Heiligtuemer');
  });

  it('touches no other letter', () => {
    expect(spellOutUmlauts('Straße, café, Ærø')).toBe('Straße, café, Ærø');
  });
});

describe('toPlainLatin', () => {
  it('drops accents and writes out the letters that have none to drop', () => {
    expect(toPlainLatin('Café Señor Łódź Straße Ærø cœur')).toBe('Cafe Senor Lodz Strasse Aero coeur');
  });

  it('keeps the marks of other scripts', () => {
    expect(toPlainLatin('Чёрный край')).toBe('Чёрный край');
    expect(toPlainLatin('ガギグ')).toBe('ガギグ');
    expect(toPlainLatin('हिन्दी')).toBe('हिन्दी');
  });
});

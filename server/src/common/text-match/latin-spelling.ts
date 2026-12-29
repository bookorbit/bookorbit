const UMLAUT_SPELLINGS: Readonly<Record<string, string>> = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue' };

/** Letters that carry no separable mark, so Unicode decomposition leaves them as they are. */
const UNDECOMPOSED_SPELLINGS: Readonly<Record<string, string>> = {
  ß: 'ss',
  ẞ: 'SS',
  æ: 'ae',
  Æ: 'Ae',
  œ: 'oe',
  Œ: 'Oe',
  ø: 'o',
  Ø: 'O',
  đ: 'd',
  Đ: 'D',
  ł: 'l',
  Ł: 'L',
  ı: 'i',
};

/** "Heiligtümer" as German writes it without the letter: "Heiligtuemer". */
export function spellOutUmlauts(value: string): string {
  return value.normalize('NFC').replace(/[äöüÄÖÜ]/g, (letter) => UMLAUT_SPELLINGS[letter]);
}

/** Latin letters without their accents. Other scripts keep their marks, which can tell letters apart. */
export function toPlainLatin(value: string): string {
  return value
    .normalize('NFD')
    .replace(/(\p{Script=Latin})\p{Mn}+/gu, '$1')
    .normalize('NFC')
    .replace(/[ßẞæÆœŒøØđĐłŁı]/g, (letter) => UNDECOMPOSED_SPELLINGS[letter]);
}

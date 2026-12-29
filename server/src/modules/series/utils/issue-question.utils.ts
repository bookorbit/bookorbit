import type { IssueNameShape, IssueNameTwoWay } from '@bookorbit/types';

type ExampleCandidate = { relPath: string | null; twoWay: IssueNameTwoWay };

const YEAR_FIRST: ReadonlySet<IssueNameShape> = new Set(['YYYY-NN', 'YYYY/NN', 'YYYY-NN-NN']);

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const numbersOf = (token: string) => (token.match(/\d{1,2}/g) ?? []).map(Number);

/** "07-1928" from "Amazing Stories 07-1928.pdf": the dated part of a two-way name as it is written there. */
export function datedPartOf({ relPath, twoWay }: ExampleCandidate): string {
  const { shape, token } = twoWay;
  const yearFirst = YEAR_FIRST.has(shape);
  const year =
    Object.values(twoWay.readings)
      .find((reading) => reading?.date)
      ?.date?.date.slice(0, 4) ?? '';
  for (const writtenYear of [year, year.slice(2)]) {
    const [first, last] = [yearFirst ? writtenYear : token, yearFirst ? token : writtenYear].map(escapeRegExp);
    // A date written together, as in "192807", has no separator at all.
    const match = new RegExp(`(?<!\\d)${first}[^\\p{L}\\p{N}/]{0,3}${last}(?!\\d)`, 'u').exec(relPath?.split('/').at(-1) ?? '');
    if (match) return match[0];
  }
  // The year of `YYYY/NN` stands on a folder, not beside its number.
  return (yearFirst ? [year, token] : [token, year]).join(shape === 'YYYY/NN' ? '/' : '-');
}

/** The single number a question is about: the 07 of "07-1928", the 08 of "1923-07-08". Null when it is about which of two is the month. */
export function askedNumber({ shape, token }: IssueNameTwoWay): string | null {
  if (shape === 'NN-NN-YYYY') return null;
  return shape === 'YYYY-NN-NN' ? (token.match(/\d{1,2}$/)?.[0] ?? null) : token;
}

/** How plainly both readings of a name differ: "03-12-1927" says more than "01-01-1927" or "01-1928". */
function clarity(token: string): number {
  const numbers = numbersOf(token);
  return (new Set(numbers).size === numbers.length ? 2 : 0) + (numbers.includes(1) ? 0 : 1);
}

/** The first of the names whose two readings a person tells apart at once. */
export function clearestExample<T extends ExampleCandidate>(candidates: readonly T[]): T {
  return candidates.reduce((best, candidate) => (clarity(candidate.twoWay.token) > clarity(best.twoWay.token) ? candidate : best));
}

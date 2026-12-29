const ELLIPSIS = '…';

/** How a service counts. Most do in the units of a JavaScript string. */
export type TextMeasure = (text: string) => number;
const units: TextMeasure = (text) => text.length;
const bytes: TextMeasure = (text) => Buffer.byteLength(text);

/** Cuts a text to what a service takes, never in the middle of a character. */
export function cutText(text: string, max: number, measure = units): string {
  if (measure(text) <= max) return text;
  const room = max - measure(ELLIPSIS);
  if (room < 0) return '';
  let kept = '';
  let size = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    size += measure(segment);
    if (size > room) break;
    kept += segment;
  }
  return `${kept.trimEnd()}${ELLIPSIS}`;
}

export const cutToBytes = (text: string, maxBytes: number): string => cutText(text, maxBytes, bytes);

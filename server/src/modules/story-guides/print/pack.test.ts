import { landmarksOf } from './landmarks';
import { packLandmarks, packSketch, packSpots, PrintFormatError, unpackLandmarks, unpackSketch, unpackSpots } from './pack';
import { sketchOf } from './hashes';
import { anchorsOf, madeUpWords, textOf } from './print.testing';
import { spotsOf } from './spots';
import vectors from '../test-fixtures/print-vectors.json';

const text = textOf([{ words: madeUpWords(4000, 21) }, { words: madeUpWords(4000, 22) }]);
const size = text.letters.length;
const landmarks = landmarksOf(text);
const spots = spotsOf(text, [...anchorsOf(text, 13)]);

describe('packing a print', () => {
  it('gives back what was packed', () => {
    expect(unpackLandmarks(packLandmarks(landmarks), size)).toEqual(landmarks);
    expect(unpackSpots(packSpots(spots), size)).toEqual(spots);
    const sketch = sketchOf(text.letters);
    expect(unpackSketch(packSketch(sketch))).toEqual(sketch);
    expect(packSketch(sketch)).toHaveLength(64 * 6);
    expect(unpackLandmarks(packLandmarks([]), 0)).toEqual([]);
  });

  // The vectors are quoted by the file format: a change here breaks every exported guide.
  it('matches the published vectors', () => {
    const { letters, landmarks: marks, spots: places, sketch } = vectors.packed;
    expect(packLandmarks(marks.values).toString('base64')).toBe(marks.base64);
    expect(unpackLandmarks(Buffer.from(marks.base64, 'base64'), letters)).toEqual(marks.values);
    expect(packSpots(places.values).toString('base64')).toBe(places.base64);
    expect(unpackSpots(Buffer.from(places.base64, 'base64'), letters)).toEqual(places.values);
    expect(packSketch(sketch.values).toString('base64')).toBe(sketch.base64);
    expect(unpackSketch(Buffer.from(sketch.base64, 'base64'))).toEqual(sketch.values);
  });

  it('reads a part that shares its memory with others', () => {
    const packed = packLandmarks(landmarks);
    const shared = new Uint8Array(packed.length + 20);
    shared.set(packed, 7);
    expect(unpackLandmarks(shared.subarray(7, 7 + packed.length), size)).toEqual(landmarks);
  });

  it('keeps the largest values', () => {
    const far = [{ at: 5_000_000, hash: 2 ** 48 - 1 }];
    expect(unpackLandmarks(packLandmarks(far), 6_000_000)).toEqual(far);
    const spot = [{ at: 300_000, letters: 200, after: 0xffffff, before: 0, end: false, lead: 7, tail: 15 }];
    expect(unpackSpots(packSpots(spot), 6_000_000)).toEqual(spot);
  });

  it.each([
    ['landmarks cut short', () => unpackLandmarks(packLandmarks(landmarks).subarray(0, -3), size)],
    ['a landmark outside the text', () => unpackLandmarks(packLandmarks(landmarks), size - 500)],
    ['two landmarks in one place', () => unpackLandmarks(packLandmarks([landmarks[1], landmarks[1]]), size)],
    ['two landmarks with one hash', () => unpackLandmarks(packLandmarks([landmarks[0], { at: landmarks[1].at, hash: landmarks[0].hash }]), size)],
    ['a number without an end', () => unpackLandmarks(Buffer.alloc(12, 0xff), size)],
    ['spots cut short', () => unpackSpots(packSpots(spots).subarray(0, -1), size)],
    ['a spot outside the text', () => unpackSpots(packSpots(spots), size - 1)],
    ['a quote that runs past the text', () => unpackSpots(packSpots([{ ...spots[0], letters: size + 1 }]), size)],
    ['a sketch out of order', () => unpackSketch(packSketch([5, 4]))],
    ['a sketch with too many hashes', () => unpackSketch(packSketch(Array.from({ length: 65 }, (_, index) => index)))],
    ['too many landmarks', () => unpackLandmarks(packLandmarks(Array.from({ length: 100_001 }, (_, index) => ({ at: index, hash: index }))), 1e9)],
  ])('refuses %s', (_, read) => {
    expect(read).toThrow(PrintFormatError);
  });
});

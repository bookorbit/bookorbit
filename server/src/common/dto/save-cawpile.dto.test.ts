import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';

import { CawpileScoresDto, SaveCawpileDto } from './save-cawpile.dto';

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
const SCORES = { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 };

function validate(body: unknown) {
  return pipe.transform(body, { type: 'body', metatype: SaveCawpileDto });
}

describe('SaveCawpileDto', () => {
  it.each(['fiction', 'nonfiction'])('accepts a %s rating with all seven scores', async (variant) => {
    const dto = (await validate({ variant, scores: SCORES })) as SaveCawpileDto;

    expect(dto).toBeInstanceOf(SaveCawpileDto);
    expect(dto.scores).toBeInstanceOf(CawpileScoresDto);
    expect({ ...dto.scores }).toEqual(SCORES);
  });

  it('accepts the edges of the scale', async () => {
    await expect(validate({ variant: 'fiction', scores: { ...SCORES, c: 1, e: 10 } })).resolves.toBeDefined();
  });

  it.each([
    ['a missing slot', { variant: 'fiction', scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8 } }],
    ['an extra score key', { variant: 'fiction', scores: { ...SCORES, x: 5 } }],
    ['an extra top-level key', { variant: 'fiction', scores: SCORES, score: 8.4 }],
    ['a zero', { variant: 'fiction', scores: { ...SCORES, c: 0 } }],
    ['an eleven', { variant: 'fiction', scores: { ...SCORES, c: 11 } }],
    ['a half', { variant: 'fiction', scores: { ...SCORES, c: 5.5 } }],
    ['a string score', { variant: 'fiction', scores: { ...SCORES, c: '5' } }],
    ['a null score', { variant: 'fiction', scores: { ...SCORES, c: null } }],
    ['an unknown kind', { variant: 'poetry', scores: SCORES }],
    ['no kind', { scores: SCORES }],
    ['no scores', { variant: 'fiction' }],
    ['scores as a list', { variant: 'fiction', scores: [9, 8, 9, 7, 8, 8, 10] }],
    ['null scores', { variant: 'fiction', scores: null }],
  ])('rejects %s with 400', async (_label, body) => {
    await expect(validate(body)).rejects.toBeInstanceOf(BadRequestException);
  });
});

import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateBookRequestPairDto } from './create-book-request-pair.dto';

function errorsFor(payload: Record<string, unknown>) {
  const dto = plainToInstance(CreateBookRequestPairDto, { title: 'A book', ...payload });
  return validate(dto, { whitelist: true, forbidNonWhitelisted: true });
}

describe('CreateBookRequestPairDto', () => {
  it('takes a narrator on the audiobook half', async () => {
    await expect(errorsFor({ ebook: { targetLibraryId: 3 }, audiobook: { targetLibraryId: 3, narrator: 'Ray Porter' } })).resolves.toEqual([]);
  });

  it('refuses one on the ebook half', async () => {
    expect(await errorsFor({ ebook: { narrator: 'Ray Porter' } })).not.toEqual([]);
  });

  it('still takes a pair that names nobody', async () => {
    await expect(errorsFor({ ebook: {}, audiobook: {} })).resolves.toEqual([]);
  });
});

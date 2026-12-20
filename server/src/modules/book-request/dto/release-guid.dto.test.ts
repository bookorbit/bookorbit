import 'reflect-metadata';

import { validate } from 'class-validator';

import { GrabBookRequestDto } from './grab-book-request.dto';
import { InspectBookRequestReleaseDto } from './inspect-book-request-release.dto';
import { ReleaseCoverQueryDto } from './release-cover-query.dto';

describe('book request release guid DTOs', () => {
  const longGuid = `https://indexer.example/download?token=${'a'.repeat(900)}`;

  it.each([
    Object.assign(new GrabBookRequestDto(), { indexerId: 1, releaseGuid: longGuid }),
    Object.assign(new InspectBookRequestReleaseDto(), { indexerId: 1, releaseGuid: longGuid }),
  ])('accepts a bounded Torznab guid longer than 500 characters', async (dto) => {
    await expect(validate(dto)).resolves.toEqual([]);
  });
});

describe('GrabBookRequestDto.holdForReview', () => {
  it('is optional, so a client that has never heard of it grabs exactly as before', async () => {
    await expect(validate(Object.assign(new GrabBookRequestDto(), { indexerId: 1, releaseGuid: 'g' }))).resolves.toEqual([]);
  });

  it('takes a boolean and nothing else', async () => {
    await expect(validate(Object.assign(new GrabBookRequestDto(), { indexerId: 1, releaseGuid: 'g', holdForReview: true }))).resolves.toEqual([]);
    const errors = await validate(Object.assign(new GrabBookRequestDto(), { indexerId: 1, releaseGuid: 'g', holdForReview: 'yes' }));
    expect(errors.map((error) => error.property)).toEqual(['holdForReview']);
  });
});

describe('ReleaseCoverQueryDto.size', () => {
  it('is optional, so a client that has never heard of it gets the thumbnail as before', async () => {
    await expect(validate(Object.assign(new ReleaseCoverQueryDto(), { indexerId: 1, releaseGuid: 'g' }))).resolves.toEqual([]);
  });

  it('takes small or large and nothing else', async () => {
    await expect(validate(Object.assign(new ReleaseCoverQueryDto(), { indexerId: 1, releaseGuid: 'g', size: 'large' }))).resolves.toEqual([]);
    const errors = await validate(Object.assign(new ReleaseCoverQueryDto(), { indexerId: 1, releaseGuid: 'g', size: 'huge' }));
    expect(errors.map((error) => error.property)).toEqual(['size']);
  });
});

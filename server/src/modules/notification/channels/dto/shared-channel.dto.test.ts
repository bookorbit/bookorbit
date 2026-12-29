import { ValidationPipe } from '@nestjs/common';

import { CreateSharedChannelDto } from './shared-channel.dto';

describe('the libraries a shared channel hears of new books in', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const create = (newBooks: unknown) =>
    pipe.transform(
      { service: 'webhook', name: 'House', events: { preset: 'custom', requestEvents: [], levels: {}, newBooks } },
      { type: 'body', metatype: CreateSharedChannelDto },
    ) as Promise<CreateSharedChannelDto>;

  it.each([['all'], ['off'], [[3]], [[3, 5]]])('can be %j', async (newBooks) => {
    expect((await create(newBooks)).events.newBooks).toEqual(newBooks);
  });

  it.each([[[]], [[0]], [[-1]], [[1.5]], [['3']], ['some'], [null], [undefined]])('cannot be %j', async (newBooks) => {
    await expect(create(newBooks)).rejects.toMatchObject({ response: { message: [expect.stringContaining('newBooks must be')] } });
  });
});

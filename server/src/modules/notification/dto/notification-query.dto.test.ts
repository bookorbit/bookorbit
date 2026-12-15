import { ValidationPipe, type Type } from '@nestjs/common';

import { ClearNotificationsDto } from './clear-notifications.dto';
import { ListNotificationsDto } from './list-notifications.dto';

describe('notification query DTOs', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const parse = <T>(metatype: Type<T>, query: Record<string, string>) => pipe.transform(query, { type: 'query', metatype }) as Promise<T>;

  it('reads the flags as they arrive in a query string', async () => {
    await expect(parse(ListNotificationsDto, { needsAttention: 'true' })).resolves.toMatchObject({ needsAttention: true });
    await expect(parse(ClearNotificationsDto, { readOnly: 'false', updatedThrough: '2026-01-02T03:04:05.000Z' })).resolves.toMatchObject({
      readOnly: false,
      updatedThrough: '2026-01-02T03:04:05.000Z',
    });
  });

  it('still accepts a clear without filters', async () => {
    await expect(parse(ClearNotificationsDto, {})).resolves.toEqual({});
  });

  it.each([{ readOnly: 'yes' }, { updatedThrough: 'last week' }, { read: 'true' }])(
    'rejects %o rather than clearing more than was asked',
    async (query) => {
      await expect(parse(ClearNotificationsDto, query as Record<string, string>)).rejects.toThrow();
    },
  );
});

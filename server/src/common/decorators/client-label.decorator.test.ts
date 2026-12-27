import 'reflect-metadata';

import type { ExecutionContext } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';

import { ClientLabel } from './client-label.decorator';

describe('ClientLabel decorator', () => {
  class TestController {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    method(@ClientLabel() _label: string | null) {}
  }

  const metadata = Reflect.getMetadata(ROUTE_ARGS_METADATA, TestController, 'method') as Record<
    string,
    { factory: (data: unknown, context: ExecutionContext) => string | null }
  >;
  const read = (request: unknown) =>
    Object.values(metadata)[0]!.factory(undefined, { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext);

  it('reads the signed-in client and the User-Agent of the request', () => {
    const user = { credential: { kind: 'session', sessionId: 3, deviceLabel: 'iOS' } };
    expect(read({ user, headers: {} })).toBe('iOS');
    expect(read({ user, headers: { 'user-agent': 'BookOrbit/1.17.0 (iPad; iOS 26.2)' } })).toBe('iPad');
    expect(read({ user, headers: { 'user-agent': ['BookOrbit/1.17.0 (iPhone; iOS 26.2)', 'curl/8.7.1'] } })).toBe('iPhone');
  });

  it('is null for a request that names nothing', () => {
    expect(read({ headers: {} })).toBeNull();
  });
});

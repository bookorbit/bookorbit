import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { authConfig } from '../../config/config';
import { MagicLinkTurnstileService } from './magic-link-turnstile.service';

describe('MagicLinkTurnstileService', () => {
  const valid = { success: true, action: 'magic_link_login', hostname: 'demo.example.org' };
  const request = vi.fn<typeof fetch>();

  async function createService(enabled = true) {
    const module = await Test.createTestingModule({
      providers: [
        MagicLinkTurnstileService,
        {
          provide: authConfig.KEY,
          useValue: enabled
            ? { magicLinkTurnstileSiteKey: 'public', magicLinkTurnstileSecretKey: 'secret', magicLinkTurnstileHostname: valid.hostname }
            : {},
        },
      ],
    }).compile();
    return module.get(MagicLinkTurnstileService);
  }

  beforeEach(() => {
    vi.stubGlobal('fetch', request.mockReset());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('leaves unconfigured instances offline and rejects a missing proof on protected instances', async () => {
    await expect((await createService(false)).verify()).resolves.toBeUndefined();
    await expect((await createService()).verify()).rejects.toThrow(ForbiddenException);
    expect(request).not.toHaveBeenCalled();
  });

  it('checks every proof against Siteverify and rejects replay', async () => {
    const service = await createService();
    request
      .mockResolvedValueOnce(Response.json(valid))
      .mockResolvedValueOnce(Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] }));
    await service.verify('proof');
    expect(request).toHaveBeenCalledWith(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        signal: expect.any(AbortSignal),
      }),
    );
    const body = request.mock.calls[0][1]?.body;
    expect(body instanceof URLSearchParams ? Object.fromEntries(body) : null).toEqual({ secret: 'secret', response: 'proof' });
    await expect(service.verify('proof')).rejects.toThrow(ForbiddenException);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([{ success: false }, { hostname: 'other.example.org' }, { action: 'login' }, { action: undefined }])(
    'denies mismatched verification %j',
    async (override) => {
      request.mockResolvedValueOnce(Response.json({ ...valid, ...override }));
      await expect((await createService()).verify('proof')).rejects.toThrow(ForbiddenException);
    },
  );

  it('fails closed on unavailable, malformed or oversized replies', async () => {
    const service = await createService();
    request
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response('invalid'))
      .mockResolvedValueOnce(Response.json({ ...valid, padding: 'a'.repeat(20000) }));
    for (let i = 0; i < 4; i++) {
      await expect(service.verify('proof')).rejects.toThrow(ServiceUnavailableException);
    }
  });
});

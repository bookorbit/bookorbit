import { normalizeSerial } from './android-key-verifier';
import { ANDROID_ATTESTATION_STATUS_URL, AttestationRevocations } from './attestation-revocations';
import { GOOGLE_REVOKED_SERIALS } from './google-revoked-serials';

function statusList(entries: Record<string, { status: string }>) {
  return new Response(JSON.stringify({ entries }), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('AttestationRevocations', () => {
  afterEach(() => vi.restoreAllMocks());

  it('finds a revoked or suspended serial however it is written', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(statusList({ '2c8cb9c2': { status: 'REVOKED' }, abc: { status: 'SUSPENDED' } }));
    const revocations = new AttestationRevocations();

    expect(await revocations.anyRevoked(['002C8CB9C2'])).toBe(true);
    expect(await revocations.anyRevoked(['ABC'])).toBe(true);
    expect(await revocations.anyRevoked(['1001'])).toBe(false);
  });

  it('finds a serial the live list writes as a decimal number, and still takes digits for hex too', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(statusList({ '6681152659205225094': { status: 'REVOKED' } }));
    const revocations = new AttestationRevocations();

    expect(await revocations.anyRevoked(['5CB838F1FE157A86'])).toBe(true);
    expect(await revocations.anyRevoked(['6681152659205225094'])).toBe(true);
    expect(await revocations.anyRevoked(['5CB838F1FE157A87'])).toBe(false);
  });

  it('asks Google at most once a day, and shares one request', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(statusList({})));
    const revocations = new AttestationRevocations();

    await Promise.all([revocations.anyRevoked(['1'], 0), revocations.anyRevoked(['2'], 0)]);
    await revocations.anyRevoked(['3'], 60_000);
    expect(fetch).toHaveBeenCalledTimes(1);

    await revocations.anyRevoked(['4'], 24 * 60 * 60_000 + 1);
    expect(fetch).toHaveBeenCalledTimes(2);
    // A plain request can be answered by a cache with a copy that is days old.
    expect(fetch).toHaveBeenLastCalledWith(`${ANDROID_ATTESTATION_STATUS_URL}?t=${24 * 60 * 60_000 + 1}`, expect.anything());
  });

  it('keeps the last list when Google cannot be reached', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(statusList({ '10': { status: 'REVOKED' } }));
    const revocations = new AttestationRevocations();
    expect(await revocations.anyRevoked(['10'], 0)).toBe(true);

    fetch.mockRejectedValueOnce(new Error('offline'));
    expect(await revocations.anyRevoked(['10'], 24 * 60 * 60_000 + 1)).toBe(true);
    expect(await revocations.anyRevoked(['11'], 24 * 60 * 60_000 + 2)).toBe(false);
  });

  it('refuses a serial in the shipped copy when Google was never reached', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('blocked'));
    const revocations = new AttestationRevocations();

    expect(await revocations.anyRevoked([GOOGLE_REVOKED_SERIALS[0]])).toBe(true);
    expect(await revocations.anyRevoked([`00${GOOGLE_REVOKED_SERIALS.at(-1)!.toUpperCase()}`])).toBe(true);
  });

  it('refuses every shipped serial Google wrote as a decimal number, in the hex a certificate gives', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('blocked'));
    const revocations = new AttestationRevocations();
    const decimal = GOOGLE_REVOKED_SERIALS.filter((serial) => /^\d{17,20}$/.test(serial));
    const missed: string[] = [];
    for (const serial of decimal) if (!(await revocations.anyRevoked([BigInt(serial).toString(16).toUpperCase()]))) missed.push(serial);

    expect(decimal.length).toBeGreaterThan(900);
    expect(missed).toEqual([]);
  });

  it('keeps refusing a shipped serial the live list leaves out', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(statusList({ '10': { status: 'REVOKED' } }));
    const revocations = new AttestationRevocations();

    expect(await revocations.anyRevoked(['10'])).toBe(true);
    expect(await revocations.anyRevoked([GOOGLE_REVOKED_SERIALS[0]])).toBe(true);
  });

  it('ships distinct serials in the form a chain is compared in', () => {
    expect(GOOGLE_REVOKED_SERIALS.length).toBeGreaterThan(1_000);
    expect(new Set(GOOGLE_REVOKED_SERIALS).size).toBe(GOOGLE_REVOKED_SERIALS.length);
    expect(GOOGLE_REVOKED_SERIALS.filter((serial) => normalizeSerial(serial) !== serial || !/^[0-9a-f]+$/.test(serial))).toEqual([]);
  });

  it('lets through a serial that neither the shipped copy nor any fetched list names', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 503 }));
    expect(await new AttestationRevocations().anyRevoked(['10'])).toBe(false);
  });

  it('never asks for a chain that has nothing to check', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    expect(await new AttestationRevocations().anyRevoked([])).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
});

import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** `write`: which of the next files the disk has no room for, counted from one. */
const broken = vi.hoisted(() => ({ chmod: false, link: false, write: 0 }));
vi.mock('fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('fs/promises')>();
  const refusal = (code: string) => Promise.reject(Object.assign(new Error('refused'), { code }));
  return {
    ...original,
    chmod: (...args: Parameters<typeof original.chmod>) => (broken.chmod ? refusal('EPERM') : original.chmod(...args)),
    link: (...args: Parameters<typeof original.link>) => (broken.link ? refusal('ENOTSUP') : original.link(...args)),
    open: async (...args: Parameters<typeof original.open>) => {
      const file = await original.open(...args);
      if (broken.write === 1) file.writeFile = () => refusal('ENOSPC');
      if (broken.write > 0) broken.write -= 1;
      return file;
    },
  };
});

import { CHANNEL_KEY_FILE, ChannelSecretsService } from './channel-secrets.service';

const HEX_KEY = 'a1'.repeat(32);

describe('ChannelSecretsService', () => {
  let folder: string;
  const keyPath = () => join(folder, CHANNEL_KEY_FILE);
  const service = (encryptionKey = '') => new ChannelSecretsService({ encryptionKey }, { appDataPath: folder } as never);

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'channel-secrets-'));
    Object.assign(broken, { chmod: false, link: false, write: 0 });
  });

  afterEach(() => rm(folder, { recursive: true, force: true }));

  it('makes the key on first use, not before, readable by the owner only', async () => {
    const secrets = service();
    await expect(stat(keyPath())).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(secrets.open('c29tZXRoaW5nIGVsc2Ugc29tZXRoaW5nIGVsc2U=')).resolves.toEqual({ unreadable: 'no_key' });
    await expect(stat(keyPath())).rejects.toMatchObject({ code: 'ENOENT' });

    const sealed = await secrets.seal({ token: 'tk_secret' });

    expect(sealed).not.toContain('tk_secret');
    expect((await readFile(keyPath(), 'utf8')).trim()).toMatch(/^[0-9a-f]{64}$/);
    expect((await stat(keyPath())).mode & 0o777).toBe(0o600);
    await expect(secrets.open(sealed)).resolves.toEqual({ values: { token: 'tk_secret' } });
  });

  it('reads the same key after a restart', async () => {
    const sealed = await service().seal({ url: 'https://example.com/hook' });
    const key = await readFile(keyPath(), 'utf8');

    await expect(service().open(sealed)).resolves.toEqual({ values: { url: 'https://example.com/hook' } });
    await service().seal({});
    expect(await readFile(keyPath(), 'utf8')).toBe(key);
  });

  it('makes fingerprints that nobody without the key can work out, and that say which parts they are of', async () => {
    const secrets = service(HEX_KEY);
    const print = await secrets.fingerprint('email', 5, 13, 'maya@example.com', '123456');

    expect(print).toMatch(/^[0-9a-f]{64}$/);
    await expect(service(HEX_KEY).fingerprint('email', 5, 13, 'maya@example.com', '123456')).resolves.toBe(print);
    const others = await Promise.all([
      service('b2'.repeat(32)).fingerprint('email', 5, 13, 'maya@example.com', '123456'),
      secrets.fingerprint('email', 5, 13, 'maya@example.com', '123457'),
      secrets.fingerprint('email', 51, 3, 'maya@example.com', '123456'),
    ]);
    expect(others).not.toContain(print);
    expect(new Set(others).size).toBe(3);
  });

  it.each([false, true])('settles on one key when several start at once, on a disk without links: %s', async (withoutLinks) => {
    broken.link = withoutLinks;
    const services = Array.from({ length: 8 }, () => service());
    const sealed = await Promise.all(services.map((one, index) => one.seal({ index })));

    const reader = service();
    for (const [index, blob] of sealed.entries()) await expect(reader.open(blob)).resolves.toEqual({ values: { index } });
    expect(await readdir(dirname(keyPath()))).toEqual(['notification-channels.key']);
    expect((await stat(keyPath())).mode & 0o777).toBe(0o600);
  });

  it.each([
    ['', false, 1],
    [' and has no links', true, 2],
  ])('leaves nothing behind when the disk is full%s, so that the next save works', async (_, withoutLinks, write) => {
    Object.assign(broken, { link: withoutLinks, write });
    await expect(service().seal({ a: 1 })).rejects.toMatchObject({ response: { errorCode: 'ENCRYPTION_KEY_UNUSABLE' } });
    expect(await readdir(dirname(keyPath()))).toEqual([]);

    const secrets = service();
    await expect(secrets.open(await secrets.seal({ a: 1 }))).resolves.toEqual({ values: { a: 1 } });
  });

  it('opens a secret as soon as a key file can be read that could not be', async () => {
    const sealed = await service().seal({ a: 1 });
    await chmod(keyPath(), 0o000);
    const secrets = service();
    await expect(secrets.open(sealed)).resolves.toEqual({ unreadable: 'no_key' });

    await chmod(keyPath(), 0o600);
    await expect(secrets.open(sealed)).resolves.toEqual({ values: { a: 1 } });
  });

  it('waits for a key another process is still writing', async () => {
    await mkdir(dirname(keyPath()), { recursive: true });
    await writeFile(keyPath(), '');
    const sealing = service().seal({ a: 1 });
    setTimeout(() => void writeFile(keyPath(), `${HEX_KEY}\n`), 60);

    await expect(service(HEX_KEY).open(await sealing)).resolves.toEqual({ values: { a: 1 } });
  });

  it('uses the environment variable instead of a file', async () => {
    const secrets = service(HEX_KEY);
    const sealed = await secrets.seal({ a: 1 });

    await expect(secrets.open(sealed)).resolves.toEqual({ values: { a: 1 } });
    await expect(stat(keyPath())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['too-short', 'z'.repeat(64), HEX_KEY.slice(1)])('refuses the malformed key "%s" with a message that says what to do', async (key) => {
    const secrets = service(key);

    await expect(secrets.seal({ a: 1 })).rejects.toMatchObject({
      status: 400,
      response: { errorCode: 'ENCRYPTION_KEY_UNUSABLE', message: expect.stringContaining('openssl rand -hex 32') as string },
    });
    await expect(secrets.open('YWJj')).resolves.toEqual({ unreadable: 'no_key' });
    await expect(stat(keyPath())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reports a secret as unreadable when the key file is lost, and never crashes', async () => {
    const sealed = await service().seal({ token: 'x' });
    await rm(keyPath());

    await expect(service().open(sealed)).resolves.toEqual({ unreadable: 'no_key' });
    // A new key is made for what is saved from now on; the old secret stays unreadable.
    const after = service();
    await after.seal({ token: 'y' });
    await expect(after.open(sealed)).resolves.toEqual({ unreadable: 'wrong_key' });
  });

  it('does not take a damaged key file for a key', async () => {
    await mkdir(dirname(keyPath()), { recursive: true });
    await writeFile(keyPath(), 'not a key');

    await expect(service().open('YWJj')).resolves.toEqual({ unreadable: 'no_key' });
    await expect(service().seal({})).rejects.toMatchObject({
      response: {
        errorCode: 'ENCRYPTION_KEY_UNUSABLE',
        message: expect.stringContaining(`${CHANNEL_KEY_FILE} in the data folder is damaged`) as string,
      },
    });
    expect(await readFile(keyPath(), 'utf8')).toBe('not a key');
  });

  it('works in a folder where permissions cannot be set', async () => {
    broken.chmod = true;
    const secrets = service();

    await expect(secrets.open(await secrets.seal({ a: 1 }))).resolves.toEqual({ values: { a: 1 } });
  });

  it('says so when the data folder cannot be written to', async () => {
    await writeFile(join(folder, 'secrets'), 'a file where the folder should be');

    await expect(service().seal({ a: 1 })).rejects.toMatchObject({ response: { errorCode: 'ENCRYPTION_KEY_UNUSABLE' } });
  });

  it('has nothing to read for a channel without secrets', async () => {
    await expect(service().open(null)).resolves.toEqual({ values: {} });
  });
});

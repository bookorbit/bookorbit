import { createECDH } from 'crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import { DEVICE_KEY_FILE, DeviceKeys } from './device-keys.service';

describe('DeviceKeys', () => {
  let folder: string;
  const keyPath = () => join(folder, DEVICE_KEY_FILE);
  const keys = () => new DeviceKeys({ appDataPath: folder } as never);

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'device-keys-'));
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  it('makes the pair for the first browser and not to send, readable by the owner only', async () => {
    const first = keys();
    await expect(first.find()).resolves.toBeNull();
    await expect(stat(keyPath())).rejects.toMatchObject({ code: 'ENOENT' });

    const pair = await first.obtain();

    expect((await stat(keyPath())).mode & 0o777).toBe(0o600);
    expect(pair.publicKey).toMatch(/^B[A-Za-z0-9_-]{86}$/);
    const curve = createECDH('prime256v1');
    curve.setPrivateKey(pair.privateKey, 'base64url');
    expect(curve.getPublicKey('base64url')).toBe(pair.publicKey);
    await expect(first.find()).resolves.toEqual(pair);
  });

  it('has the same pair after a restart', async () => {
    const pair = await keys().obtain();
    await expect(keys().find()).resolves.toEqual(pair);
    await expect(keys().obtain()).resolves.toEqual(pair);
  });

  it('ends up with one pair when several servers start at once', async () => {
    const pairs = await Promise.all(Array.from({ length: 12 }, () => keys().obtain()));
    expect(new Set(pairs.map(({ publicKey }) => publicKey)).size).toBe(1);
    expect(await readdir(dirname(keyPath()))).toEqual(['web-push.key']);
  });

  it.each(['', 'too short', 'A'.repeat(43), '_'.repeat(43)])('does not take %j for a key, and leaves the file as it is', async (content) => {
    await mkdir(dirname(keyPath()), { recursive: true });
    await writeFile(keyPath(), content);

    await expect(keys().find()).resolves.toBeNull();
    await expect(keys().obtain()).rejects.toMatchObject({
      response: { errorCode: 'DEVICE_KEY_UNUSABLE', message: expect.stringContaining(DEVICE_KEY_FILE) as string },
    });
    expect(await readFile(keyPath(), 'utf8')).toBe(content);
  });

  it('says so when the data folder takes no file', async () => {
    await writeFile(join(folder, 'secrets'), 'a file where the folder should be');
    await expect(keys().obtain()).rejects.toMatchObject({ response: { errorCode: 'DEVICE_KEY_UNUSABLE' } });
  });
});

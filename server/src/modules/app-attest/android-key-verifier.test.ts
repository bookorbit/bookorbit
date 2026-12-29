import { createHash, X509Certificate } from 'node:crypto';

import { VERIFIED_BOOT_STATE } from './android-key-description';
import { verifyAndroidAssertion, verifyAndroidAttestation, type AndroidAttestationPolicy } from './android-key-verifier';
import { AppAttestVerificationError } from './app-attest-verifier';
import { androidKeyAttestPolicy, BOOKORBIT_ANDROID_DEBUG_PACKAGE } from './app-attest.policy';
import { GOOGLE_KEY_ATTESTATION_ROOTS } from './google-attestation-roots';
import { GRAPHENEOS_VERIFIED_BOOT_KEYS } from './grapheneos-boot-keys';
import {
  androidAssertion,
  androidChain,
  FIXTURE_PACKAGE,
  FIXTURE_SIGNATURE_DIGEST,
  type AndroidChain,
  type AndroidChainSpec,
} from './test-fixtures/android-attestation-test-helpers';
import { EMULATOR_CHAIN_FIXTURE } from './test-fixtures/android-emulator-chain';

function productionPolicy(chain: AndroidChain): AndroidAttestationPolicy {
  return {
    apps: [{ packageName: FIXTURE_PACKAGE, signatureDigests: [FIXTURE_SIGNATURE_DIGEST.toString('hex')], development: false }],
    trustedRoots: [chain.rootPem],
    allowDevelopment: false,
  };
}

function verify(spec: AndroidChainSpec = {}, policy?: (chain: AndroidChain) => AndroidAttestationPolicy) {
  const chain = androidChain(spec);
  return verifyAndroidAttestation(
    { keyId: chain.keyId, chain: chain.chain, challenge: Buffer.from(chain.challenge) },
    (policy ?? productionPolicy)(chain),
  );
}

function reason(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof AppAttestVerificationError) return error.reason;
    throw error;
  }
  return 'accepted';
}

describe('verifyAndroidAttestation', () => {
  it('accepts a hardware key of the official app on a verified phone', () => {
    const chain = androidChain();
    const attested = verifyAndroidAttestation(
      { keyId: chain.keyId, chain: chain.chain, challenge: Buffer.from(chain.challenge) },
      productionPolicy(chain),
    );

    expect(attested).toEqual(
      expect.objectContaining({ keyId: chain.keyId, appId: FIXTURE_PACKAGE, environment: 'production', revocableSerials: chain.serials }),
    );
    expect(attested.publicKeyPem).toContain('BEGIN PUBLIC KEY');
  });

  it('accepts a chain that stops below its root', () => {
    expect(reason(() => verify({ includeRoot: false }))).toBe('accepted');
  });

  it('accepts a locked phone on a self-signed OS, and refuses one left unlocked', () => {
    expect(reason(() => verify({ verifiedBootState: VERIFIED_BOOT_STATE.selfSigned, deviceLocked: true }))).toBe('accepted');
    expect(reason(() => verify({ verifiedBootState: VERIFIED_BOOT_STATE.selfSigned, deviceLocked: false }))).toBe('device boot is not verified');
  });

  it.each([
    ['an unverified boot', { verifiedBootState: VERIFIED_BOOT_STATE.unverified }, 'device boot is not verified'],
    ['a failed boot', { verifiedBootState: VERIFIED_BOOT_STATE.failed }, 'device boot is not verified'],
    ['a software keystore', { securityLevel: 0, softwareOnly: true }, 'key is not hardware backed'],
    ['a software KeyMint behind a hardware attestation', { keyMintSecurityLevel: 0 }, 'key is not hardware backed'],
    ['a software attestation of a hardware KeyMint', { securityLevel: 0, keyMintSecurityLevel: 1 }, 'key is not hardware backed'],
    ['another package', { packageName: 'com.example.reader' }, 'app id is not allowed'],
    ['another signing certificate', { signatureDigest: Buffer.alloc(32, 1) }, 'app id is not allowed'],
    ['no application id', { withoutApplicationId: true }, 'attestation names no application'],
    ['an imported key', { origin: 2 }, 'attested key was not generated in the keystore'],
    ['a key that cannot sign', { purposes: [0] }, 'attested key cannot sign'],
    ['an RSA key', { algorithm: 1 }, 'attested key is not EC'],
    ['another curve', { ecCurve: 2 }, 'attested key is not P-256'],
    ['an expired intermediate', { intermediateNotAfter: new Date('2021-01-01T00:00:00Z') }, 'certificate is outside its validity period'],
    ['a broken link', { brokenLink: true }, 'a certificate is not signed by the next'],
  ] as const)('refuses %s', (_name, spec, expected) => {
    expect(reason(() => verify(spec))).toBe(expected);
  });

  it('refuses another challenge', () => {
    const chain = androidChain();
    expect(
      reason(() => verifyAndroidAttestation({ keyId: chain.keyId, chain: chain.chain, challenge: Buffer.from('another') }, productionPolicy(chain))),
    ).toBe('challenge mismatch');
  });

  it('refuses a key id that is not the attested key', () => {
    const chain = androidChain();
    const other = androidChain();
    expect(
      reason(() =>
        verifyAndroidAttestation({ keyId: other.keyId, chain: chain.chain, challenge: Buffer.from(chain.challenge) }, productionPolicy(chain)),
      ),
    ).toBe('key id does not match the attested key');
  });

  it('refuses a chain that reaches no trusted root in production', () => {
    expect(reason(() => verify({}, (chain) => ({ ...productionPolicy(chain), trustedRoots: GOOGLE_KEY_ATTESTATION_ROOTS })))).toBe(
      'certificate chain does not reach a trusted root',
    );
  });

  it('refuses a short chain and a malformed certificate', () => {
    const chain = androidChain();
    expect(
      reason(() =>
        verifyAndroidAttestation({ keyId: chain.keyId, chain: [chain.chain[0]], challenge: Buffer.from(chain.challenge) }, productionPolicy(chain)),
      ),
    ).toBe('unexpected chain length');
    expect(
      reason(() =>
        verifyAndroidAttestation(
          { keyId: chain.keyId, chain: [Buffer.from('nope'), chain.chain[1]], challenge: Buffer.from(chain.challenge) },
          productionPolicy(chain),
        ),
      ),
    ).toBe('malformed certificate');
  });

  it('accepts a development build and a software keystore only outside production', () => {
    const development = () => androidKeyAttestPolicy('development');
    const debug = {
      packageName: BOOKORBIT_ANDROID_DEBUG_PACKAGE,
      securityLevel: 0,
      softwareOnly: true,
      verifiedBootState: VERIFIED_BOOT_STATE.unverified,
      deviceLocked: false,
    };

    const attested = verify(debug, development);
    expect(attested).toEqual(expect.objectContaining({ appId: BOOKORBIT_ANDROID_DEBUG_PACKAGE, environment: 'development', revocableSerials: [] }));

    const production = (chain: AndroidChain) => ({ ...androidKeyAttestPolicy('production'), trustedRoots: [chain.rootPem] });
    expect(reason(() => verify({ ...debug }, production))).toBe('key is not hardware backed');
    expect(reason(() => verify({ packageName: BOOKORBIT_ANDROID_DEBUG_PACKAGE }, production))).toBe('app id is not allowed');
  });

  it('accepts no release build until its signing certificates are listed', () => {
    expect(reason(() => verify({}, (chain) => ({ ...androidKeyAttestPolicy('production'), trustedRoots: [chain.rootPem] })))).toBe(
      'app id is not allowed',
    );
  });
});

describe('verified boot on a self-signed OS', () => {
  const listed = Buffer.from(GRAPHENEOS_VERIFIED_BOOT_KEYS[0], 'hex');
  const oneByteOff = Buffer.from(listed);
  oneByteOff[31] ^= 1;
  const grapheneOs = { verifiedBootState: VERIFIED_BOOT_STATE.selfSigned, deviceLocked: true, verifiedBootKey: listed };

  /** The production policy as shipped, pointed at the fixture's root and signing certificate. */
  const production = (chain: AndroidChain): AndroidAttestationPolicy => ({
    ...androidKeyAttestPolicy('production'),
    apps: productionPolicy(chain).apps,
    trustedRoots: [chain.rootPem],
  });

  it.each(GRAPHENEOS_VERIFIED_BOOT_KEYS)('counts a locked phone on the GrapheneOS build signed with %s', (key) => {
    expect(verify({ ...grapheneOs, verifiedBootKey: Buffer.from(key, 'hex') }, production).verifiedBoot).toBe(true);
  });

  it('counts a locked phone on its manufacturer OS, as before', () => {
    expect(verify({}, production).verifiedBoot).toBe(true);
  });

  it.each([
    ['another boot key', { verifiedBootKey: Buffer.alloc(32, 7) }],
    ['an all-zero boot key', { verifiedBootKey: Buffer.alloc(32) }],
    ['a listed key one bit off', { verifiedBootKey: oneByteOff }],
    ['the start of a listed key', { verifiedBootKey: listed.subarray(0, 31) }],
    ['a listed key with a byte added', { verifiedBootKey: Buffer.concat([listed, Buffer.alloc(1)]) }],
    ['an empty boot key', { verifiedBootKey: Buffer.alloc(0) }],
    ['a listed key only the OS claims', { verifiedBootKey: Buffer.alloc(32, 7), softwareBootKeyClaim: listed }],
    ['a listed key on an unlocked manufacturer boot', { verifiedBootState: VERIFIED_BOOT_STATE.verified, deviceLocked: false }],
  ])('registers but does not count %s', (_name, spec) => {
    expect(verify({ ...grapheneOs, ...spec }, production).verifiedBoot).toBe(false);
  });

  it.each([
    ['an unlocked phone', { deviceLocked: false }, 'device boot is not verified'],
    ['an unverified boot', { verifiedBootState: VERIFIED_BOOT_STATE.unverified }, 'device boot is not verified'],
    ['a failed boot', { verifiedBootState: VERIFIED_BOOT_STATE.failed }, 'device boot is not verified'],
    ['a software keystore', { securityLevel: 0, softwareOnly: true }, 'key is not hardware backed'],
    ['another package', { packageName: 'com.example.reader' }, 'app id is not allowed'],
    ['another signing certificate', { signatureDigest: Buffer.alloc(32, 1) }, 'app id is not allowed'],
  ])('still refuses %s that reports a listed key', (_name, spec, expected) => {
    expect(reason(() => verify({ ...grapheneOs, ...spec }, production))).toBe(expected);
  });

  it('does not count a listed key from a software keystore, even outside production', () => {
    const development = (chain: AndroidChain) => ({
      ...productionPolicy(chain),
      ...{ allowDevelopment: true, trustedBootKeys: GRAPHENEOS_VERIFIED_BOOT_KEYS },
    });
    expect(verify({ ...grapheneOs, securityLevel: 0, softwareOnly: true }, development).verifiedBoot).toBe(false);
  });

  it.each([VERIFIED_BOOT_STATE.unverified, VERIFIED_BOOT_STATE.failed])(
    'does not count a listed key in boot state %s, even where a development server registers it',
    (verifiedBootState) => {
      const development = (chain: AndroidChain) => ({ ...production(chain), allowDevelopment: true });
      expect(verify({ ...grapheneOs, verifiedBootState }, development).verifiedBoot).toBe(false);
    },
  );

  it('does not count a listed key on a chain only a development server would trust', () => {
    const development = (chain: AndroidChain) => ({ ...production(chain), allowDevelopment: true, trustedRoots: GOOGLE_KEY_ATTESTATION_ROOTS });
    expect(verify(grapheneOs, development).verifiedBoot).toBe(false);
  });

  it('does not count a listed key on an unlocked phone, even where a development server registers it', () => {
    const development = (chain: AndroidChain) => ({ ...production(chain), allowDevelopment: true });
    expect(verify({ ...grapheneOs, deviceLocked: false }, development).verifiedBoot).toBe(false);
  });

  it('takes no root of trust from the OS when the hardware states none', () => {
    const spec = { ...grapheneOs, withoutHardwareRootOfTrust: true, softwareBootKeyClaim: listed };
    expect(reason(() => verify(spec, production))).toBe('attestation has no root of trust');
  });

  it('counts no self-signed OS under a policy that lists none', () => {
    expect(verify(grapheneOs).verifiedBoot).toBe(false);
  });

  /** Every key here opens release-only routes, so changing the list means changing this digest too. */
  it('lists exactly the keys GrapheneOS publishes', () => {
    const digest = createHash('sha256').update(GRAPHENEOS_VERIFIED_BOOT_KEYS.join('\n')).digest('hex');
    expect(new Set(GRAPHENEOS_VERIFIED_BOOT_KEYS).size).toBe(25);
    expect(digest).toBe('80f888f3bef3cfd3ea290388f64df53a0c9d4027d3cb0415b7cc49b23570b278');
  });
});

describe('the emulator chain', () => {
  const fixture = EMULATOR_CHAIN_FIXTURE;
  const chain = fixture.pems.map((pem) => Buffer.from(new X509Certificate(pem).raw));
  const keyIdOf = () => {
    const jwk = new X509Certificate(fixture.pems[0]).publicKey.export({ format: 'jwk' });
    const point = Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]);
    return createHash('sha256').update(point).digest('base64');
  };

  it('passes the development policy at its capture time', () => {
    const attested = verifyAndroidAttestation(
      { keyId: keyIdOf(), chain, challenge: Buffer.from(fixture.challenge) },
      {
        apps: [{ packageName: fixture.packageName, signatureDigests: 'any', development: true }],
        trustedRoots: GOOGLE_KEY_ATTESTATION_ROOTS,
        allowDevelopment: true,
        now: fixture.capturedAt,
      },
    );
    expect(attested).toEqual(expect.objectContaining({ appId: fixture.packageName, environment: 'development', revocableSerials: [] }));
  });

  it('is refused in production', () => {
    expect(
      reason(() =>
        verifyAndroidAttestation(
          { keyId: keyIdOf(), chain, challenge: Buffer.from(fixture.challenge) },
          { ...androidKeyAttestPolicy('production'), now: fixture.capturedAt },
        ),
      ),
    ).toBe('certificate chain does not reach a trusted root');
  });
});

describe('Google attestation roots', () => {
  it('are two current CA certificates', () => {
    const now = new Date();
    for (const pem of GOOGLE_KEY_ATTESTATION_ROOTS) {
      const root = new X509Certificate(pem);
      expect(root.ca).toBe(true);
      expect(new Date(root.validTo) > now).toBe(true);
    }
    expect(GOOGLE_KEY_ATTESTATION_ROOTS).toHaveLength(2);
  });
});

describe('verifyAndroidAssertion', () => {
  it('accepts a signature over the client data and nothing else', () => {
    const chain = androidChain();
    const attested = verifyAndroidAttestation(
      { keyId: chain.keyId, chain: chain.chain, challenge: Buffer.from(chain.challenge) },
      productionPolicy(chain),
    );
    const clientData = Buffer.from('bookorbit-android-attest-v1\nGET\n/api/v1/notebook/overview');
    const signature = androidAssertion(clientData, chain.leafKey);

    expect(() => verifyAndroidAssertion({ signature, clientData, publicKeyPem: attested.publicKeyPem })).not.toThrow();
    expect(() => verifyAndroidAssertion({ signature, clientData: Buffer.from('changed'), publicKeyPem: attested.publicKeyPem })).toThrow(
      'assertion signature is invalid',
    );
  });
});

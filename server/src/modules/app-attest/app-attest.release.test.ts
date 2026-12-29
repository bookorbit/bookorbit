import { appConfig } from '../../config/config';
import { AppAttestModule } from './app-attest.module';
import { ANDROID_KEY_ATTEST_POLICY, APP_ATTEST_POLICY, BOOKORBIT_ANDROID_PACKAGE, type AppAttestPolicy } from './app-attest.policy';
import type { AndroidAttestationPolicy } from './android-key-verifier';

// What the published image compiles. The module's own factories are asked, so a default or an
// argument that stops carrying the flag fails here.
vi.mock('./release-build', () => ({ RELEASE_BUILD: true }));

interface FactoryProvider {
  provide: symbol;
  useFactory: (app: Pick<ReturnType<typeof appConfig>, 'nodeEnv'>) => unknown;
}

function provided<T>(token: symbol, nodeEnv: string): T {
  const providers = Reflect.getMetadata('providers', AppAttestModule) as FactoryProvider[];
  const provider = providers.find((candidate) => candidate.provide === token);
  if (!provider) throw new Error('the module provides no such policy');
  return provider.useFactory({ nodeEnv }) as T;
}

describe('the policies a release build serves', () => {
  it.each(['development', 'test', 'production'])('are strict with NODE_ENV=%s', (nodeEnv) => {
    const ios = provided<AppAttestPolicy>(APP_ATTEST_POLICY, nodeEnv);
    expect(ios.allowDevelopment).toBe(false);
    expect(ios.acceptUnsigned).toBe(false);

    const android = provided<AndroidAttestationPolicy>(ANDROID_KEY_ATTEST_POLICY, nodeEnv);
    expect(android.allowDevelopment).toBe(false);
    expect(android.apps.map((app) => app.packageName)).toEqual([BOOKORBIT_ANDROID_PACKAGE]);
  });
});

import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const baseEnv = {
  BOOKORBIT_URL: 'http://127.0.0.1:6060',
  BOOKORBIT_USERNAME: 'user',
  BOOKORBIT_PASSWORD: 'pass',
  OBSIDIAN_VAULT_PATH: '/tmp/vault',
};

function withEnv(overrides: Record<string, string | undefined>, run: () => void): void {
  const saved = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe('loadConfig', () => {
  it('rejects a value flag without a value', () => {
    withEnv(baseEnv, () => {
      expect(() => loadConfig(['--api-key'])).toThrow('--api-key requires a value');
    });
  });

  it('treats an empty API key as absent', () => {
    withEnv(baseEnv, () => {
      const config = loadConfig(['--api-key=']);
      expect(config.apiKey).toBeUndefined();
      expect(config.username).toBe('user');
    });
  });

  it('rejects an output folder that escapes the vault', () => {
    withEnv(baseEnv, () => {
      expect(() => loadConfig(['--out=../outside'])).toThrow('must stay inside the vault');
    });
  });

  it('rejects --only=true instead of treating it as every note', () => {
    withEnv(baseEnv, () => {
      expect(() => loadConfig(['--only=true'])).toThrow('Unknown note name in --only: true');
    });
  });

  it('rejects an explicitly empty --only value', () => {
    withEnv(baseEnv, () => {
      expect(() => loadConfig(['--only='])).toThrow('--only requires at least one note name');
    });
  });
});

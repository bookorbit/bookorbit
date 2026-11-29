import { randomUUID } from 'node:crypto';
import { detectAiConnection } from '@bookorbit/types';

import type { AiAdapterTarget } from './adapters/ai-adapter.interface';

export function aiProviderTarget({ baseUrl, key, headers }: AiAdapterTarget): AiAdapterTarget {
  if (detectAiConnection(baseUrl)?.preset !== 'opencodego') return { baseUrl, key, headers };

  const names = new Set(headers.map(({ name }) => name.toLowerCase()));
  const providerHeaders = [...headers];
  if (!names.has('user-agent')) providerHeaders.push({ name: 'User-Agent', value: 'BookOrbit (+https://bookorbit.app)' });
  if (!names.has('x-opencode-session')) providerHeaders.push({ name: 'x-opencode-session', value: randomUUID() });
  return { baseUrl, key, headers: providerHeaders };
}

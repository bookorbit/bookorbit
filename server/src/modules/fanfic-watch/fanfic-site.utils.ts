import type { FanficSite } from '@bookorbit/types';

export function detectFanficSite(url: string): FanficSite {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'archiveofourown.org' || host.endsWith('.archiveofourown.org')) return 'ao3';
    if (host === 'www.fanfiction.net' || host === 'fanfiction.net' || host.endsWith('.fanfiction.net')) return 'ffn';
    if (host === 'www.wattpad.com' || host === 'wattpad.com' || host.endsWith('.wattpad.com')) return 'wattpad';
  } catch {
    return 'unknown';
  }
  return 'unknown';
}

export function isFanficLinkField(field: { key: string; label: string; type: string }): boolean {
  if (field.type !== 'url') return false;
  const key = field.key.trim().toLowerCase();
  const label = field.label.trim().toLowerCase();
  return key === 'link' || label === 'link';
}

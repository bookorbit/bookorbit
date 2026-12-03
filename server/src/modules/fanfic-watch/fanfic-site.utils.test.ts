import { describe, expect, it } from 'vitest';

import { detectFanficSite, isFanficLinkField } from './fanfic-site.utils';

describe('detectFanficSite', () => {
  it('detects AO3, FFN, and Wattpad hosts', () => {
    expect(detectFanficSite('https://archiveofourown.org/works/1')).toBe('ao3');
    expect(detectFanficSite('https://www.fanfiction.net/s/1/1/Title')).toBe('ffn');
    expect(detectFanficSite('https://www.wattpad.com/story/1')).toBe('wattpad');
    expect(detectFanficSite('https://example.com/work')).toBe('unknown');
  });
});

describe('isFanficLinkField', () => {
  it('matches Link url fields by key or label', () => {
    expect(isFanficLinkField({ key: 'link', label: 'Source', type: 'url' })).toBe(true);
    expect(isFanficLinkField({ key: 'source_url', label: 'Link', type: 'url' })).toBe(true);
    expect(isFanficLinkField({ key: 'link', label: 'Link', type: 'text' })).toBe(false);
  });
});

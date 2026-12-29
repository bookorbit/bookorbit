import { ChannelTestLimiter } from './channel-test-limiter';

describe('ChannelTestLimiter', () => {
  it('takes ten tests a minute from one person, whatever others do', () => {
    let now = Date.parse('2026-12-27T12:00:00Z');
    const limiter = new ChannelTestLimiter(() => new Date(now));

    for (let i = 0; i < 10; i += 1) {
      expect(limiter.take(1)).toBeNull();
      now += 1_000;
    }
    expect(limiter.take(1)).toBe(50_000);
    expect(limiter.take(2)).toBeNull();

    now += 50_000;
    expect(limiter.take(1)).toBeNull();
    // The second test left a second later than the first.
    expect(limiter.take(1)).toBe(1_000);
  });

  it('counts looking for a chat apart from tests, and lets it go on for longer', () => {
    const limiter = new ChannelTestLimiter(() => new Date('2026-12-27T12:00:00Z'));

    for (let i = 0; i < 30; i += 1) expect(limiter.take(1, 'look')).toBeNull();
    expect(limiter.take(1, 'look')).toBe(60_000);
    expect(limiter.take(1)).toBeNull();
  });
});

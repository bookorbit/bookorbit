import { deviceAlertsRunOutAfter } from './device-alert-session.utils';

const now = new Date('2027-04-01T12:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

describe('deviceAlertsRunOutAfter', () => {
  it.each([
    ['7d', 83],
    ['30d', 60],
    ['12h', 89.5],
  ])('counts 90 days from when a sign-in of %s was last used', (lifetime, days) => {
    expect(deviceAlertsRunOutAfter(now, lifetime)).toEqual(daysAgo(days));
  });

  it.each(['90d', '1y'])('leaves a sign-in of %s its own time', (lifetime) => {
    expect(deviceAlertsRunOutAfter(now, lifetime)).toEqual(now);
  });
});

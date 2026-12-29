export const CHANNEL_CLOCK = Symbol('CHANNEL_CLOCK');

/** Back-off, grouping and leases all measure time, so tests bring their own. */
export type ChannelClock = () => Date;

export const systemChannelClock: ChannelClock = () => new Date();

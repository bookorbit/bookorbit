export type ChannelTab = 'channels' | 'log'

export function normalizeChannelTab(value: unknown): ChannelTab {
  return value === 'log' ? 'log' : 'channels'
}

export type NotificationTab = 'bell' | 'channels'

export function normalizeNotificationTab(value: unknown): NotificationTab {
  return value === 'channels' ? 'channels' : 'bell'
}

import { createSharedComposable, useIntervalFn, useNow } from '@vueuse/core'

/** One clock for every "2 minutes ago" on the page, which would otherwise stand still until its row changes. */
export const useChannelClock = createSharedComposable(() => useNow({ scheduler: (tick) => useIntervalFn(tick, 10_000) }))

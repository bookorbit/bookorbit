import {
  DASHBOARD_WIDGET_BATCH_MAX,
  WIDGET_TYPE,
  type DashboardWidgetBatchRequest,
  type DashboardWidgetBatchResult,
  type WidgetDataByType,
  type WidgetType,
} from '@bookorbit/types'
import { api } from '@/lib/api'
import { readEventStream } from '@/lib/event-stream'

type PendingWidgetRequest = {
  type: WidgetType
  resolve: (data: never) => void
  reject: (reason?: unknown) => void
}

const pendingRequests: PendingWidgetRequest[] = []
let batchScheduled = false

function scheduleBatch(): void {
  if (batchScheduled) return
  batchScheduled = true
  queueMicrotask(() => void flushBatch())
}

async function flushBatch(): Promise<void> {
  batchScheduled = false
  const batch = pendingRequests.splice(0, DASHBOARD_WIDGET_BATCH_MAX)
  if (batch.length === 0) return
  if (pendingRequests.length > 0) scheduleBatch()

  const waiting = new Set(batch)
  const settle = (result: DashboardWidgetBatchResult) => {
    for (const request of waiting) {
      if (request.type !== result.type) continue
      waiting.delete(request)
      if (result.failed) request.reject(new Error(`Dashboard widget failed: ${request.type}`))
      else request.resolve(result.data as never)
    }
  }

  let failure: unknown = null
  try {
    const body: DashboardWidgetBatchRequest = { widgets: [...new Set(batch.map((request) => request.type))] }
    const response = await api('/api/v1/dashboard/widgets/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok || !response.body) throw new Error('Dashboard widget request failed')
    await readEventStream<DashboardWidgetBatchResult>(response.body, settle)
  } catch (error) {
    failure = error
  }
  for (const request of waiting) request.reject(failure ?? new Error(`Dashboard widget result missing: ${request.type}`))
}

/**
 * Collects the widgets mounting on this tick into one request. The answer is a stream, and each
 * widget settles as its own part arrives, so a slow one keeps no other waiting.
 *
 * Twelve widgets each fetching for themselves, alongside the shelves and the sidebar, put a
 * dashboard load far past the six connections a browser opens to one origin. The queued requests
 * are the ones that go missing, and a widget that loses its request has no way back.
 */
function requestWidget<T extends WidgetType>(type: T): Promise<WidgetDataByType[T]> {
  return new Promise<WidgetDataByType[T]>((resolve, reject) => {
    pendingRequests.push({ type, resolve: resolve as (data: never) => void, reject })
    scheduleBatch()
  })
}

export function fetchReadingGoal() {
  return requestWidget(WIDGET_TYPE.READING_GOAL)
}

export function fetchCurrentlyReading() {
  return requestWidget(WIDGET_TYPE.CURRENTLY_READING)
}

export function fetchReadingStreak() {
  return requestWidget(WIDGET_TYPE.READING_STREAK)
}

export function fetchHighlightOfTheDay() {
  return requestWidget(WIDGET_TYPE.HIGHLIGHT_OF_THE_DAY)
}

export function fetchMonthlyChallenge() {
  return requestWidget(WIDGET_TYPE.MONTHLY_CHALLENGE)
}

export function fetchTimeToRead() {
  return requestWidget(WIDGET_TYPE.TIME_TO_READ)
}

export function fetchPickForMe() {
  return requestWidget(WIDGET_TYPE.PICK_FOR_ME)
}

export function fetchYourWeek() {
  return requestWidget(WIDGET_TYPE.YOUR_WEEK)
}

export function fetchYourSeries() {
  return requestWidget(WIDGET_TYPE.YOUR_SERIES)
}

export function fetchYourAuthors() {
  return requestWidget(WIDGET_TYPE.YOUR_AUTHORS)
}

export function fetchWhereWereWe() {
  return requestWidget(WIDGET_TYPE.WHERE_WERE_WE)
}

export function fetchGetStarted() {
  return requestWidget(WIDGET_TYPE.GET_STARTED)
}

export function fetchOnItsWay() {
  return requestWidget(WIDGET_TYPE.ON_ITS_WAY)
}

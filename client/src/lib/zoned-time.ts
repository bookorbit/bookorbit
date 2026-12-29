/** A date and a time of day as a clock on the wall of one time zone shows them. */
export interface WallTime {
  /** `YYYY-MM-DD` */
  date: string
  /** `HH:mm` */
  time: string
}

const DAY_MS = 24 * 60 * 60 * 1000
const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
    formatters.set(timeZone, formatter)
  }
  return formatter
}

export function toWallTime(instant: Date, timeZone: string): WallTime {
  const parts = new Map(
    formatterFor(timeZone)
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  )
  return {
    date: `${parts.get('year')!.padStart(4, '0')}-${parts.get('month')}-${parts.get('day')}`,
    time: `${parts.get('hour')}:${parts.get('minute')}`,
  }
}

function asUtc({ date, time }: WallTime): number {
  return Date.parse(`${date}T${time}:00.000Z`)
}

/**
 * The instant a wall time stands for. A time a clock change repeats means its first occurrence, and
 * one a clock change skips moves on by what was skipped. Null when it is not a date and time.
 */
export function fromWallTime(wall: WallTime, timeZone: string): Date | null {
  const wanted = asUtc(wall)
  // The parser rolls a day its month does not have over into the next one.
  if (Number.isNaN(wanted) || !new Date(wanted).toISOString().startsWith(wall.date)) return null
  const offsetNear = (at: number) => asUtc(toWallTime(new Date(at), timeZone)) - Math.floor(at / 60_000) * 60_000
  const before = wanted - offsetNear(wanted - DAY_MS)
  const after = wanted - offsetNear(wanted + DAY_MS)
  const exact = [before, after].filter((at) => asUtc(toWallTime(new Date(at), timeZone)) === wanted)
  return new Date(exact.length > 0 ? Math.min(...exact) : before)
}

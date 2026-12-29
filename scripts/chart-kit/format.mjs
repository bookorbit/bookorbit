const MS_PER_DAY = 86_400_000;

export function escapeXml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

export function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  // toISOString throws on an invalid date, so an impossible month must be ruled out first.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function utcToday(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function dayNumber(isoDate) {
  return Date.parse(`${isoDate}T00:00:00Z`) / MS_PER_DAY;
}

export function dateFromDayNumber(day) {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

export function weekdayOf(day) {
  return (new Date(day * MS_PER_DAY).getUTCDay() + 6) % 7;
}

export function weekStart(day) {
  return day - weekdayOf(day);
}

export function formatCount(value) {
  return Math.round(value).toLocaleString("en-US");
}

export function formatCompact(value) {
  if (value >= 1e9) return `${(value / 1e9).toFixed(value >= 1e10 ? 0 : 1).replace(/\.0$/, "")}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(value >= 1e7 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(value >= 1e4 ? 0 : 1).replace(/\.0$/, "")}k`;
  return String(Math.round(value));
}

export function formatDay(day, { year = false } = {}) {
  return new Date(day * MS_PER_DAY).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(year ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

export function formatMonth(day) {
  return new Date(day * MS_PER_DAY).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
}

export function round(value) {
  return Math.round(value * 100) / 100;
}

export function linearScale(domainStart, domainEnd, rangeStart, rangeEnd) {
  const span = domainEnd - domainStart || 1;
  return (value) => rangeStart + ((value - domainStart) * (rangeEnd - rangeStart)) / span;
}

// A step and ceiling that put round numbers on a y axis with about four gridlines.
export function niceAxis(maximum) {
  const target = Math.max(1, maximum * 1.1);
  const rawStep = target / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const factor = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
  const step = Math.max(1, factor * magnitude);
  return { maximum: Math.ceil(target / step) * step, step };
}

export function seededRandom(seed) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

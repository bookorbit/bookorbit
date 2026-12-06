import { dayNumber, formatCompact, formatCount, formatDay, formatMonth, linearScale, niceAxis } from "../chart-kit/format.mjs";
import { THEME } from "../chart-kit/theme.mjs";
import {
  KEEP_CLEAR,
  areaGradient,
  chartFrame,
  header,
  line,
  monotoneCrossing,
  monotonePath,
  planet,
  rect,
  starGlyph,
  statBand,
  text,
  trailGradient,
  trajectory,
} from "../chart-kit/svg.mjs";
import { computeStats, describeRate, nextMilestone } from "./pulls.mjs";
import { buildMonthTicks, computeGrowth, condensePoints, pickMilestones } from "./stars.mjs";

const WIDTH = 720;
const MARGIN = 28;
const RIGHT = WIDTH - MARGIN;

const PLOT_LEFT = 62;
const PLOT_TOP = 150;
const BASELINE = 286;
const LEGEND_Y = 330;

const DOCK_Y = 350;
const DOCK_HEIGHT = 94;
const DOCK_PADDING = 18;
const HEIGHT = DOCK_Y + DOCK_HEIGHT + MARGIN;
const SKY_SEED = 11;

const TILE_HEIGHT = 40;
const TILE_GAP = 4;
const COMMA_WIDTH = 10;
const MAX_TILE_WIDTH = 40;
const ODOMETER_LEFT = MARGIN + DOCK_PADDING;
const ODOMETER_SPAN = 262;
const ZONE_LEFT = ODOMETER_LEFT + ODOMETER_SPAN + 26;
const ZONE_RIGHT = RIGHT - DOCK_PADDING;

const signed = (value) => `${value < 0 ? "-" : "+"}${formatCount(Math.abs(value))}`;

export function odometerTiles(digitCount, span = ODOMETER_SPAN) {
  const commas = Math.floor((digitCount - 1) / 3);
  const width = Math.min(MAX_TILE_WIDTH, Math.floor((span + TILE_GAP - commas * COMMA_WIDTH) / digitCount - TILE_GAP));
  return { width, fontSize: Math.min(28, Math.round(width * 0.94)), commas };
}

// Digit tiles with the last two lit gold, the figures that are moving.
function odometer(total, left, top) {
  const digits = String(total);
  const { width, fontSize } = odometerTiles(digits.length);
  let markup = "";
  let x = left;
  let index = 0;

  for (const character of formatCount(total)) {
    if (character === ",") {
      markup += text(x + 2, top + TILE_HEIGHT - 6, ",", { size: 20, weight: 600, fill: THEME.faint });
      x += COMMA_WIDTH;
      continue;
    }

    const lit = index >= digits.length - 2;
    const baseline = top + TILE_HEIGHT / 2 + fontSize * 0.35;
    markup += rect(x, top, width, TILE_HEIGHT, {
      radius: 8,
      fill: "url(#tile)",
      stroke: lit ? THEME.gold : THEME.base,
      extra: lit ? 'stroke-opacity=".55"' : "",
    });
    markup += line(x + 2, top + TILE_HEIGHT / 2, x + width - 2, top + TILE_HEIGHT / 2, "#070b19", 'stroke-opacity=".7"');
    if (lit) {
      markup += `<g filter="url(#glowSm)" opacity=".45">${text(x + width / 2, baseline, character, { size: fontSize, weight: 600, fill: THEME.gold, anchor: "middle" })}</g>`;
    }
    markup += text(x + width / 2, baseline, character, { size: fontSize, weight: 600, fill: lit ? "#fff0c4" : THEME.text, anchor: "middle" });
    x += width + TILE_GAP;
    index += 1;
  }

  return markup;
}

// A small package is pulled a few times a day, so the pace is told in days, never as a fraction of a pull.
export function describePace(togo, perDay) {
  if (!(perDay > 0)) return undefined;
  const days = Math.ceil(togo / perDay);
  return days > 365 ? "over a year away" : `about ${days} ${days === 1 ? "day" : "days"} away`;
}

function renderStarChart(series, releases) {
  const { points } = series;
  const first = points[0];
  const latest = points.at(-1);
  const firstDay = dayNumber(first.date);
  const lastDay = dayNumber(latest.date);
  const peak = Math.max(...points.map((point) => point.stars));
  const x = linearScale(firstDay, lastDay, PLOT_LEFT, RIGHT);
  const y = linearScale(0, Math.max(1, peak) * 1.06, BASELINE, PLOT_TOP);

  const curve = condensePoints(points).map((point) => [x(dayNumber(point.date)), y(point.stars)]);
  const path = monotonePath(curve);
  const end = curve.at(-1);
  const curveY = (px) => (curve.find((point) => point[0] >= px) ?? end)[1];

  const { step } = niceAxis(peak);
  const gridValues = [];
  for (let value = step; y(value) > PLOT_TOP - 4; value += step) gridValues.push(value);

  let markup = "";
  for (const value of gridValues) markup += line(PLOT_LEFT, y(value), RIGHT, y(value), THEME.grid, 'stroke-dasharray="2 5"');
  markup += line(PLOT_LEFT, BASELINE, RIGHT, BASELINE, THEME.base);
  for (const value of [0, ...gridValues]) {
    markup += text(PLOT_LEFT - 12, y(value) + 4, value ? formatCompact(value) : "0", { size: 11, fill: THEME.muted, anchor: "end" });
  }

  markup += `<path d="${path}L${RIGHT},${BASELINE}L${PLOT_LEFT},${BASELINE}Z" fill="url(#area)"/>`;
  markup += trajectory(path, "trail", 2);

  const monthTicks = buildMonthTicks(first.date, latest.date);
  const spansYears = first.date.slice(0, 4) !== latest.date.slice(0, 4);
  let labelledYear;
  for (const date of monthTicks) {
    const day = dayNumber(date);
    // Thinning can skip every January, so the year is named whenever it changes between the ticks that are drawn.
    const year = date.slice(0, 4);
    const label = spansYears && year !== labelledYear ? `${formatMonth(day)} ${year}` : formatMonth(day);
    labelledYear = year;
    markup +=
      line(x(day), BASELINE, x(day), BASELINE + 4, THEME.faint) +
      text(x(day), BASELINE + 20, label, { size: 11, fill: THEME.muted, anchor: "middle" });
  }
  if (monthTicks.length < 2) {
    markup += text(PLOT_LEFT, BASELINE + 20, formatDay(firstDay), { size: 11, fill: THEME.muted });
    markup += text(RIGHT, BASELINE + 20, formatDay(lastDay), { size: 11, fill: THEME.muted, anchor: "end" });
  }

  const releaseDays = [...new Set(releases)].map(dayNumber).filter((day) => day >= firstDay && day <= lastDay);
  for (const day of releaseDays) {
    markup += line(x(day), BASELINE, x(day), BASELINE - 7, THEME.blueHi, 'stroke-opacity=".55" stroke-width="1.25"');
  }

  // A milestone is a height on the axis, so its sparkle sits where the drawn curve reaches that height. The curve
  // is smooth and a gap in the snapshots is not a straight line, so placing the mark from the two nearest points
  // would leave it floating beside the line. A date inside a gap is read off the same curve.
  const milestones = pickMilestones(points, series.lastExactFetch).map((milestone) => {
    const anchor = monotoneCrossing(curve, y(milestone.value));
    const px = anchor?.x ?? x(milestone.day);
    const day =
      milestone.estimated && anchor ? Math.round(firstDay + ((px - PLOT_LEFT) / (RIGHT - PLOT_LEFT)) * (lastDay - firstDay)) : milestone.day;
    return { ...milestone, day, x: px, y: anchor?.y ?? y(milestone.stars) };
  });
  for (const milestone of milestones) {
    // Close to the left edge a label would run off the card, so it sits below and right of the sparkle instead.
    const cramped = milestone.x < PLOT_LEFT + 70;
    const labelX = cramped ? milestone.x + 13 : milestone.x - 13;
    const labelY = cramped ? milestone.y + 18 : milestone.y - 17;
    const textAnchor = cramped ? "start" : "end";
    milestone.box = cramped ? [labelX - 4, labelY - 14, 70, 36] : [labelX - 66, labelY - 14, 70, 36];
    markup += starGlyph(milestone.x, milestone.y, 1.2);
    markup += text(labelX, labelY, formatCount(milestone.value), { size: 11.5, weight: 600, anchor: textAnchor });
    markup += text(labelX, labelY + 13, `${milestone.estimated ? "~" : ""}${formatDay(milestone.day)}`, {
      size: 11,
      fill: THEME.muted,
      anchor: textAnchor,
    });
  }

  markup += planet(end[0], end[1], 4.6);

  let legendX = MARGIN;
  if (releaseDays.length > 0) {
    markup +=
      line(legendX, LEGEND_Y - 9, legendX, LEGEND_Y, THEME.blueHi, 'stroke-opacity=".7" stroke-width="1.25"') +
      text(legendX + 8, LEGEND_Y, "Release", { size: 11, fill: THEME.muted });
    legendX += 76;
  }
  if (milestones.length > 0) {
    markup += starGlyph(legendX + 5, LEGEND_Y - 4, 0.7) + text(legendX + 16, LEGEND_Y, "Milestone", { size: 11, fill: THEME.muted });
  }
  if (milestones.some((milestone) => milestone.estimated)) {
    markup += text(RIGHT, LEGEND_Y, "~ estimated between two snapshots", { size: 11, fill: THEME.faint, anchor: "end" });
  }

  return { markup, milestones, curveY };
}

function renderTrack(progress) {
  const y = DOCK_Y + 52;
  const head = ZONE_LEFT + (ZONE_RIGHT - ZONE_LEFT) * progress;
  return (
    `<line x1="${ZONE_LEFT}" y1="${y}" x2="${ZONE_RIGHT}" y2="${y}" stroke="${THEME.faint}" stroke-opacity=".7" stroke-width="2" stroke-linecap="round" stroke-dasharray="0.1 5"/>` +
    `<line x1="${ZONE_LEFT}" y1="${y}" x2="${head.toFixed(2)}" y2="${y}" stroke="url(#pullTrail)" stroke-width="7" stroke-linecap="round" opacity=".3" filter="url(#glowSm)"/>` +
    `<line x1="${ZONE_LEFT}" y1="${y}" x2="${head.toFixed(2)}" y2="${y}" stroke="url(#pullTrail)" stroke-width="3" stroke-linecap="round"/>` +
    planet(head, y, 4.6)
  );
}

// The container pull counter, docked under the chart. `today` is the day the card is drawn for: a count older than that
// is still shown, but says when it was taken.
function renderDock(pulls, today) {
  const left = MARGIN + DOCK_PADDING;
  let markup = rect(MARGIN, DOCK_Y, RIGHT - MARGIN, DOCK_HEIGHT, { radius: 14, fill: "#fff", stroke: THEME.grid, extra: 'fill-opacity=".035"' });
  markup += text(left, DOCK_Y + 26, "Container pulls", { size: 12, fill: THEME.muted });

  if (!pulls) {
    return { markup: markup + text(left, DOCK_Y + 62, "Unavailable right now", { size: 16, fill: THEME.muted }), total: undefined };
  }

  const stats = computeStats(pulls.points);
  const milestone = nextMilestone(stats.total);
  const togo = milestone.next - stats.total;
  const rate = describeRate(stats.perDay);
  const pace = describePace(togo, stats.perDay);

  if (stats.latestDay < today) {
    markup += text(left + 108, DOCK_Y + 26, `as of ${formatDay(stats.latestDay)}`, { size: 11, fill: THEME.faint });
  }
  markup += odometer(stats.total, left, DOCK_Y + 38);

  markup += line(ZONE_LEFT - 13, DOCK_Y + 16, ZONE_LEFT - 13, DOCK_Y + DOCK_HEIGHT - 16, THEME.grid);
  markup += text(ZONE_LEFT, DOCK_Y + 26, "Next milestone", { size: 12, fill: THEME.muted });
  markup += text(ZONE_LEFT + 92, DOCK_Y + 26, formatCount(milestone.next), { size: 13, weight: 600 });
  markup += text(ZONE_RIGHT, DOCK_Y + 26, `${formatCount(togo)} to go`, { size: 13, weight: 600, fill: THEME.gold, anchor: "end" });
  markup += renderTrack(milestone.progress);

  // Once the history supports a pace it takes the place of the track's end labels.
  if (rate || pace) {
    if (rate) markup += text(ZONE_LEFT, DOCK_Y + 80, `${rate.figure} ${rate.label}`, { size: 11, fill: THEME.muted });
    if (pace) markup += text(ZONE_RIGHT, DOCK_Y + 80, pace, { size: 11, fill: THEME.muted, anchor: "end" });
  } else {
    markup += text(ZONE_LEFT, DOCK_Y + 80, formatCompact(milestone.previous), { size: 11, fill: THEME.muted });
    markup += text(ZONE_RIGHT, DOCK_Y + 80, formatCompact(milestone.next), { size: 11, fill: THEME.muted, anchor: "end" });
  }

  return { markup, total: stats.total, togo, next: milestone.next };
}

export function renderSvg({ stars, pulls, releases = [], seed = SKY_SEED }) {
  if (stars.points.length < 2) {
    throw new Error("At least two star data points are required to render the chart");
  }

  const latest = stars.points.at(-1);
  const growth = computeGrowth(stars.points, stars.lastExactFetch);
  const updatedDay = dayNumber(stars.updatedAt || latest.date);

  const blocks = [
    [220, signed(growth.last30), "last 30 days", growth.last30 >= 0 ? THEME.green : THEME.muted],
    [352, signed(growth.last7), "last 7 days", growth.last7 >= 0 ? THEME.green : THEME.muted],
  ];
  if (growth.bestDay && growth.bestDay.gain > 0) {
    blocks.push([472, signed(growth.bestDay.gain), `best day, ${formatDay(dayNumber(growth.bestDay.date))}`, THEME.green]);
  }

  const chart = renderStarChart(stars, releases);
  const dock = renderDock(pulls, updatedDay);

  let body = header(WIDTH, "Growth", `Updated ${formatDay(updatedDay, { year: true })}`);
  body += statBand(formatCount(latest.stars), "GitHub stars", blocks);
  body += chart.markup;
  body += dock.markup;

  const pullsDescription = dock.total === undefined ? "" : ` It has been pulled ${formatCount(dock.total)} times from the container registry.`;
  return chartFrame({
    width: WIDTH,
    height: HEIGHT,
    title: `${stars.repository} growth`,
    description: `${stars.repository} reached ${formatCount(latest.stars)} GitHub stars on ${stars.updatedAt || latest.date}, ${signed(growth.last30)} in the last 30 days.${pullsDescription}`,
    body,
    defs:
      areaGradient("area") +
      trailGradient("trail", PLOT_LEFT, RIGHT) +
      trailGradient("pullTrail", ZONE_LEFT, ZONE_RIGHT) +
      '<linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1d2b62"/><stop offset="1" stop-color="#0d1531"/></linearGradient>',
    seed,
    orbits: [{ cx: 690, cy: 40, rx: 190, ry: 56, rotate: 16, planetAt: [616, 76] }],
    keepClear: [
      ...KEEP_CLEAR.header,
      ...KEEP_CLEAR.statBand,
      [20, PLOT_TOP - 8, 44, BASELINE - PLOT_TOP + 14],
      [60, BASELINE + 4, RIGHT - 60, 26],
      [20, LEGEND_Y - 14, 220, 22],
      [MARGIN - 6, DOCK_Y - 6, RIGHT - MARGIN + 12, DOCK_HEIGHT + 12],
      ...chart.milestones.map((milestone) => milestone.box),
    ],
    // Dim stars may fill the sky above the line. A bright one would read as a milestone mark, so none may enter the plot.
    keepClearAt: (px, py, bright) => {
      const margin = bright ? 14 : 0;
      const inPlot = px > PLOT_LEFT - 6 - margin && px < RIGHT + 14 + margin && py > PLOT_TOP - 8 - margin && py < BASELINE + 2 + margin;
      return inPlot && (bright || py > chart.curveY(px) - 12);
    },
  });
}

/*
 * Business days in Pakistan Standard Time. Pakistan is UTC+5 all year (no daylight saving time), so a fixed offset is
 * exact. The servers run in UTC: without this, orders placed between midnight and 5 am would count for the day before.
 *
 * Every range is { from, to } with `from` included and `to` EXCLUDED, so neighbouring periods never overlap.
 */
export const TIME_ZONE = 'Asia/Karachi';
const DAY = 86400e3;
const OFFSET = 5 * 3600e3;

export const PERIODS = ['today', 'yesterday', 'last_7_days', 'last_30_days', 'this_week', 'last_week', 'this_month', 'last_month', 'this_year', 'all_time', 'custom'];
const MAX_CUSTOM_DAYS = 1830;

// Year / month / day / weekday as seen on a clock in Pakistan
const partsOf = (at) => {
  const d = new Date(new Date(at).getTime() + OFFSET);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), weekday: d.getUTCDay() };
};
// Midnight in Pakistan of that date (m and d may overflow: month 12 is January of the next year)
const midnight = (y, m, d) => new Date(Date.UTC(y, m, d) - OFFSET);

export const startOfDay = (at) => {
  const { y, m, d } = partsOf(at);
  return midnight(y, m, d);
};

/** "2026-12-15" → midnight of that day in Pakistan, or null when it is not a real date. */
export const parseDate = (text) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || ''));
  if (!match) return null;
  const [y, m, d] = match.slice(1).map(Number);
  const at = midnight(y, m - 1, d);
  const back = partsOf(at);
  return back.y === y && back.m === m - 1 && back.d === d ? at : null;
};

/** The calendar date in Pakistan: "2026-12-15" */
export const dateKey = (at = Date.now()) => new Date(new Date(at).getTime() + OFFSET).toISOString().slice(0, 10);

const DATE = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, day: 'numeric', month: 'short', year: 'numeric' });
const DATE_TIME = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
export const showDate = (at) => (at ? DATE.format(new Date(at)) : '—');
export const showDateTime = (at) => (at ? DATE_TIME.format(new Date(at)) : '—');

/**
 * A named period → { key, from, to, ongoing, previous: { from, to } | null }.
 *
 * Weeks start on Monday. `last_7_days` / `last_30_days` are whole days and include today. `previous` is what the period
 * is compared with; while the period is still running it ends at the same point in time (1–15 December is compared with
 * 1–15 November, not with the whole of November). Throws a plain Error with a readable message for wrong custom dates.
 */
export const resolvePeriod = (key = 'today', { from, to, now = Date.now() } = {}) => {
  const { y, m, d, weekday } = partsOf(now);
  const monday = d - ((weekday + 6) % 7);
  const range = (start, end, prevStart) => ({ start, end, prevStart });
  let r;
  switch (key) {
    case 'today': r = range(midnight(y, m, d), midnight(y, m, d + 1), midnight(y, m, d - 1)); break;
    case 'yesterday': r = range(midnight(y, m, d - 1), midnight(y, m, d), midnight(y, m, d - 2)); break;
    case 'last_7_days': r = range(midnight(y, m, d - 6), midnight(y, m, d + 1), midnight(y, m, d - 13)); break;
    case 'last_30_days': r = range(midnight(y, m, d - 29), midnight(y, m, d + 1), midnight(y, m, d - 59)); break;
    case 'this_week': r = range(midnight(y, m, monday), midnight(y, m, monday + 7), midnight(y, m, monday - 7)); break;
    case 'last_week': r = range(midnight(y, m, monday - 7), midnight(y, m, monday), midnight(y, m, monday - 14)); break;
    case 'this_month': r = range(midnight(y, m, 1), midnight(y, m + 1, 1), midnight(y, m - 1, 1)); break;
    case 'last_month': r = range(midnight(y, m - 1, 1), midnight(y, m, 1), midnight(y, m - 2, 1)); break;
    case 'this_year': r = range(midnight(y, 0, 1), midnight(y + 1, 0, 1), midnight(y - 1, 0, 1)); break;
    case 'all_time': return { key, from: null, to: null, ongoing: true, previous: null };
    case 'custom': {
      const a = parseDate(from);
      const b = parseDate(to || from);
      if (!a || !b) throw new Error('Dates must look like 2026-12-15');
      if (a > b) throw new Error('The start date must be before the end date');
      if (b - a > MAX_CUSTOM_DAYS * DAY) throw new Error('Please choose a period of at most five years');
      const end = new Date(b.getTime() + DAY);
      r = range(a, end, new Date(a.getTime() - (end - a)));
      break;
    }
    default: throw new Error('Unknown period');
  }
  const ongoing = r.start <= now && r.end > now;
  const prevEnd = ongoing ? new Date(Math.min(r.prevStart.getTime() + (now - r.start), r.start.getTime())) : r.start;
  return { key, from: r.start, to: r.end, ongoing, previous: { from: r.prevStart, to: prevEnd } };
};

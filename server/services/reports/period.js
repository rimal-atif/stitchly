import ApiError from '../../utils/ApiError.js';
import { dateKey, parseDate, resolvePeriod, showDate, startOfDay } from '../../utils/pakistanTime.js';
import { REPORT_RULES } from '../../config/businessReports.js';

/*
 * The calendar periods of the reports: a whole day, or Monday to Sunday, in Pakistan. `from` is included, `to` excluded, both exact
 * UTC moments (midnight in Pakistan is 19:00 UTC of the day before). Pakistan has no daylight saving time: a day always has 24 hours.
 */
const DAY = 86400e3;
const days = { daily: 1, weekly: 7 };
const weekdayOf = (key) => new Date(`${key}T00:00:00Z`).getUTCDay();
const sinceMonday = (key) => ((weekdayOf(key) + 6) % 7) * DAY;

const make = (type, from) => ({ type, key: dateKey(from), from: new Date(from), to: new Date(new Date(from).getTime() + days[type] * DAY) });

/** "weekly", "2026-12-07" → the period; 400 for a wrong type, an unreal date or a week that does not start on Monday */
export const periodFor = (type, key) => {
  if (typeof type !== 'string' || !Object.hasOwn(days, type)) throw new ApiError(400, 'The report type must be daily or weekly');
  const from = typeof key === 'string' ? parseDate(key) : null;
  if (!from) throw new ApiError(400, 'The date must look like 2026-12-15');
  if (type === 'weekly' && weekdayOf(key) !== 1) throw new ApiError(400, 'A weekly report is named by its Monday');
  return make(type, from);
};

/** The period that contains a day: the day itself, or its week from Monday */
export const periodAround = (type, key) => {
  if (type !== 'weekly') return periodFor(type, key);
  return make('weekly', periodFor('daily', key).from.getTime() - sinceMonday(key));
};

/** The newest finished day or week */
export const lastCompleted = (type, now = Date.now()) => make(type, resolvePeriod(type === 'daily' ? 'yesterday' : 'last_week', { now }).from);

/** Refuses a period that has not ended, or that lies too far back */
export const checkAvailable = (p, now = Date.now()) => {
  if (p.to.getTime() > now) throw new ApiError(400, `This ${p.type === 'daily' ? 'day' : 'week'} is not over yet. Reports cover finished ${p.type === 'daily' ? 'days' : 'weeks'} only.`);
  if (now - p.from.getTime() > REPORT_RULES.history[p.type] * DAY) throw new ApiError(400, `A ${p.type} report can be made for the last ${REPORT_RULES.history[p.type]} days only`);
};

/** The week before, for the comparison */
export const weekBefore = (p) => make('weekly', p.from.getTime() - 7 * DAY);

/** When the schedule makes the report of a period: at the given hour of the day after it ends */
export const dueAt = (p, hour) => new Date(p.to.getTime() + hour * 3600e3);

/** The next time the schedule makes a report of this type */
export const nextRun = (type, hour, now = Date.now()) => {
  const start = startOfDay(now).getTime() - (type === 'weekly' ? sinceMonday(dateKey(now)) : 0);
  const at = start + hour * 3600e3;
  return new Date(at > now ? at : at + days[type] * DAY);
};

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const dayLabel = (key) => `${WEEKDAY[weekdayOf(key)]}, ${showDate(parseDate(key))}`;
export const periodLabel = (p) => (p.type === 'daily' ? dayLabel(dateKey(p.from)) : `${showDate(p.from)} to ${showDate(p.to.getTime() - 1)}`);

/** The calendar days in a period */
export const dayKeys = (p) => Array.from({ length: days[p.type] }, (_, i) => dateKey(p.from.getTime() + i * DAY));

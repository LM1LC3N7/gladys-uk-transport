// -----------------------------------------------------------------------------
// UK local time (Europe/London, GMT in winter, BST in summer).
//
// TransportAPI gives train times as "HH:MM" in UK local time, with the date of
// the request; the active hours of the configuration are UK hours too. Every
// conversion goes through Intl (full ICU ships with Node), never through the
// time zone of the container.
// -----------------------------------------------------------------------------

const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** The UK local calendar fields of an instant. */
export function londonParts(ms) {
  const parts = {};
  for (const { type, value } of formatter.formatToParts(new Date(ms))) {
    if (type !== 'literal') parts[type] = Number(value);
  }
  return parts;
}

/** UK offset from UTC at an instant, in ms (0 or 3 600 000). */
export function londonOffsetMs(ms) {
  const whole = Math.floor(ms / 1000) * 1000;
  const p = londonParts(whole);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - whole;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})$/;

/**
 * The instant of a UK local date and time ("2026-03-29", "01:30"), or null
 * when either is unreadable. A time skipped by the spring change (01:30) is
 * read with the summer offset (00:30 GMT); a time repeated in autumn is the
 * first one (summer time).
 */
export function londonToUtc(date, time) {
  const d = DATE.exec(String(date ?? ''));
  const t = TIME.exec(String(time ?? ''));
  if (!d || !t) return null;
  const [year, month, day, hour, minute] = [d[1], d[2], d[3], t[1], t[2]].map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const naive = Date.UTC(year, month - 1, day, hour, minute);
  if (new Date(naive).getUTCDate() !== day) return null;
  // Two passes: the offset of the guess, then the offset of the result.
  const first = naive - londonOffsetMs(naive - 3_600_000);
  return naive - londonOffsetMs(first);
}

/** The next calendar date of "YYYY-MM-DD" (or the previous one with -1). */
export function shiftDate(date, days) {
  const d = DATE.exec(String(date ?? ''));
  if (!d) return null;
  const ms = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]) + days);
  return new Date(ms).toISOString().slice(0, 10);
}

/** "HH:MM" in UK local time. */
export function londonClock(ms) {
  const p = londonParts(ms);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** "YYYY-MM-DD" in UK local time. */
export function londonDate(ms) {
  const p = londonParts(ms);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/**
 * Whether an instant falls in the active hours [from, to) of the UK day; a
 * window with from >= to runs past midnight (22 to 6).
 */
export function inActiveHours(ms, from, to) {
  const p = londonParts(ms);
  const hour = p.hour + p.minute / 60;
  if (from === to || (from === 0 && to === 24)) return true;
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

/** The length of the active window, in minutes (24 h when it is empty). */
export function activeMinutes(from, to) {
  if (from === to) return 24 * 60;
  return (from < to ? to - from : 24 - from + to) * 60;
}

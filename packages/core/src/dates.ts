/**
 * Pure UTC calendar date helpers (YYYY-MM-DD) for travel check-in/check-out
 * and cancellation penalty window calculations without timezone drift.
 */

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseIsoDate(input: string): Date | null {
  if (!ISO_DATE_RE.test(input)) return null;
  const [yStr, mStr, dStr] = input.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return dt;
}

export function formatIsoDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function todayIsoUtc(now: Date = new Date()): string {
  return formatIsoDate(now);
}

export function diffNights(checkin: string, checkout: string): number | null {
  const start = parseIsoDate(checkin);
  const end = parseIsoDate(checkout);
  if (!start || !end) return null;
  const msPerDay = 86_400_000;
  return Math.round((end.getTime() - start.getTime()) / msPerDay);
}

export function addDays(isoDate: string, days: number): string {
  const dt = parseIsoDate(isoDate);
  if (!dt) throw new Error(`Invalid ISO date: ${isoDate}`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatIsoDate(dt);
}

export function listStayDates(checkin: string, nights: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < nights; i++) {
    out.push(addDays(checkin, i));
  }
  return out;
}

export function toRapidDateTime(isoDate: string, time = "23:59:00", offset = "+00:00"): string {
  return `${isoDate}T${time}${offset}`;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function getZonedDateTimeFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = dtfCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    dtfCache.set(timeZone, fmt);
  }
  return fmt;
}

interface WallClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function getWallClockPartsInZone(utcMs: number, timeZone: string): WallClockParts {
  const parts = getZonedDateTimeFormatter(timeZone).formatToParts(new Date(utcMs));
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    if (part.type === "year") year = Number.parseInt(part.value, 10);
    else if (part.type === "month") month = Number.parseInt(part.value, 10);
    else if (part.type === "day") day = Number.parseInt(part.value, 10);
    else if (part.type === "hour") hour = Number.parseInt(part.value, 10) % 24;
    else if (part.type === "minute") minute = Number.parseInt(part.value, 10);
    else if (part.type === "second") second = Number.parseInt(part.value, 10);
  }
  return { year, month, day, hour, minute, second };
}

/**
 * Returns the IANA timezone UTC offset in minutes at a given UTC epoch millisecond timestamp.
 * Positive values are east of UTC (e.g. Europe/Istanbul = +180), negative west (e.g. America/New_York = -300/-240).
 */
export function getTimeZoneOffsetMinutes(utcMs: number, timeZone: string): number {
  const truncatedUtcMs = Math.floor(utcMs / 1000) * 1000;
  const p = getWallClockPartsInZone(truncatedUtcMs, timeZone);
  const wallAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((wallAsUtcMs - truncatedUtcMs) / 60_000);
}

/**
 * Converts a local wall-clock date/time (`YYYY-MM-DD`, hour, minute, second) in an IANA `timeZone`
 * to an exact UTC epoch millisecond instant using standard `Intl.DateTimeFormat` (handles DST shifts).
 */
export function zonedWallClockToUtcMs(
  isoDate: string,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): number {
  const parsed = parseIsoDate(isoDate);
  if (!parsed) throw new Error(`Invalid ISO date: ${isoDate}`);
  const targetAsUtcMs = Date.UTC(
    parsed.getUTCFullYear(),
    parsed.getUTCMonth(),
    parsed.getUTCDate(),
    hour,
    minute,
    second,
  );
  const offset1Min = getTimeZoneOffsetMinutes(targetAsUtcMs, timeZone);
  const guess1 = targetAsUtcMs - offset1Min * 60_000;
  const offset2Min = getTimeZoneOffsetMinutes(guess1, timeZone);
  return targetAsUtcMs - offset2Min * 60_000;
}

/**
 * Formats a UTC epoch millisecond instant as an ISO 8601 local wall-clock timestamp
 * (`YYYY-MM-DDTHH:MM:SS`, no offset suffix) in the given IANA `timeZone`.
 */
export function formatWallClockInZone(utcMs: number, timeZone: string): string {
  const p = getWallClockPartsInZone(utcMs, timeZone);
  const y = String(p.year).padStart(4, "0");
  const m = String(p.month).padStart(2, "0");
  const d = String(p.day).padStart(2, "0");
  const hh = String(p.hour).padStart(2, "0");
  const mm = String(p.minute).padStart(2, "0");
  const ss = String(p.second).padStart(2, "0");
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
}

/**
 * Formats a positive integer duration in minutes as an ISO 8601 duration string (e.g. `245` -> `"PT4H5M"`).
 */
export function formatIsoDurationMinutes(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  if (hours > 0 && mins > 0) return `PT${hours}H${mins}M`;
  if (hours > 0) return `PT${hours}H`;
  return `PT${mins}M`;
}

/**
 * Parses an ISO 8601 `PT[nH][nM]` duration string back into total minutes.
 */
export function parseIsoDurationMinutes(duration: string): number | null {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(duration.trim());
  if (!m || (!m[1] && !m[2])) return null;
  const hours = m[1] ? Number.parseInt(m[1], 10) : 0;
  const mins = m[2] ? Number.parseInt(m[2], 10) : 0;
  return hours * 60 + mins;
}

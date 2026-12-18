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

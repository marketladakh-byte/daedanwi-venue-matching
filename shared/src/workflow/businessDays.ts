export const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface KstDeadline {
  dateStr: string;
  kstIso: string;
  utcIso: string;
  deadline: Date;
}

export function isValidDateString(dateStr: string): boolean {
  const match = DATE_ONLY_REGEX.exec(dateStr);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() + 1 === month &&
    check.getUTCDate() === day
  );
}

function parseDateParts(dateStr: string): { year: number; month: number; day: number } {
  if (!isValidDateString(dateStr)) {
    throw new RangeError(`Invalid YYYY-MM-DD date string: '${dateStr}'`);
  }
  const match = DATE_ONLY_REGEX.exec(dateStr)!;
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

function formatUtcYmd(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toKstDateString(input: Date | string): string {
  if (typeof input === 'string') {
    if (DATE_ONLY_REGEX.test(input)) {
      if (!isValidDateString(input)) {
        throw new RangeError(`Invalid calendar date: '${input}'`);
      }
      return input;
    }
    const parsed = new Date(input);
    if (Number.isNaN(parsed.getTime())) {
      throw new RangeError(`Invalid date/timestamp string: '${input}'`);
    }
    return formatUtcYmd(new Date(parsed.getTime() + KST_OFFSET_MS));
  }

  if (Number.isNaN(input.getTime())) {
    throw new RangeError('Invalid Date instance');
  }
  return formatUtcYmd(new Date(input.getTime() + KST_OFFSET_MS));
}

export function getTodayKst(now: Date = new Date()): string {
  return toKstDateString(now);
}

export function getCurrentMonthKst(now: Date = new Date()): string {
  return toKstDateString(now).slice(0, 7);
}

export function addCalendarDays(dateStr: string, days: number): string {
  if (!Number.isInteger(days)) {
    throw new RangeError(`Calendar day offset must be an integer, received: ${days}`);
  }
  const { year, month, day } = parseDateParts(dateStr);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return formatUtcYmd(shifted);
}

/** Returns 0 (Sunday) through 6 (Saturday) for a KST YYYY-MM-DD calendar date. */
export function getKstDayOfWeek(dateStr: string): number {
  const { year, month, day } = parseDateParts(dateStr);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function isKoreanWeekend(dateStr: string): boolean {
  const dow = getKstDayOfWeek(dateStr);
  return dow === 0 || dow === 6;
}

function toHolidaySet(
  holidays?: ReadonlySet<string> | readonly string[],
): ReadonlySet<string> {
  if (!holidays) {
    return new Set<string>();
  }
  return holidays instanceof Set ? holidays : new Set(holidays);
}

export function isKoreanHoliday(
  dateStr: string,
  holidays?: ReadonlySet<string> | readonly string[],
): boolean {
  parseDateParts(dateStr);
  const set = toHolidaySet(holidays);
  return set.has(dateStr);
}

export function isKoreanBusinessDay(
  dateStr: string,
  holidays?: ReadonlySet<string> | readonly string[],
): boolean {
  return !isKoreanWeekend(dateStr) && !isKoreanHoliday(dateStr, holidays);
}

export function kstEndOfDay(dateStr: string): KstDeadline {
  parseDateParts(dateStr);
  const kstIso = `${dateStr}T23:59:59+09:00`;
  const deadline = new Date(kstIso);
  return {
    dateStr,
    kstIso,
    utcIso: deadline.toISOString(),
    deadline,
  };
}

export function addKoreanBusinessDays(
  startDate: Date | string,
  businessDays: number,
  holidays: ReadonlySet<string> | readonly string[] = [],
): KstDeadline {
  if (!Number.isInteger(businessDays) || businessDays < 0) {
    throw new RangeError(
      `businessDays must be a non-negative integer, received: ${businessDays}`,
    );
  }

  let current = toKstDateString(startDate);
  if (businessDays === 0) {
    return kstEndOfDay(current);
  }

  const holidaySet = toHolidaySet(holidays);
  const maxSteps = businessDays * 10 + 366;
  let added = 0;
  let steps = 0;

  while (added < businessDays) {
    steps += 1;
    if (steps > maxSteps) {
      throw new Error('Exceeded maximum calendar steps while computing Korean business days');
    }
    current = addCalendarDays(current, 1);
    if (isKoreanBusinessDay(current, holidaySet)) {
      added += 1;
    }
  }

  return kstEndOfDay(current);
}

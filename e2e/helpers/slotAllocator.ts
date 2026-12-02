import crypto from 'node:crypto';
import { CORE_ATOMIC_SLOTS } from './constants';

/**
 * Harmonized 100% disjoint future date partitions across Tiers 1–4
 * plus Korean public holiday & business-day arithmetic (Asia/Seoul KST).
 *
 * Partition Map (strictly non-overlapping):
 * - Tier 1 (T1): 2027-02-01 .. 2027-09-30 (skips 2027-05-05, 2027-05-06 for T3-10; reserves 2027-08-15 for T1-F06-05)
 * - Tier 2 (T2): 2027-10-01 .. 2028-06-30
 * - Tier 3 (T3): 2028-07-01 .. 2029-03-31 (39 exclusive 7-day windows) + T3_HOLIDAY_PAIR (2027-05-05 / 2027-05-06)
 * - Tier 4 (T4): 2029-04-01 .. 2029-11-30 (34 exclusive 7-day windows)
 */

export type TierPartition = 'T1' | 'T2' | 'T3' | 'T4';
export type DayKind = 'WEEKDAY' | 'WEEKEND' | 'ANY';

export interface WeekWindow {
  startDate: string;
  endDate: string;
  dates: string[];
  weekdays: string[];
  weekends: string[];
}

export interface KoreanBusinessDayResult {
  dateKst: string;
  cutoffKstIso: string;
  cutoffUtcMs: number;
}

export interface AvailabilityLikeSlot {
  status?: string;
}

export interface AvailabilityLikeDay {
  date: string;
  slots?: Record<string, AvailabilityLikeSlot | undefined>;
}

export interface AvailabilityClientLike {
  getVenueAvailability(
    venueId: string | number,
    from: string,
    to: string,
  ): Promise<{
    status: number;
    ok: boolean;
    body: {
      days?: AvailabilityLikeDay[];
      data?: { days?: AvailabilityLikeDay[] };
    };
  }>;
}

export const T3_HOLIDAY_PAIR = {
  holiday: '2027-05-05', // Wed, 어린이날
  weekday: '2027-05-06', // Thu, regular weekday
} as const;

export const T1_HOLIDAY_DATE = '2027-08-15' as const; // 광복절 (reserved for T1-F06-05)
export const T1_WEEKDAY_HOLIDAY = '2027-03-01' as const; // Mon, 삼일절
export const T2_WEEKDAY_HOLIDAYS = ['2028-03-01', '2028-05-05'] as const;

export const TIER_PARTITIONS: Readonly<
  Record<TierPartition, { start: string; end: string }>
> = {
  T1: { start: '2027-02-01', end: '2027-09-30' },
  T2: { start: '2027-10-01', end: '2028-06-30' },
  T3: { start: '2028-07-01', end: '2029-03-31' },
  T4: { start: '2029-04-01', end: '2029-11-30' },
};

// Dates reserved for explicit holiday/pair tests — never handed out by general allocators.
const RESERVED_EXPLICIT_DATES: ReadonlySet<string> = new Set([
  T3_HOLIDAY_PAIR.holiday,
  T3_HOLIDAY_PAIR.weekday,
  T1_HOLIDAY_DATE,
]);

/**
 * Korean statutory & major lunar public holidays for 2026–2029 (YYYY-MM-DD, KST).
 */
export const KR_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2026
  '2026-01-01', // 신정
  '2026-02-16', // 설날 연휴
  '2026-02-17', // 설날
  '2026-02-18', // 설날 연휴
  '2026-03-01', // 삼일절
  '2026-03-02', // 삼일절 대체공휴일
  '2026-05-05', // 어린이날
  '2026-05-24', // 부처님오신날
  '2026-05-25', // 부처님오신날 대체공휴일
  '2026-06-06', // 현충일
  '2026-08-15', // 광복절
  '2026-08-17', // 광복절 대체공휴일
  '2026-09-24', // 추석 연휴
  '2026-09-25', // 추석
  '2026-09-26', // 추석 연휴
  '2026-10-03', // 개천절
  '2026-10-05', // 개천절 대체공휴일
  '2026-10-09', // 한글날
  '2026-12-25', // 성탄절

  // 2027
  '2027-01-01', // 신정 (Fri)
  '2027-02-06', // 설날 연휴
  '2027-02-07', // 설날
  '2027-02-08', // 설날 연휴
  '2027-02-09', // 설날 대체공휴일
  '2027-03-01', // 삼일절 (Mon)
  '2027-05-05', // 어린이날 (Wed)
  '2027-05-13', // 부처님오신날 (Thu)
  '2027-06-06', // 현충일
  '2027-08-15', // 광복절
  '2027-08-16', // 광복절 대체공휴일
  '2027-09-14', // 추석 연휴
  '2027-09-15', // 추석
  '2027-09-16', // 추석 연휴
  '2027-10-03', // 개천절
  '2027-10-04', // 개천절 대체공휴일
  '2027-10-09', // 한글날
  '2027-10-11', // 한글날 대체공휴일
  '2027-12-25', // 성탄절
  '2027-12-27', // 성탄절 대체공휴일

  // 2028
  '2028-01-01', // 신정
  '2028-01-26', // 설날 연휴
  '2028-01-27', // 설날
  '2028-01-28', // 설날 연휴
  '2028-03-01', // 삼일절 (Wed)
  '2028-05-02', // 부처님오신날 (Tue)
  '2028-05-05', // 어린이날 (Fri)
  '2028-06-06', // 현충일 (Tue)
  '2028-08-15', // 광복절 (Tue)
  '2028-10-02', // 추석 연휴
  '2028-10-03', // 추석 & 개천절 (Tue)
  '2028-10-04', // 추석 연휴
  '2028-10-05', // 대체공휴일
  '2028-10-09', // 한글날 (Mon)
  '2028-12-25', // 성탄절 (Mon)

  // 2029
  '2029-01-01', // 신정 (Mon)
  '2029-02-12', // 설날 연휴
  '2029-02-13', // 설날
  '2029-02-14', // 설날 연휴
  '2029-03-01', // 삼일절 (Thu)
  '2029-05-05', // 어린이날
  '2029-05-07', // 어린이날 대체공휴일
  '2029-05-20', // 부처님오신날
  '2029-05-21', // 부처님오신날 대체공휴일
  '2029-06-06', // 현충일 (Wed)
  '2029-08-15', // 광복절 (Wed)
  '2029-09-21', // 추석 연휴
  '2029-09-22', // 추석
  '2029-09-23', // 추석 연휴
  '2029-09-24', // 추석 대체공휴일
  '2029-10-03', // 개천절 (Wed)
  '2029-10-09', // 한글날 (Tue)
  '2029-12-25', // 성탄절 (Tue)
]);

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseYmdToUtcMs(ymd: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date string: "${ymd}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return Date.UTC(year, month - 1, day);
}

function formatUtcMsToYmd(utcMs: number): string {
  const d = new Date(utcMs);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function addDaysYmd(ymd: string, deltaDays: number): string {
  const baseMs = parseYmdToUtcMs(ymd);
  return formatUtcMsToYmd(baseMs + deltaDays * 86_400_000);
}

function dayOfWeekYmd(ymd: string): number {
  return new Date(parseYmdToUtcMs(ymd)).getUTCDay(); // 0=Sun, 6=Sat
}

function enumerateDates(startYmd: string, endYmd: string): string[] {
  const startMs = parseYmdToUtcMs(startYmd);
  const endMs = parseYmdToUtcMs(endYmd);
  const out: string[] = [];
  for (let ms = startMs; ms <= endMs; ms += 86_400_000) {
    out.push(formatUtcMsToYmd(ms));
  }
  return out;
}

export function isKoreanBusinessDay(
  dateYmd: string,
  holidays: ReadonlySet<string> = KR_HOLIDAYS,
): boolean {
  const dow = dayOfWeekYmd(dateYmd);
  if (dow === 0 || dow === 6) {
    return false;
  }
  return !holidays.has(dateYmd);
}

/**
 * Computes `approvedAt + businessDays` in KST (UTC+9), skipping Sat, Sun, and `holidays`,
 * returning cutoff `YYYY-MM-DDT23:59:59+09:00` matching PROJECT.md Locked Decision A-08.
 */
export function addKoreanBusinessDaysKst(
  approvedAtIso: string,
  businessDays: number,
  holidays: ReadonlySet<string> = KR_HOLIDAYS,
): KoreanBusinessDayResult {
  const parsedMs = Date.parse(approvedAtIso);
  if (Number.isNaN(parsedMs)) {
    throw new Error(`Invalid ISO timestamp: "${approvedAtIso}"`);
  }
  if (!Number.isInteger(businessDays) || businessDays < 0) {
    throw new RangeError(
      `businessDays must be a non-negative integer, received ${businessDays}`,
    );
  }

  const kstDateObj = new Date(parsedMs + KST_OFFSET_MS);
  let currentYmd = `${kstDateObj.getUTCFullYear()}-${pad2(
    kstDateObj.getUTCMonth() + 1,
  )}-${pad2(kstDateObj.getUTCDate())}`;

  let counted = 0;
  while (counted < businessDays) {
    currentYmd = addDaysYmd(currentYmd, 1);
    if (isKoreanBusinessDay(currentYmd, holidays)) {
      counted += 1;
    }
  }

  const cutoffKstIso = `${currentYmd}T23:59:59+09:00`;
  const cutoffUtcMs = Date.parse(cutoffKstIso);
  return {
    dateKst: currentYmd,
    cutoffKstIso,
    cutoffUtcMs,
  };
}

// Precompute disjoint day pools & week-window pools per tier.
interface TierPool {
  singleWeekdays: string[];
  singleWeekends: string[];
  weekWindowStart: string;
  maxWeekWindows: number;
  windowBasedSingleDate: boolean;
}

function buildTierPool(
  tier: TierPartition,
  singleStart: string,
  singleEnd: string,
  weekStart: string,
  weekEnd: string,
  windowBasedSingleDate: boolean,
): TierPool {
  const allSingle = windowBasedSingleDate
    ? []
    : enumerateDates(singleStart, singleEnd).filter(
        (d) => !RESERVED_EXPLICIT_DATES.has(d),
      );

  const singleWeekdays = allSingle.filter((d) =>
    isKoreanBusinessDay(d, KR_HOLIDAYS),
  );
  const singleWeekends = allSingle.filter((d) => {
    const dow = dayOfWeekYmd(d);
    return dow === 0 || dow === 6;
  });

  const totalWeekDays =
    Math.floor(
      (parseYmdToUtcMs(weekEnd) - parseYmdToUtcMs(weekStart)) / 86_400_000,
    ) + 1;
  const maxWeekWindows = Math.floor(totalWeekDays / 7);

  if (maxWeekWindows < 1) {
    throw new Error(`Invalid week window pool for tier ${tier}`);
  }

  return {
    singleWeekdays,
    singleWeekends,
    weekWindowStart: weekStart,
    maxWeekWindows,
    windowBasedSingleDate,
  };
}

const TIER_POOLS: Readonly<Record<TierPartition, TierPool>> = {
  // T1: 2027-02-01..2027-08-22 for single dates (~140 weekdays, ~58 weekends),
  //     2027-08-23..2027-09-30 for exclusive 7-day week windows (5 windows).
  T1: buildTierPool(
    'T1',
    '2027-02-01',
    '2027-08-22',
    '2027-08-23',
    '2027-09-30',
    false,
  ),
  // T2: 2027-10-01..2028-05-14 for single dates (~154 weekdays, ~64 weekends),
  //     2028-05-15..2028-06-30 for exclusive 7-day week windows (6 windows).
  T2: buildTierPool(
    'T2',
    '2027-10-01',
    '2028-05-14',
    '2028-05-15',
    '2028-06-30',
    false,
  ),
  // T3: 2028-07-01..2029-03-31 -> 39 exclusive 7-day windows (index 0..38).
  T3: buildTierPool(
    'T3',
    '2028-07-01',
    '2029-03-31',
    '2028-07-01',
    '2029-03-31',
    true,
  ),
  // T4: 2029-04-01..2029-11-30 -> 34 exclusive 7-day windows (index 0..33).
  T4: buildTierPool(
    'T4',
    '2029-04-01',
    '2029-11-30',
    '2029-04-01',
    '2029-11-30',
    true,
  ),
};

function assertValidIndex(tier: TierPartition, index: number): void {
  if (!Number.isInteger(index) || index < 0) {
    throw new RangeError(
      `Slot allocator index for ${tier} must be a non-negative integer, received ${index}`,
    );
  }
}

/**
 * Allocates a strictly disjoint 7-day calendar window for `(tier, index)`.
 * Guaranteed non-overlapping across all tiers and across distinct `index` values.
 */
export function allocateWeekWindow(
  tier: TierPartition,
  index: number,
): WeekWindow {
  assertValidIndex(tier, index);
  const pool = TIER_POOLS[tier];
  if (index >= pool.maxWeekWindows) {
    throw new RangeError(
      `Week window index ${index} out of bounds for tier ${tier} (max index ${
        pool.maxWeekWindows - 1
      })`,
    );
  }

  const startDate = addDaysYmd(pool.weekWindowStart, index * 7);
  const endDate = addDaysYmd(startDate, 6);
  const dates = enumerateDates(startDate, endDate);
  const weekdays = dates.filter((d) => {
    const dow = dayOfWeekYmd(d);
    return dow >= 1 && dow <= 5;
  });
  const weekends = dates.filter((d) => {
    const dow = dayOfWeekYmd(d);
    return dow === 0 || dow === 6;
  });

  return {
    startDate,
    endDate,
    dates,
    weekdays,
    weekends,
  };
}

/**
 * Deterministically maps `(tier, index, dayKind)` to a non-overlapping YYYY-MM-DD
 * inside the tier's exclusive partition. Throws RangeError if out of partition bounds.
 *
 * - For T1 & T2: `WEEKDAY`/`ANY` allocate from disjoint non-holiday weekdays;
 *   `WEEKEND` allocates from disjoint weekend days; both are disjoint from `allocateWeekWindow`.
 * - For T3 & T4: selects strictly inside `allocateWeekWindow(tier, index)` so
 *   `allocateDate` and `allocateWeekWindow` for the same test index share one exclusive 7-day block.
 */
export function allocateDate(
  tier: TierPartition,
  index: number,
  dayKind: DayKind = 'WEEKDAY',
): string {
  assertValidIndex(tier, index);
  const pool = TIER_POOLS[tier];

  if (pool.windowBasedSingleDate) {
    const win = allocateWeekWindow(tier, index);
    if (dayKind === 'WEEKEND') {
      return win.weekends[0];
    }
    if (dayKind === 'ANY') {
      return win.dates[0];
    }
    const nonHolidayWeekday = win.weekdays.find((d) =>
      isKoreanBusinessDay(d, KR_HOLIDAYS),
    );
    return nonHolidayWeekday ?? win.weekdays[0];
  }

  if (dayKind === 'WEEKEND') {
    if (index >= pool.singleWeekends.length) {
      throw new RangeError(
        `Weekend date index ${index} out of bounds for tier ${tier} (max index ${
          pool.singleWeekends.length - 1
        })`,
      );
    }
    return pool.singleWeekends[index];
  }

  // WEEKDAY and ANY both draw from the non-holiday weekday pool so
  // allocateDate(tier, i, 'ANY') and allocateDate(tier, j, 'WEEKDAY') never collide.
  if (index >= pool.singleWeekdays.length) {
    throw new RangeError(
      `Weekday date index ${index} out of bounds for tier ${tier} (max index ${
        pool.singleWeekdays.length - 1
      })`,
    );
  }
  return pool.singleWeekdays[index];
}

export function currentKstDate(nowMs: number = Date.now()): string {
  const kst = new Date(nowMs + KST_OFFSET_MS);
  return `${kst.getUTCFullYear()}-${pad2(kst.getUTCMonth() + 1)}-${pad2(
    kst.getUTCDate(),
  )}`;
}

export function currentKstMonth(nowMs: number = Date.now()): string {
  return currentKstDate(nowMs).slice(0, 7);
}

function monthBounds(year: number, month1Based: number): {
  month: string;
  firstDay: string;
  lastDay: string;
} {
  const month = `${year}-${pad2(month1Based)}`;
  const firstDay = `${month}-01`;
  const lastDateNum = new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
  const lastDay = `${month}-${pad2(lastDateNum)}`;
  return { month, firstDay, lastDay };
}

/**
 * Dynamically finds an open future day in the current KST month (or next month
 * if today is month-end / no open days remain) where core slots are AVAILABLE.
 * Used by Map `당월 대관 가능 일수` decrement & cache invalidation tests.
 */
export async function allocateCurrentMonthOpenDay(
  apiClient: AvailabilityClientLike,
  venueId: string | number,
  opts?: { preferredOffset?: number; requireAllCoreSlotsOpen?: boolean },
): Promise<{ month: string; date: string }> {
  const preferredOffset = opts?.preferredOffset ?? 0;
  const requireAllCoreSlotsOpen = opts?.requireAllCoreSlotsOpen ?? true;

  const todayKst = currentKstDate();
  const [yStr, mStr] = todayKst.split('-');
  const year = Number(yStr);
  const monthNum = Number(mStr);
  const curBounds = monthBounds(year, monthNum);

  const nextYear = monthNum === 12 ? year + 1 : year;
  const nextMonthNum = monthNum === 12 ? 1 : monthNum + 1;
  const nextBounds = monthBounds(nextYear, nextMonthNum);

  const tomorrowKst = addDaysYmd(todayKst, 1);
  const candidatesToProbe: Array<{ month: string; from: string; to: string }> =
    [];

  if (tomorrowKst <= curBounds.lastDay) {
    candidatesToProbe.push({
      month: curBounds.month,
      from: tomorrowKst,
      to: curBounds.lastDay,
    });
  }
  candidatesToProbe.push({
    month: nextBounds.month,
    from: nextBounds.firstDay,
    to: nextBounds.lastDay,
  });

  for (const probe of candidatesToProbe) {
    const res = await apiClient.getVenueAvailability(
      venueId,
      probe.from,
      probe.to,
    );
    if (!res.ok) {
      continue;
    }
    const days = res.body?.days ?? res.body?.data?.days ?? [];
    const openDays = days.filter((day) => {
      if (!day.slots) return false;
      const statuses = CORE_ATOMIC_SLOTS.map(
        (slot) => day.slots?.[slot]?.status,
      );
      return requireAllCoreSlotsOpen
        ? statuses.every((s) => s === 'AVAILABLE')
        : statuses.some((s) => s === 'AVAILABLE');
    });

    if (openDays.length > 0) {
      const idx = Math.min(preferredOffset, openDays.length - 1);
      return {
        month: probe.month,
        date: openDays[idx].date,
      };
    }
  }

  throw new Error(
    `No open future day found for venue ${venueId} in ${curBounds.month} or ${nextBounds.month}`,
  );
}

export function uniqueTag(prefix: string): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safePrefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

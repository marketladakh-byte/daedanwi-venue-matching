import {
  ACTIVE_BOOKING_STATUSES,
  ATOMIC_TIME_SLOTS,
  addCalendarDays,
  deriveFullDayStatus,
  deriveSlotStatus,
  getCurrentMonthKst,
  getTodayKst,
  isDayAvailableForMapCount,
  type AtomicTimeSlot,
  type SlotStatus,
  type TimeSlot,
} from '@venue/shared';
import type { CacheStore } from '../adapters/cache.js';
import type { DbInstance } from '../db/connection.js';
import { notFound } from '../middleware/errorHandler.js';

export interface SlotPhaseSummary {
  phase: string;
  startDatetime: string;
  endDatetime: string;
  notes: string;
  bookingId: number;
  bookingStatus: string;
}

export interface SlotCellView {
  status: SlotStatus;
  blockSource: string;
  blockTitle: string | null;
  queueCount: number;
  phases: SlotPhaseSummary[];
}

export interface DayAvailabilityView {
  date: string;
  slots: Record<TimeSlot, SlotCellView>;
}

export interface VenueAvailabilityResponse {
  venueId: number;
  from: string;
  to: string;
  allowLateNightWork: boolean;
  days: DayAvailabilityView[];
}

interface ScheduleSlotRow {
  slot_date: string;
  time_slot: AtomicTimeSlot;
  status: SlotStatus;
  block_source: string;
  block_title: string | null;
  confirmed_booking_id: number | null;
}

interface ActiveQueueRow {
  slot_date: string;
  time_slot: AtomicTimeSlot;
  booking_id: number;
  status: string;
}

interface SegmentRow {
  booking_id: number;
  phase: string;
  start_datetime: string;
  end_datetime: string;
  notes: string;
  booking_status: string;
}

function enumerateDates(from: string, to: string): string[] {
  const dates: string[] = [];
  let cursor = from;
  while (cursor <= to) {
    dates.push(cursor);
    cursor = addCalendarDays(cursor, 1);
  }
  return dates;
}

export function getMonthDateRange(month?: string): { month: string; from: string; to: string } {
  const resolvedMonth = month ?? getCurrentMonthKst();
  const [yStr, mStr] = resolvedMonth.split('-');
  const year = Number(yStr);
  const mon = Number(mStr);
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const firstOfMonth = `${resolvedMonth}-01`;
  const lastOfMonth = `${resolvedMonth}-${String(lastDay).padStart(2, '0')}`;
  const todayKst = getTodayKst();

  if (resolvedMonth === todayKst.slice(0, 7)) {
    return {
      month: resolvedMonth,
      from: todayKst > firstOfMonth ? todayKst : firstOfMonth,
      to: lastOfMonth,
    };
  }
  return {
    month: resolvedMonth,
    from: firstOfMonth,
    to: lastOfMonth,
  };
}

export class ScheduleService {
  private readonly activeStatusPlaceholders = ACTIVE_BOOKING_STATUSES.map(() => '?').join(', ');

  constructor(
    private readonly db: DbInstance,
    private readonly cache: CacheStore,
  ) {}

  getVenueAvailability(
    venueId: number,
    from: string,
    to: string,
    opts?: { bypassCache?: boolean },
  ): VenueAvailabilityResponse {
    const venue = this.db
      .prepare('SELECT id, allow_late_night_work FROM venues WHERE id = ?')
      .get(venueId) as { id: number; allow_late_night_work: number } | undefined;

    if (!venue) {
      throw notFound('공연장을 찾을 수 없습니다.', 'VENUE_NOT_FOUND');
    }

    const cacheKey = `availability:venue:${venueId}:${from}:${to}`;
    if (!opts?.bypassCache) {
      const cached = this.cache.get<VenueAvailabilityResponse>(cacheKey);
      if (cached !== undefined && !(cached instanceof Promise)) {
        return cached;
      }
    }

    const slotRows = this.db
      .prepare(
        `SELECT slot_date, time_slot, status, block_source, block_title, confirmed_booking_id
         FROM venue_schedule_slots
         WHERE venue_id = ? AND slot_date >= ? AND slot_date <= ?`,
      )
      .all(venueId, from, to) as ScheduleSlotRow[];

    const slotMap = new Map<string, ScheduleSlotRow>();
    for (const row of slotRows) {
      slotMap.set(`${row.slot_date}:${row.time_slot}`, row);
    }

    const activeQueueRows = this.db
      .prepare(
        `SELECT r.slot_date, r.time_slot, r.booking_id, b.status
         FROM booking_slot_requests r
         JOIN booking_applications b ON b.id = r.booking_id
         WHERE r.venue_id = ? AND r.slot_date >= ? AND r.slot_date <= ?
           AND b.status IN (${this.activeStatusPlaceholders})`,
      )
      .all(venueId, from, to, ...ACTIVE_BOOKING_STATUSES) as ActiveQueueRow[];

    const queueCountMap = new Map<string, number>();
    const bookingIdsBySlotKey = new Map<string, Set<number>>();
    const allBookingIds = new Set<number>();

    for (const row of activeQueueRows) {
      const key = `${row.slot_date}:${row.time_slot}`;
      queueCountMap.set(key, (queueCountMap.get(key) ?? 0) + 1);
      let set = bookingIdsBySlotKey.get(key);
      if (!set) {
        set = new Set<number>();
        bookingIdsBySlotKey.set(key, set);
      }
      set.add(row.booking_id);
      allBookingIds.add(row.booking_id);
    }

    for (const row of slotRows) {
      if (row.confirmed_booking_id !== null) {
        const key = `${row.slot_date}:${row.time_slot}`;
        let set = bookingIdsBySlotKey.get(key);
        if (!set) {
          set = new Set<number>();
          bookingIdsBySlotKey.set(key, set);
        }
        set.add(row.confirmed_booking_id);
        allBookingIds.add(row.confirmed_booking_id);
      }
    }

    const segmentsByBooking = new Map<number, SlotPhaseSummary[]>();
    if (allBookingIds.size > 0) {
      const ids = Array.from(allBookingIds);
      const placeholders = ids.map(() => '?').join(', ');
      const segRows = this.db
        .prepare(
          `SELECT s.booking_id, s.phase, s.start_datetime, s.end_datetime, s.notes, b.status AS booking_status
           FROM booking_schedule_segments s
           JOIN booking_applications b ON b.id = s.booking_id
           WHERE s.booking_id IN (${placeholders})
           ORDER BY s.start_datetime ASC`,
        )
        .all(...ids) as SegmentRow[];

      for (const seg of segRows) {
        let list = segmentsByBooking.get(seg.booking_id);
        if (!list) {
          list = [];
          segmentsByBooking.set(seg.booking_id, list);
        }
        list.push({
          phase: seg.phase,
          startDatetime: seg.start_datetime,
          endDatetime: seg.end_datetime,
          notes: seg.notes,
          bookingId: seg.booking_id,
          bookingStatus: seg.booking_status,
        });
      }
    }

    const dates = enumerateDates(from, to);
    const days: DayAvailabilityView[] = dates.map((date) => {
      const atomicViews = {} as Record<AtomicTimeSlot, SlotCellView>;

      for (const atomicSlot of ATOMIC_TIME_SLOTS) {
        const key = `${date}:${atomicSlot}`;
        const row = slotMap.get(key);
        const queueCount = queueCountMap.get(key) ?? 0;

        const isBlocked =
          row !== undefined &&
          (row.block_source === 'HOUSE_EVENT' || row.block_source === 'MAINTENANCE');
        const hasConfirmedBooking =
          row !== undefined &&
          (row.block_source === 'CONFIRMED_BOOKING' ||
            row.confirmed_booking_id !== null ||
            row.status === 'OCCUPIED');

        const status = deriveSlotStatus({
          isBlocked,
          hasConfirmedBooking,
          activeApplicationCount: queueCount,
        });

        const phases: SlotPhaseSummary[] = [];
        const bIds = bookingIdsBySlotKey.get(key);
        if (bIds) {
          for (const bId of bIds) {
            const segs = segmentsByBooking.get(bId);
            if (segs) {
              phases.push(...segs);
            }
          }
        }

        atomicViews[atomicSlot] = {
          status,
          blockSource: row?.block_source ?? 'NONE',
          blockTitle: row?.block_title ?? null,
          queueCount,
          phases,
        };
      }

      const fullDayStatus = deriveFullDayStatus(
        atomicViews.MORNING.status,
        atomicViews.AFTERNOON.status,
        atomicViews.EVENING.status,
      );

      const coreSlots = [atomicViews.MORNING, atomicViews.AFTERNOON, atomicViews.EVENING];
      const occupiedCore = coreSlots.find((s) => s.status === 'OCCUPIED');
      const fullDayQueueCount = Math.max(
        atomicViews.MORNING.queueCount,
        atomicViews.AFTERNOON.queueCount,
        atomicViews.EVENING.queueCount,
      );
      const seenPhaseKeys = new Set<string>();
      const fullDayPhases: SlotPhaseSummary[] = [];
      for (const c of coreSlots) {
        for (const p of c.phases) {
          const pKey = `${p.bookingId}:${p.phase}:${p.startDatetime}`;
          if (!seenPhaseKeys.has(pKey)) {
            seenPhaseKeys.add(pKey);
            fullDayPhases.push(p);
          }
        }
      }

      const slots: Record<TimeSlot, SlotCellView> = {
        MORNING: atomicViews.MORNING,
        AFTERNOON: atomicViews.AFTERNOON,
        EVENING: atomicViews.EVENING,
        LATE_NIGHT_SETUP: atomicViews.LATE_NIGHT_SETUP,
        FULL_DAY: {
          status: fullDayStatus,
          blockSource: occupiedCore?.blockSource ?? 'NONE',
          blockTitle: occupiedCore?.blockTitle ?? null,
          queueCount: fullDayQueueCount,
          phases: fullDayPhases,
        },
      };

      return { date, slots };
    });

    const result: VenueAvailabilityResponse = {
      venueId,
      from,
      to,
      allowLateNightWork: venue.allow_late_night_work === 1,
      days,
    };

    this.cache.set(cacheKey, result, 30_000);
    return result;
  }

  /**
   * Computes 당월 대관 가능 일수 (A-03) for a set of venues in a single batch query,
   * cached in CacheStore and invalidated on venue/schedule/booking mutations.
   */
  getMonthlyAvailableDaysMap(venueIds: readonly number[], month?: string): Map<number, number> {
    const result = new Map<number, number>();
    if (venueIds.length === 0) {
      return result;
    }

    const { month: resolvedMonth, from, to } = getMonthDateRange(month);
    const todayKst = getTodayKst();

    // If the requested month is entirely in the past (before current month), count all days in that month
    // (or for current month, from >= todayKst). Already handled by getMonthDateRange.
    const totalDaysInWindow = from <= to ? enumerateDates(from, to) : [];

    const uncachedIds: number[] = [];
    for (const id of venueIds) {
      const cacheKey = `monthly_avail:${resolvedMonth}:${todayKst}:venue:${id}`;
      const cached = this.cache.get<number>(cacheKey);
      if (typeof cached === 'number') {
        result.set(id, cached);
      } else {
        uncachedIds.push(id);
      }
    }

    if (uncachedIds.length === 0) {
      return result;
    }

    if (totalDaysInWindow.length === 0) {
      for (const id of uncachedIds) {
        result.set(id, 0);
      }
      return result;
    }

    const placeholders = uncachedIds.map(() => '?').join(', ');
    const slotRows = this.db
      .prepare(
        `SELECT venue_id, slot_date, time_slot, status, block_source, confirmed_booking_id
         FROM venue_schedule_slots
         WHERE venue_id IN (${placeholders})
           AND slot_date >= ? AND slot_date <= ?
           AND time_slot IN ('MORNING', 'AFTERNOON', 'EVENING')`,
      )
      .all(...uncachedIds, from, to) as Array<{
      venue_id: number;
      slot_date: string;
      time_slot: 'MORNING' | 'AFTERNOON' | 'EVENING';
      status: SlotStatus;
      block_source: string;
      confirmed_booking_id: number | null;
    }>;

    const activeRows = this.db
      .prepare(
        `SELECT r.venue_id, r.slot_date, r.time_slot, COUNT(*) AS cnt
         FROM booking_slot_requests r
         JOIN booking_applications b ON b.id = r.booking_id
         WHERE r.venue_id IN (${placeholders})
           AND r.slot_date >= ? AND r.slot_date <= ?
           AND r.time_slot IN ('MORNING', 'AFTERNOON', 'EVENING')
           AND b.status IN (${this.activeStatusPlaceholders})
         GROUP BY r.venue_id, r.slot_date, r.time_slot`,
      )
      .all(...uncachedIds, from, to, ...ACTIVE_BOOKING_STATUSES) as Array<{
      venue_id: number;
      slot_date: string;
      time_slot: 'MORNING' | 'AFTERNOON' | 'EVENING';
      cnt: number;
    }>;

    const slotByKey = new Map<string, (typeof slotRows)[number]>();
    for (const row of slotRows) {
      slotByKey.set(`${row.venue_id}:${row.slot_date}:${row.time_slot}`, row);
    }

    const activeByKey = new Map<string, number>();
    for (const row of activeRows) {
      activeByKey.set(`${row.venue_id}:${row.slot_date}:${row.time_slot}`, row.cnt);
    }

    for (const id of uncachedIds) {
      let availableDays = 0;
      for (const date of totalDaysInWindow) {
        const calcStatus = (slot: 'MORNING' | 'AFTERNOON' | 'EVENING'): SlotStatus => {
          const key = `${id}:${date}:${slot}`;
          const sRow = slotByKey.get(key);
          const isBlocked =
            sRow !== undefined &&
            (sRow.block_source === 'HOUSE_EVENT' || sRow.block_source === 'MAINTENANCE');
          const hasConfirmed =
            sRow !== undefined &&
            (sRow.block_source === 'CONFIRMED_BOOKING' ||
              sRow.confirmed_booking_id !== null ||
              sRow.status === 'OCCUPIED');
          const activeCnt = activeByKey.get(key) ?? 0;
          return deriveSlotStatus({
            isBlocked,
            hasConfirmedBooking: hasConfirmed,
            activeApplicationCount: activeCnt,
          });
        };

        if (
          isDayAvailableForMapCount({
            morning: calcStatus('MORNING'),
            afternoon: calcStatus('AFTERNOON'),
            evening: calcStatus('EVENING'),
          })
        ) {
          availableDays += 1;
        }
      }

      result.set(id, availableDays);
      this.cache.set(`monthly_avail:${resolvedMonth}:${todayKst}:venue:${id}`, availableDays, 60_000);
    }

    return result;
  }

  invalidateVenueScheduleCache(venueId?: number): void {
    if (venueId !== undefined) {
      this.cache.invalidatePrefix(`availability:venue:${venueId}:`);
    } else {
      this.cache.invalidatePrefix('availability:');
    }
    this.cache.invalidatePrefix('monthly_avail:');
    this.cache.invalidatePrefix('venues:search:');
    this.cache.invalidatePrefix('venues:map:');
  }
}

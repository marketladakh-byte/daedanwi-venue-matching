import {
  calculateBookingPrice,
  slotsOverlap,
  type TimeSlot,
  type VenueBaseRateDTO,
} from '@venue/shared';
import type { DbInstance } from '../db/connection.js';
import type { AuthenticatedUser } from '../middleware/auth.js';
import { conflict, forbidden, notFound } from '../middleware/errorHandler.js';
import { ScheduleService } from './schedule.service.js';

interface TourPlanRow {
  id: number;
  planner_id: number;
  title: string;
  description: string;
  created_at: string;
  updated_at: string;
}

interface TourStopRow {
  id: number;
  tour_plan_id: number;
  venue_id: number;
  slot_date: string;
  time_slot: TimeSlot;
  stop_order: number;
  linked_booking_id: number | null;
  notes: string;
  created_at: string;
  venue_name_ko: string;
  region_code: string;
  region_name_ko: string;
  sido_name: string;
  sigungu_name: string;
  total_seats: number;
  seat_tier: string;
  allow_late_night_work: number;
}

export class TourPlanService {
  constructor(
    private readonly db: DbInstance,
    private readonly scheduleService: ScheduleService,
  ) {}

  private assertPlanAccess(planId: number, user: AuthenticatedUser): TourPlanRow {
    const row = this.db
      .prepare('SELECT * FROM tour_plans WHERE id = ?')
      .get(planId) as TourPlanRow | undefined;
    if (!row) {
      throw notFound('투어 플랜을 찾을 수 없습니다.', 'TOUR_PLAN_NOT_FOUND');
    }
    if (user.role !== 'ADMIN' && row.planner_id !== user.id) {
      throw forbidden('본인의 투어 플랜만 접근할 수 있습니다.', 'FORBIDDEN');
    }
    return row;
  }

  private getHolidaysSet(): Set<string> {
    const rows = this.db
      .prepare('SELECT holiday_date FROM kr_holidays')
      .all() as Array<{ holiday_date: string }>;
    return new Set(rows.map((r) => r.holiday_date));
  }

  private loadStops(planId: number): TourStopRow[] {
    return this.db
      .prepare(
        `SELECT s.*, v.name_ko AS venue_name_ko, rz.code AS region_code, rz.name_ko AS region_name_ko,
                sr.sido_name, sr.sigungu_name, v.total_seats, v.seat_tier, v.allow_late_night_work
         FROM tour_plan_stops s
         JOIN venues v ON v.id = s.venue_id
         JOIN region_zones rz ON rz.id = v.region_zone_id
         JOIN sub_regions sr ON sr.id = v.sub_region_id
         WHERE s.tour_plan_id = ?
         ORDER BY s.slot_date ASC, s.stop_order ASC, s.id ASC`,
      )
      .all(planId) as TourStopRow[];
  }

  private formatPlan(row: TourPlanRow, stops?: TourStopRow[]): Record<string, unknown> {
    return {
      id: row.id,
      plannerId: row.planner_id,
      title: row.title,
      description: row.description,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(stops !== undefined
        ? {
            stops: stops.map((s) => ({
              id: s.id,
              tourPlanId: s.tour_plan_id,
              venueId: s.venue_id,
              venueNameKo: s.venue_name_ko,
              regionCode: s.region_code,
              regionNameKo: s.region_name_ko,
              subRegion: `${s.sido_name} ${s.sigungu_name}`,
              totalSeats: s.total_seats,
              seatTier: s.seat_tier,
              slotDate: s.slot_date,
              timeSlot: s.time_slot,
              stopOrder: s.stop_order,
              linkedBookingId: s.linked_booking_id,
              notes: s.notes,
              createdAt: s.created_at,
            })),
          }
        : {}),
    };
  }

  listPlans(user: AuthenticatedUser): Array<Record<string, unknown>> {
    const rows =
      user.role === 'ADMIN'
        ? (this.db
            .prepare('SELECT * FROM tour_plans ORDER BY updated_at DESC, id DESC')
            .all() as TourPlanRow[])
        : (this.db
            .prepare('SELECT * FROM tour_plans WHERE planner_id = ? ORDER BY updated_at DESC, id DESC')
            .all(user.id) as TourPlanRow[]);

    return rows.map((row) => {
      const stops = this.loadStops(row.id);
      return this.formatPlan(row, stops);
    });
  }

  createPlan(
    user: AuthenticatedUser,
    input: { title: string; description?: string | null },
  ): Record<string, unknown> {
    const res = this.db
      .prepare(
        `INSERT INTO tour_plans (planner_id, title, description)
         VALUES (?, ?, ?)`,
      )
      .run(user.id, input.title.trim(), (input.description ?? '').trim());

    const row = this.db
      .prepare('SELECT * FROM tour_plans WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as TourPlanRow;

    return this.formatPlan(row, []);
  }

  getPlan(planId: number, user: AuthenticatedUser): Record<string, unknown> {
    const row = this.assertPlanAccess(planId, user);
    const stops = this.loadStops(planId);
    return this.formatPlan(row, stops);
  }

  updatePlan(
    planId: number,
    user: AuthenticatedUser,
    input: { title?: string; description?: string | null },
  ): Record<string, unknown> {
    const existing = this.assertPlanAccess(planId, user);
    const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
    const nextDesc =
      input.description !== undefined ? (input.description ?? '').trim() : existing.description;

    this.db
      .prepare(
        `UPDATE tour_plans
         SET title = ?, description = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      )
      .run(nextTitle, nextDesc, planId);

    const updated = this.db
      .prepare('SELECT * FROM tour_plans WHERE id = ?')
      .get(planId) as TourPlanRow;
    return this.formatPlan(updated, this.loadStops(planId));
  }

  deletePlan(planId: number, user: AuthenticatedUser): { ok: true; deletedId: number } {
    this.assertPlanAccess(planId, user);
    this.db.prepare('DELETE FROM tour_plans WHERE id = ?').run(planId);
    return { ok: true, deletedId: planId };
  }

  addStop(
    planId: number,
    user: AuthenticatedUser,
    input: { venueId: number; slotDate: string; timeSlot: TimeSlot; notes?: string | null },
  ): Record<string, unknown> {
    this.assertPlanAccess(planId, user);

    const venue = this.db
      .prepare("SELECT id, approval_status, allow_late_night_work FROM venues WHERE id = ?")
      .get(input.venueId) as
      | { id: number; approval_status: string; allow_late_night_work: number }
      | undefined;

    if (!venue || venue.approval_status !== 'APPROVED') {
      throw notFound('승인된 공연장을 찾을 수 없습니다.', 'VENUE_NOT_FOUND');
    }

    const existing = this.db
      .prepare(
        `SELECT id FROM tour_plan_stops
         WHERE tour_plan_id = ? AND venue_id = ? AND slot_date = ? AND time_slot = ?`,
      )
      .get(planId, input.venueId, input.slotDate, input.timeSlot) as { id: number } | undefined;

    if (existing) {
      throw conflict('동일 공연장·날짜·시간대 일정이 이미 투어 플랜에 추가되어 있습니다.', 'DUPLICATE_TOUR_STOP');
    }

    const orderRow = this.db
      .prepare('SELECT COALESCE(MAX(stop_order), 0) AS max_order FROM tour_plan_stops WHERE tour_plan_id = ?')
      .get(planId) as { max_order: number };

    const res = this.db
      .prepare(
        `INSERT INTO tour_plan_stops (tour_plan_id, venue_id, slot_date, time_slot, stop_order, notes)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        planId,
        input.venueId,
        input.slotDate,
        input.timeSlot,
        orderRow.max_order + 1,
        (input.notes ?? '').trim(),
      );

    this.db
      .prepare(`UPDATE tour_plans SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`)
      .run(planId);

    const stopId = Number(res.lastInsertRowid);
    const stops = this.loadStops(planId);
    const stop = stops.find((s) => s.id === stopId)!;
    return {
      id: stop.id,
      tourPlanId: stop.tour_plan_id,
      venueId: stop.venue_id,
      venueNameKo: stop.venue_name_ko,
      regionCode: stop.region_code,
      regionNameKo: stop.region_name_ko,
      subRegion: `${stop.sido_name} ${stop.sigungu_name}`,
      slotDate: stop.slot_date,
      timeSlot: stop.time_slot,
      stopOrder: stop.stop_order,
      notes: stop.notes,
      createdAt: stop.created_at,
    };
  }

  removeStop(planId: number, stopId: number, user: AuthenticatedUser): { ok: true; deletedStopId: number } {
    this.assertPlanAccess(planId, user);
    const res = this.db
      .prepare('DELETE FROM tour_plan_stops WHERE id = ? AND tour_plan_id = ?')
      .run(stopId, planId);
    if (res.changes === 0) {
      throw notFound('투어 플랜 일정을 찾을 수 없습니다.', 'TOUR_STOP_NOT_FOUND');
    }
    this.db
      .prepare(`UPDATE tour_plans SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`)
      .run(planId);
    return { ok: true, deletedStopId: stopId };
  }

  comparePlan(planId: number, user: AuthenticatedUser): {
    plan: Record<string, unknown>;
    stops: Array<Record<string, unknown>>;
    venues: Array<Record<string, unknown>>;
    dates: string[];
    grid: Array<{
      venueId: number;
      venueNameKo: string;
      regionCode: string;
      regionNameKo: string;
      days: Record<string, Record<TimeSlot, { status: string; queueCount: number; blockSource: string; blockTitle: string | null }>>;
    }>;
    conflicts: Array<{
      type: 'DATE_TIME_OVERLAP';
      slotDate: string;
      stopIds: number[];
      venueIds: number[];
      message: string;
    }>;
    unavailableStops: Array<{
      stopId: number;
      venueId: number;
      venueNameKo: string;
      slotDate: string;
      timeSlot: TimeSlot;
      currentStatus: string;
      blockSource: string;
      blockTitle: string | null;
      reason: string;
    }>;
    estimatedTotalKrw: number;
  } {
    const planRow = this.assertPlanAccess(planId, user);
    const stops = this.loadStops(planId);

    const uniqueVenueMap = new Map<number, TourStopRow>();
    const dateSet = new Set<string>();
    for (const s of stops) {
      if (!uniqueVenueMap.has(s.venue_id)) {
        uniqueVenueMap.set(s.venue_id, s);
      }
      dateSet.add(s.slot_date);
    }

    const dates = Array.from(dateSet).sort();
    const minDate = dates[0];
    const maxDate = dates[dates.length - 1];

    const availabilityByVenue = new Map<
      number,
      Map<string, Record<TimeSlot, { status: string; queueCount: number; blockSource: string; blockTitle: string | null }>>
    >();

    const grid: Array<{
      venueId: number;
      venueNameKo: string;
      regionCode: string;
      regionNameKo: string;
      days: Record<string, Record<TimeSlot, { status: string; queueCount: number; blockSource: string; blockTitle: string | null }>>;
    }> = [];

    if (dates.length > 0 && minDate && maxDate) {
      for (const [venueId, sample] of uniqueVenueMap.entries()) {
        const avail = this.scheduleService.getVenueAvailability(venueId, minDate, maxDate, {
          bypassCache: true,
        });
        const dayMap = new Map<
          string,
          Record<TimeSlot, { status: string; queueCount: number; blockSource: string; blockTitle: string | null }>
        >();
        const daysObj: Record<
          string,
          Record<TimeSlot, { status: string; queueCount: number; blockSource: string; blockTitle: string | null }>
        > = {};

        for (const d of avail.days) {
          if (!dateSet.has(d.date)) continue;
          const simplified = {
            MORNING: {
              status: d.slots.MORNING.status,
              queueCount: d.slots.MORNING.queueCount,
              blockSource: d.slots.MORNING.blockSource,
              blockTitle: d.slots.MORNING.blockTitle,
            },
            AFTERNOON: {
              status: d.slots.AFTERNOON.status,
              queueCount: d.slots.AFTERNOON.queueCount,
              blockSource: d.slots.AFTERNOON.blockSource,
              blockTitle: d.slots.AFTERNOON.blockTitle,
            },
            EVENING: {
              status: d.slots.EVENING.status,
              queueCount: d.slots.EVENING.queueCount,
              blockSource: d.slots.EVENING.blockSource,
              blockTitle: d.slots.EVENING.blockTitle,
            },
            LATE_NIGHT_SETUP: {
              status: d.slots.LATE_NIGHT_SETUP.status,
              queueCount: d.slots.LATE_NIGHT_SETUP.queueCount,
              blockSource: d.slots.LATE_NIGHT_SETUP.blockSource,
              blockTitle: d.slots.LATE_NIGHT_SETUP.blockTitle,
            },
            FULL_DAY: {
              status: d.slots.FULL_DAY.status,
              queueCount: d.slots.FULL_DAY.queueCount,
              blockSource: d.slots.FULL_DAY.blockSource,
              blockTitle: d.slots.FULL_DAY.blockTitle,
            },
          };
          dayMap.set(d.date, simplified);
          daysObj[d.date] = simplified;
        }
        availabilityByVenue.set(venueId, dayMap);
        grid.push({
          venueId,
          venueNameKo: sample.venue_name_ko,
          regionCode: sample.region_code,
          regionNameKo: sample.region_name_ko,
          days: daysObj,
        });
      }
    }

    // Detect overlapping stops on the same date across venues or same venue
    const conflicts: Array<{
      type: 'DATE_TIME_OVERLAP';
      slotDate: string;
      stopIds: number[];
      venueIds: number[];
      message: string;
    }> = [];
    for (let i = 0; i < stops.length; i += 1) {
      for (let j = i + 1; j < stops.length; j += 1) {
        const a = stops[i];
        const b = stops[j];
        if (a.slot_date === b.slot_date && slotsOverlap(a.time_slot, b.time_slot)) {
          conflicts.push({
            type: 'DATE_TIME_OVERLAP',
            slotDate: a.slot_date,
            stopIds: [a.id, b.id],
            venueIds: [a.venue_id, b.venue_id],
            message: `${a.slot_date} 일정 충돌: ${a.venue_name_ko}(${a.time_slot}) ↔ ${b.venue_name_ko}(${b.time_slot})`,
          });
        }
      }
    }

    // Detect stale/unavailable stops (now OCCUPIED or late-night disallowed) & compute estimated total cost
    const holidays = this.getHolidaysSet();
    const baseRatesByVenue = new Map<number, VenueBaseRateDTO[]>();
    for (const venueId of uniqueVenueMap.keys()) {
      const rateRows = this.db
        .prepare('SELECT day_type, time_slot, price_krw FROM venue_base_rates WHERE venue_id = ?')
        .all(venueId) as Array<{
        day_type: VenueBaseRateDTO['dayType'];
        time_slot: VenueBaseRateDTO['timeSlot'];
        price_krw: number;
      }>;
      baseRatesByVenue.set(
        venueId,
        rateRows.map((r) => ({
          dayType: r.day_type,
          timeSlot: r.time_slot,
          priceKrw: r.price_krw,
        })),
      );
    }

    const unavailableStops: Array<{
      stopId: number;
      venueId: number;
      venueNameKo: string;
      slotDate: string;
      timeSlot: TimeSlot;
      currentStatus: string;
      blockSource: string;
      blockTitle: string | null;
      reason: string;
    }> = [];

    let estimatedTotalKrw = 0;

    const enrichedStops = stops.map((s) => {
      const slotInfo = availabilityByVenue.get(s.venue_id)?.get(s.slot_date)?.[s.time_slot];
      const currentStatus = slotInfo?.status ?? 'AVAILABLE';
      const blockSource = slotInfo?.blockSource ?? 'NONE';
      const blockTitle = slotInfo?.blockTitle ?? null;

      let estimatedPriceKrw = 0;
      const rates = baseRatesByVenue.get(s.venue_id) ?? [];
      try {
        const calc = calculateBookingPrice({
          baseRates: rates,
          slots: [{ slotDate: s.slot_date, timeSlot: s.time_slot }],
          holidays,
        });
        estimatedPriceKrw = calc.baseFeeKrw;
        estimatedTotalKrw += estimatedPriceKrw;
      } catch {
        // Ignore if rate missing
      }

      if (currentStatus === 'OCCUPIED') {
        unavailableStops.push({
          stopId: s.id,
          venueId: s.venue_id,
          venueNameKo: s.venue_name_ko,
          slotDate: s.slot_date,
          timeSlot: s.time_slot,
          currentStatus,
          blockSource,
          blockTitle,
          reason:
            blockSource === 'HOUSE_EVENT'
              ? `공연장 자체 기획공연(${blockTitle ?? '차단'})으로 대관 불가`
              : blockSource === 'MAINTENANCE'
                ? `시설 점검(${blockTitle ?? '차단'})으로 대관 불가`
                : '다른 대관이 최종 확정되어 대관 불가(점유)',
        });
      } else if (s.time_slot === 'LATE_NIGHT_SETUP' && s.allow_late_night_work !== 1) {
        unavailableStops.push({
          stopId: s.id,
          venueId: s.venue_id,
          venueNameKo: s.venue_name_ko,
          slotDate: s.slot_date,
          timeSlot: s.time_slot,
          currentStatus: 'OCCUPIED',
          blockSource: 'POLICY_RESTRICTED',
          blockTitle: '심야 작업 불가',
          reason: '해당 공연장은 심야 셋업 작업을 허용하지 않습니다.',
        });
      }

      return {
        id: s.id,
        tourPlanId: s.tour_plan_id,
        venueId: s.venue_id,
        venueNameKo: s.venue_name_ko,
        regionCode: s.region_code,
        regionNameKo: s.region_name_ko,
        subRegion: `${s.sido_name} ${s.sigungu_name}`,
        slotDate: s.slot_date,
        timeSlot: s.time_slot,
        stopOrder: s.stop_order,
        linkedBookingId: s.linked_booking_id,
        notes: s.notes,
        currentStatus,
        blockSource,
        blockTitle,
        queueCount: slotInfo?.queueCount ?? 0,
        estimatedPriceKrw,
      };
    });

    const venues = Array.from(uniqueVenueMap.values()).map((s) => ({
      id: s.venue_id,
      nameKo: s.venue_name_ko,
      regionCode: s.region_code,
      regionNameKo: s.region_name_ko,
      subRegion: `${s.sido_name} ${s.sigungu_name}`,
      totalSeats: s.total_seats,
      seatTier: s.seat_tier,
    }));

    return {
      plan: this.formatPlan(planRow),
      stops: enrichedStops,
      venues,
      dates,
      grid,
      conflicts,
      unavailableStops,
      estimatedTotalKrw,
    };
  }
}

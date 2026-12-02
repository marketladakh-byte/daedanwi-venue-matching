import fs from 'node:fs';
import path from 'node:path';
import {
  getCurrentMonthKst,
  getTodayKst,
  type SeatTier,
  type VenueAncillaryFeeDTO,
  type VenueBaseRateDTO,
  type VenueEquipmentDTO,
  type VenueMapQuery,
  type VenueSearchQuery,
} from '@venue/shared';
import type { CacheStore } from '../adapters/cache.js';
import type { AppConfig } from '../config/env.js';
import type { DbInstance } from '../db/connection.js';
import type { AuthenticatedUser } from '../middleware/auth.js';
import { badRequest, notFound } from '../middleware/errorHandler.js';
import { ScheduleService, getMonthDateRange } from './schedule.service.js';

interface RegionZoneRow {
  id: number;
  code: string;
  name_ko: string;
  display_order: number;
  center_lat: number;
  center_lng: number;
  svg_meta_json: string;
  is_active: number;
}

interface SubRegionRow {
  id: number;
  zone_id: number;
  sido_name: string;
  sigungu_name: string;
  admin_code: string | null;
  lat: number;
  lng: number;
  is_active: number;
}

interface VenueRow {
  id: number;
  partner_id: number;
  region_zone_id: number;
  sub_region_id: number;
  region_code: string;
  region_name_ko: string;
  sido_name: string;
  sigungu_name: string;
  name_ko: string;
  name_en: string;
  road_address: string;
  detail_address: string;
  latitude: number;
  longitude: number;
  venue_type: string;
  genres_json: string;
  description: string;
  total_seats: number;
  seat_tier: SeatTier;
  seat_floor_breakdown_json: string;
  has_accessible_seats: number;
  wheelchair_seats: number;
  stage_type: string;
  stage_width_m: number;
  stage_depth_m: number;
  stage_height_m: number;
  batten_count: number;
  loading_dock_height_m: number | null;
  loading_dock_width_m: number | null;
  has_freight_elevator: number | null;
  parking_capacity: number | null;
  dressing_room_count: number;
  dressing_room_capacity: number;
  has_rehearsal_room: number;
  rehearsal_room_detail: string | null;
  has_lobby: number;
  sound_equipment_json: string | null;
  lighting_equipment_json: string | null;
  video_equipment_json: string | null;
  equipment_spec_pdf_path: string | null;
  equipment_spec_pdf_name: string | null;
  allow_late_night_work: number;
  noise_restriction: string;
  allow_fire_pyro: number;
  allow_confetti: number;
  allow_food_beverage: number;
  rental_policy_text: string;
  payment_deadline_business_days: number;
  deposit_rate_pct: number;
  approval_status: string;
  approval_reason: string | null;
  created_at: string;
  updated_at: string;
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeEquipmentList(
  soundJson: string | null,
  lightingJson: string | null,
  videoJson: string | null,
): {
  equipment: VenueEquipmentDTO[];
  soundEquipment: unknown;
  lightingEquipment: unknown;
  videoEquipment: unknown;
} {
  const soundRaw = safeParseJson<unknown>(soundJson, null);
  const lightingRaw = safeParseJson<unknown>(lightingJson, null);
  const videoRaw = safeParseJson<unknown>(videoJson, null);

  const equipment: VenueEquipmentDTO[] = [];
  const pushItems = (category: 'SOUND' | 'LIGHTING' | 'VIDEO', raw: unknown): void => {
    if (!raw) return;
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'string') {
          equipment.push({ category, name: item, spec: item });
        } else if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          equipment.push({
            category,
            name: String(rec.name ?? rec.model ?? rec.item ?? category),
            spec: String(rec.spec ?? rec.detail ?? rec.description ?? rec.name ?? ''),
            quantity: typeof rec.quantity === 'number' ? rec.quantity : undefined,
            feeKrw: typeof rec.feeKrw === 'number' ? rec.feeKrw : undefined,
          });
        }
      }
    } else if (typeof raw === 'string' && raw.trim().length > 0) {
      equipment.push({ category, name: raw.trim(), spec: raw.trim() });
    } else if (typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        equipment.push({ category, name: k, spec: String(v ?? '') });
      }
    }
  };

  pushItems('SOUND', soundRaw);
  pushItems('LIGHTING', lightingRaw);
  pushItems('VIDEO', videoRaw);

  return {
    equipment,
    soundEquipment: soundRaw,
    lightingEquipment: lightingRaw,
    videoEquipment: videoRaw,
  };
}

export class VenueService {
  constructor(
    private readonly db: DbInstance,
    private readonly cache: CacheStore,
    private readonly config: AppConfig,
    private readonly scheduleService: ScheduleService,
  ) {}

  listRegions(): Array<{
    id: number;
    code: string;
    nameKo: string;
    displayOrder: number;
    centerLat: number;
    centerLng: number;
    isActive: boolean;
    subRegions: Array<{
      id: number;
      zoneId: number;
      sidoName: string;
      sigunguName: string;
      adminCode: string | null;
      lat: number;
      lng: number;
    }>;
  }> {
    const cacheKey = 'regions:all';
    const cached = this.cache.get<ReturnType<VenueService['listRegions']>>(cacheKey);
    if (cached !== undefined && !(cached instanceof Promise)) {
      return cached;
    }

    const zones = this.db
      .prepare(
        `SELECT id, code, name_ko, display_order, center_lat, center_lng, svg_meta_json, is_active
         FROM region_zones
         WHERE is_active = 1
         ORDER BY display_order ASC, id ASC`,
      )
      .all() as RegionZoneRow[];

    const subs = this.db
      .prepare(
        `SELECT id, zone_id, sido_name, sigungu_name, admin_code, lat, lng, is_active
         FROM sub_regions
         WHERE is_active = 1
         ORDER BY sido_name ASC, sigungu_name ASC`,
      )
      .all() as SubRegionRow[];

    const subsByZone = new Map<number, SubRegionRow[]>();
    for (const s of subs) {
      let arr = subsByZone.get(s.zone_id);
      if (!arr) {
        arr = [];
        subsByZone.set(s.zone_id, arr);
      }
      arr.push(s);
    }

    const regions = zones.map((z) => ({
      id: z.id,
      code: z.code,
      nameKo: z.name_ko,
      displayOrder: z.display_order,
      centerLat: z.center_lat,
      centerLng: z.center_lng,
      isActive: z.is_active === 1,
      subRegions: (subsByZone.get(z.id) ?? []).map((s) => ({
        id: s.id,
        zoneId: s.zone_id,
        sido: s.sido_name,
        sigungu: s.sigungu_name,
        sidoName: s.sido_name,
        sigunguName: s.sigungu_name,
        adminCode: s.admin_code,
        lat: s.lat,
        lng: s.lng,
      })),
    }));

    this.cache.set(cacheKey, regions, 300_000);
    return regions;
  }

  private getMinBaseFeeMap(venueIds: readonly number[]): Map<number, number> {
    const map = new Map<number, number>();
    if (venueIds.length === 0) return map;
    const placeholders = venueIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT venue_id, MIN(price_krw) AS min_price
         FROM venue_base_rates
         WHERE venue_id IN (${placeholders})
           AND time_slot IN ('MORNING', 'AFTERNOON', 'EVENING')
         GROUP BY venue_id`,
      )
      .all(...venueIds) as Array<{ venue_id: number; min_price: number }>;
    for (const r of rows) {
      map.set(r.venue_id, r.min_price);
    }
    return map;
  }

  private filterByDateRangeAvailability(
    venueIds: number[],
    dateFrom: string,
    dateTo: string,
  ): Set<number> {
    const availableSet = new Set<number>();
    for (const id of venueIds) {
      const avail = this.scheduleService.getVenueAvailability(id, dateFrom, dateTo);
      const hasAnyAvailable = avail.days.some(
        (d) =>
          d.slots.MORNING.status === 'AVAILABLE' ||
          d.slots.AFTERNOON.status === 'AVAILABLE' ||
          d.slots.EVENING.status === 'AVAILABLE',
      );
      if (hasAnyAvailable) {
        availableSet.add(id);
      }
    }
    return availableSet;
  }

  searchVenues(query: VenueSearchQuery): {
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  } {
    const cacheKey = `venues:search:${JSON.stringify(query)}`;
    const cached = this.cache.get<ReturnType<VenueService['searchVenues']>>(cacheKey);
    if (cached !== undefined && !(cached instanceof Promise)) {
      return cached;
    }

    const where: string[] = ["v.approval_status = 'APPROVED'"];
    const params: unknown[] = [];

    if (query.region) {
      const validRegion = this.db
        .prepare('SELECT id FROM region_zones WHERE is_active = 1 AND (code = ? OR name_ko = ?)')
        .get(query.region, query.region);
      if (!validRegion) {
        throw badRequest(`유효하지 않은 권역 코드입니다: ${query.region}`, 'INVALID_REGION');
      }
      where.push('(rz.code = ? OR rz.name_ko = ?)');
      params.push(query.region, query.region);
    }
    if (query.sido) {
      where.push('sr.sido_name LIKE ?');
      params.push(`%${query.sido}%`);
    }
    if (query.sigungu) {
      where.push('(sr.sigungu_name LIKE ? OR v.road_address LIKE ?)');
      params.push(`%${query.sigungu}%`, `%${query.sigungu}%`);
    }
    if (query.seatTier && query.seatTier.length > 0) {
      const ph = query.seatTier.map(() => '?').join(', ');
      where.push(`v.seat_tier IN (${ph})`);
      params.push(...query.seatTier);
    }
    if (query.venueType) {
      where.push('v.venue_type = ?');
      params.push(query.venueType);
    }
    if (query.q) {
      const like = `%${query.q}%`;
      where.push(
        '(v.name_ko LIKE ? OR v.name_en LIKE ? OR v.road_address LIKE ? OR v.description LIKE ? OR sr.sido_name LIKE ? OR sr.sigungu_name LIKE ? OR v.genres_json LIKE ?)',
      );
      params.push(like, like, like, like, like, like, like);
    }

    const rows = this.db
      .prepare(
        `SELECT v.*, rz.code AS region_code, rz.name_ko AS region_name_ko,
                sr.sido_name, sr.sigungu_name
         FROM venues v
         JOIN region_zones rz ON rz.id = v.region_zone_id
         JOIN sub_regions sr ON sr.id = v.sub_region_id
         WHERE ${where.join(' AND ')}
         ORDER BY v.id ASC`,
      )
      .all(...params) as VenueRow[];

    let filteredRows = rows;
    if (query.dateFrom || query.dateTo) {
      const from = query.dateFrom ?? query.dateTo!;
      const to = query.dateTo ?? query.dateFrom!;
      const availIds = this.filterByDateRangeAvailability(
        rows.map((r) => r.id),
        from,
        to,
      );
      filteredRows = rows.filter((r) => availIds.has(r.id));
    }

    const ids = filteredRows.map((r) => r.id);
    const month = query.month ?? getCurrentMonthKst();
    const monthlyAvailMap = this.scheduleService.getMonthlyAvailableDaysMap(ids, month);
    const minFeeMap = this.getMinBaseFeeMap(ids);

    const mapped = filteredRows.map((r) => ({
      id: r.id,
      partnerId: r.partner_id,
      regionZoneId: r.region_zone_id,
      regionCode: r.region_code,
      regionNameKo: r.region_name_ko,
      subRegionId: r.sub_region_id,
      sido: r.sido_name,
      sigungu: r.sigungu_name,
      subRegion: `${r.sido_name} ${r.sigungu_name}`,
      nameKo: r.name_ko,
      nameEn: r.name_en,
      roadAddress: r.road_address,
      detailAddress: r.detail_address,
      lat: r.latitude,
      lng: r.longitude,
      latitude: r.latitude,
      longitude: r.longitude,
      venueType: r.venue_type,
      genres: safeParseJson<string[]>(r.genres_json, []),
      description: r.description,
      totalSeats: r.total_seats,
      seatTier: r.seat_tier,
      stageType: r.stage_type,
      stageWidthM: r.stage_width_m,
      stageDepthM: r.stage_depth_m,
      stageHeightM: r.stage_height_m,
      battenCount: r.batten_count,
      allowLateNightWork: r.allow_late_night_work === 1,
      approvalStatus: r.approval_status,
      monthlyAvailableDays: monthlyAvailMap.get(r.id) ?? 0,
      minBaseFeeKrw: minFeeMap.get(r.id) ?? 0,
    }));

    switch (query.sort) {
      case 'seats_desc':
        mapped.sort((a, b) => b.totalSeats - a.totalSeats || a.id - b.id);
        break;
      case 'seats_asc':
        mapped.sort((a, b) => a.totalSeats - b.totalSeats || a.id - b.id);
        break;
      case 'price_asc':
        mapped.sort((a, b) => a.minBaseFeeKrw - b.minBaseFeeKrw || a.id - b.id);
        break;
      case 'price_desc':
        mapped.sort((a, b) => b.minBaseFeeKrw - a.minBaseFeeKrw || a.id - b.id);
        break;
      case 'available_desc':
        mapped.sort((a, b) => b.monthlyAvailableDays - a.monthlyAvailableDays || a.id - b.id);
        break;
      case 'recommended':
      default:
        mapped.sort((a, b) => a.id - b.id);
        break;
    }

    const total = mapped.length;
    const offset = (query.page - 1) * query.limit;
    const items = mapped.slice(offset, offset + query.limit);

    const result = {
      items,
      total,
      page: query.page,
      limit: query.limit,
    };

    this.cache.set(cacheKey, result, 30_000);
    return result;
  }

  getMapData(query: VenueMapQuery): {
    month: string;
    regionSummary: Array<{
      code: string;
      nameKo: string;
      venueCount: number;
      totalAvailableDays: number;
      centerLat: number;
      centerLng: number;
    }>;
    pins: Array<{
      id: number;
      nameKo: string;
      nameEn: string;
      regionCode: string;
      regionNameKo: string;
      subRegion: string;
      sido: string;
      sigungu: string;
      seatTier: SeatTier;
      totalSeats: number;
      venueType: string;
      lat: number;
      lng: number;
      latitude: number;
      longitude: number;
      monthlyAvailableDays: number;
      minBaseFeeKrw: number;
    }>;
  } {
    const { month } = getMonthDateRange(query.month);
    const cacheKey = `venues:map:${month}:${JSON.stringify(query)}`;
    const cached = this.cache.get<ReturnType<VenueService['getMapData']>>(cacheKey);
    if (cached !== undefined && !(cached instanceof Promise)) {
      return cached;
    }

    const zones = this.db
      .prepare(
        `SELECT id, code, name_ko, display_order, center_lat, center_lng
         FROM region_zones
         WHERE is_active = 1
         ORDER BY display_order ASC, id ASC`,
      )
      .all() as Array<{
      id: number;
      code: string;
      name_ko: string;
      display_order: number;
      center_lat: number;
      center_lng: number;
    }>;

    const where: string[] = ["v.approval_status = 'APPROVED'"];
    const params: unknown[] = [];

    if (query.region) {
      const validRegion = zones.some((z) => z.code === query.region || z.name_ko === query.region);
      if (!validRegion) {
        throw badRequest(`유효하지 않은 권역 코드입니다: ${query.region}`, 'INVALID_REGION');
      }
      where.push('(rz.code = ? OR rz.name_ko = ?)');
      params.push(query.region, query.region);
    }
    if (query.seatTier && query.seatTier.length > 0) {
      const ph = query.seatTier.map(() => '?').join(', ');
      where.push(`v.seat_tier IN (${ph})`);
      params.push(...query.seatTier);
    }
    if (query.venueType) {
      where.push('v.venue_type = ?');
      params.push(query.venueType);
    }
    if (query.q) {
      const like = `%${query.q}%`;
      where.push(
        '(v.name_ko LIKE ? OR v.name_en LIKE ? OR v.road_address LIKE ? OR sr.sido_name LIKE ? OR sr.sigungu_name LIKE ?)',
      );
      params.push(like, like, like, like, like);
    }
    if (query.swLat !== undefined) {
      where.push('v.latitude >= ?');
      params.push(query.swLat);
    }
    if (query.neLat !== undefined) {
      where.push('v.latitude <= ?');
      params.push(query.neLat);
    }
    if (query.swLng !== undefined) {
      where.push('v.longitude >= ?');
      params.push(query.swLng);
    }
    if (query.neLng !== undefined) {
      where.push('v.longitude <= ?');
      params.push(query.neLng);
    }

    const rows = this.db
      .prepare(
        `SELECT v.id, v.name_ko, v.name_en, v.seat_tier, v.total_seats, v.venue_type,
                v.latitude, v.longitude,
                rz.code AS region_code, rz.name_ko AS region_name_ko,
                sr.sido_name, sr.sigungu_name
         FROM venues v
         JOIN region_zones rz ON rz.id = v.region_zone_id
         JOIN sub_regions sr ON sr.id = v.sub_region_id
         WHERE ${where.join(' AND ')}
         ORDER BY v.id ASC`,
      )
      .all(...params) as Array<{
      id: number;
      name_ko: string;
      name_en: string;
      seat_tier: SeatTier;
      total_seats: number;
      venue_type: string;
      latitude: number;
      longitude: number;
      region_code: string;
      region_name_ko: string;
      sido_name: string;
      sigungu_name: string;
    }>;

    const ids = rows.map((r) => r.id);
    const monthlyAvailMap = this.scheduleService.getMonthlyAvailableDaysMap(ids, month);
    const minFeeMap = this.getMinBaseFeeMap(ids);

    const pins = rows.map((r) => ({
      id: r.id,
      nameKo: r.name_ko,
      nameEn: r.name_en,
      regionCode: r.region_code,
      regionNameKo: r.region_name_ko,
      subRegion: `${r.sido_name} ${r.sigungu_name}`,
      sido: r.sido_name,
      sigungu: r.sigungu_name,
      seatTier: r.seat_tier,
      totalSeats: r.total_seats,
      venueType: r.venue_type,
      lat: r.latitude,
      lng: r.longitude,
      latitude: r.latitude,
      longitude: r.longitude,
      monthlyAvailableDays: monthlyAvailMap.get(r.id) ?? 0,
      minBaseFeeKrw: minFeeMap.get(r.id) ?? 0,
    }));

    // Always compute regionSummary across all active zones
    const summaryMap = new Map<string, { venueCount: number; totalAvailableDays: number }>();
    for (const z of zones) {
      summaryMap.set(z.code, { venueCount: 0, totalAvailableDays: 0 });
    }
    for (const pin of pins) {
      const entry = summaryMap.get(pin.regionCode);
      if (entry) {
        entry.venueCount += 1;
        entry.totalAvailableDays += pin.monthlyAvailableDays;
      }
    }

    const CORE_MAP_CODES = new Set([
      'CAPITAL',
      'CHUNGCHEONG',
      'HONAM',
      'YEONGNAM',
      'GANGWON_JEJU',
    ]);

    const regionSummary = zones
      .filter((z) => CORE_MAP_CODES.has(z.code) || (summaryMap.get(z.code)?.venueCount ?? 0) > 0)
      .map((z) => {
        const s = summaryMap.get(z.code) ?? { venueCount: 0, totalAvailableDays: 0 };
        return {
          code: z.code,
          nameKo: z.name_ko,
          venueCount: s.venueCount,
          totalAvailableDays: s.totalAvailableDays,
          centerLat: z.center_lat,
          centerLng: z.center_lng,
        };
      });

    const result = {
      month,
      regionSummary,
      pins,
    };

    this.cache.set(cacheKey, result, 30_000);
    return result;
  }

  getVenueDetail(
    venueId: number,
    viewer?: AuthenticatedUser,
    opts?: { incrementView?: boolean },
  ): Record<string, unknown> {
    const row = this.db
      .prepare(
        `SELECT v.*, rz.code AS region_code, rz.name_ko AS region_name_ko,
                sr.sido_name, sr.sigungu_name
         FROM venues v
         JOIN region_zones rz ON rz.id = v.region_zone_id
         JOIN sub_regions sr ON sr.id = v.sub_region_id
         WHERE v.id = ?`,
      )
      .get(venueId) as VenueRow | undefined;

    if (!row) {
      throw notFound('공연장을 찾을 수 없습니다.', 'VENUE_NOT_FOUND');
    }

    const canViewUnapproved =
      viewer !== undefined &&
      (viewer.role === 'ADMIN' || (viewer.role === 'PARTNER' && viewer.id === row.partner_id));

    if (row.approval_status !== 'APPROVED' && !canViewUnapproved) {
      throw notFound('승인되지 않은 공연장입니다.', 'VENUE_NOT_FOUND');
    }

    if (opts?.incrementView !== false && row.approval_status === 'APPROVED') {
      const todayKst = getTodayKst();
      this.db
        .prepare(
          `INSERT INTO venue_daily_views (venue_id, view_date, view_count)
           VALUES (?, ?, 1)
           ON CONFLICT(venue_id, view_date) DO UPDATE SET view_count = view_count + 1`,
        )
        .run(venueId, todayKst);
    }

    const baseRates = this.db
      .prepare(
        `SELECT id, day_type, time_slot, price_krw
         FROM venue_base_rates
         WHERE venue_id = ?
         ORDER BY day_type ASC, time_slot ASC`,
      )
      .all(venueId) as Array<{
      id: number;
      day_type: VenueBaseRateDTO['dayType'];
      time_slot: VenueBaseRateDTO['timeSlot'];
      price_krw: number;
    }>;

    const ancillaryFees = this.db
      .prepare(
        `SELECT id, category, item_name, unit_type, unit_price_krw, is_required
         FROM venue_ancillary_fees
         WHERE venue_id = ? AND is_active = 1
         ORDER BY id ASC`,
      )
      .all(venueId) as Array<{
      id: number;
      category: VenueAncillaryFeeDTO['category'];
      item_name: string;
      unit_type: VenueAncillaryFeeDTO['unitType'];
      unit_price_krw: number;
      is_required: number;
    }>;

    const totalViewsRow = this.db
      .prepare('SELECT COALESCE(SUM(view_count), 0) AS total FROM venue_daily_views WHERE venue_id = ?')
      .get(venueId) as { total: number };

    const monthlyAvailMap = this.scheduleService.getMonthlyAvailableDaysMap([venueId]);
    const equip = normalizeEquipmentList(
      row.sound_equipment_json,
      row.lighting_equipment_json,
      row.video_equipment_json,
    );

    const mappedBaseRates = baseRates.map((r) => ({
      id: r.id,
      dayType: r.day_type,
      timeSlot: r.time_slot,
      priceKrw: r.price_krw,
    }));

    const corePrices = mappedBaseRates
      .filter((r) => r.timeSlot === 'MORNING' || r.timeSlot === 'AFTERNOON' || r.timeSlot === 'EVENING')
      .map((r) => r.priceKrw);
    const minBaseFeeKrw = corePrices.length > 0 ? Math.min(...corePrices) : 0;

    return {
      id: row.id,
      partnerId: row.partner_id,
      regionZoneId: row.region_zone_id,
      regionCode: row.region_code,
      regionNameKo: row.region_name_ko,
      subRegionId: row.sub_region_id,
      sido: row.sido_name,
      sigungu: row.sigungu_name,
      subRegion: `${row.sido_name} ${row.sigungu_name}`,
      nameKo: row.name_ko,
      nameEn: row.name_en,
      roadAddress: row.road_address,
      detailAddress: row.detail_address,
      lat: row.latitude,
      lng: row.longitude,
      latitude: row.latitude,
      longitude: row.longitude,
      venueType: row.venue_type,
      genres: safeParseJson<string[]>(row.genres_json, []),
      description: row.description,
      totalSeats: row.total_seats,
      seatTier: row.seat_tier,
      seatFloorBreakdown: safeParseJson<Record<string, number>>(row.seat_floor_breakdown_json, {}),
      hasAccessibleSeats: row.has_accessible_seats === 1,
      wheelchairSeats: row.wheelchair_seats,
      stageType: row.stage_type,
      stageWidthM: row.stage_width_m,
      stageDepthM: row.stage_depth_m,
      stageHeightM: row.stage_height_m,
      battenCount: row.batten_count,
      loadingDockHeightM: row.loading_dock_height_m,
      loadingDockWidthM: row.loading_dock_width_m,
      hasFreightElevator: row.has_freight_elevator === null ? null : row.has_freight_elevator === 1,
      parkingCapacity: row.parking_capacity,
      dressingRoomCount: row.dressing_room_count,
      dressingRoomCapacity: row.dressing_room_capacity,
      hasRehearsalRoom: row.has_rehearsal_room === 1,
      rehearsalRoomDetail: row.rehearsal_room_detail,
      hasLobby: row.has_lobby === 1,
      equipment: equip.equipment,
      soundEquipment: equip.soundEquipment,
      lightingEquipment: equip.lightingEquipment,
      videoEquipment: equip.videoEquipment,
      hasEquipmentPdf: Boolean(row.equipment_spec_pdf_path),
      equipmentSpecPdfName: row.equipment_spec_pdf_name,
      equipmentPdfUrl: row.equipment_spec_pdf_path ? `/api/venues/${row.id}/equipment-pdf` : null,
      allowLateNightWork: row.allow_late_night_work === 1,
      noiseRestriction: row.noise_restriction,
      allowFirePyro: row.allow_fire_pyro === 1,
      allowConfetti: row.allow_confetti === 1,
      allowFoodBeverage: row.allow_food_beverage === 1,
      rentalPolicyText: row.rental_policy_text,
      paymentDeadlineBusinessDays: row.payment_deadline_business_days,
      depositRatePct: row.deposit_rate_pct,
      restrictions: {
        allowLateNightWork: row.allow_late_night_work === 1,
        noiseRestriction: row.noise_restriction,
        allowFirePyro: row.allow_fire_pyro === 1,
        allowConfetti: row.allow_confetti === 1,
        allowFoodBeverage: row.allow_food_beverage === 1,
        rentalPolicyText: row.rental_policy_text,
        paymentDeadlineBusinessDays: row.payment_deadline_business_days,
        depositRatePct: row.deposit_rate_pct,
      },
      baseRates: mappedBaseRates,
      ancillaryFees: ancillaryFees.map((f) => ({
        id: f.id,
        category: f.category,
        itemName: f.item_name,
        unitType: f.unit_type,
        unitPriceKrw: f.unit_price_krw,
        isRequired: f.is_required === 1,
      })),
      approvalStatus: row.approval_status,
      approvalReason: row.approval_reason,
      monthlyAvailableDays: monthlyAvailMap.get(venueId) ?? 0,
      minBaseFeeKrw,
      viewCount: totalViewsRow.total,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  getEquipmentPdf(
    venueId: number,
    viewer?: AuthenticatedUser,
  ): { filePath: string; originalName: string } {
    const row = this.db
      .prepare(
        `SELECT id, partner_id, approval_status, equipment_spec_pdf_path, equipment_spec_pdf_name
         FROM venues WHERE id = ?`,
      )
      .get(venueId) as
      | {
          id: number;
          partner_id: number;
          approval_status: string;
          equipment_spec_pdf_path: string | null;
          equipment_spec_pdf_name: string | null;
        }
      | undefined;

    if (!row) {
      throw notFound('공연장을 찾을 수 없습니다.', 'VENUE_NOT_FOUND');
    }

    const canViewUnapproved =
      viewer !== undefined &&
      (viewer.role === 'ADMIN' || (viewer.role === 'PARTNER' && viewer.id === row.partner_id));
    if (row.approval_status !== 'APPROVED' && !canViewUnapproved) {
      throw notFound('승인되지 않은 공연장입니다.', 'VENUE_NOT_FOUND');
    }

    if (!row.equipment_spec_pdf_path) {
      throw notFound('등록된 장비 현황서 PDF가 없습니다.', 'EQUIPMENT_PDF_NOT_FOUND');
    }

    const resolved = path.isAbsolute(row.equipment_spec_pdf_path)
      ? row.equipment_spec_pdf_path
      : path.resolve(this.config.UPLOAD_DIR, row.equipment_spec_pdf_path);

    if (!fs.existsSync(resolved)) {
      throw notFound('장비 현황서 PDF 파일을 찾을 수 없습니다.', 'EQUIPMENT_PDF_NOT_FOUND');
    }

    return {
      filePath: resolved,
      originalName: row.equipment_spec_pdf_name ?? `venue_${venueId}_equipment.pdf`,
    };
  }

  invalidateAllVenueCaches(): void {
    this.cache.invalidatePrefix('regions:');
    this.cache.invalidatePrefix('venues:');
    this.scheduleService.invalidateVenueScheduleCache();
  }
}

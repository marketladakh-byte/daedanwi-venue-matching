import {
  ACTIVE_BOOKING_STATUSES,
  createVenueSchema,
  deriveSeatTier,
  expandTimeSlot,
  type AtomicTimeSlot,
  type PartnerBlockType,
  type TimeSlot,
} from '@venue/shared';
import type { MapAdapter } from '../adapters/map.js';
import type { AppConfig } from '../config/env.js';
import { runInImmediateTransaction, type DbInstance } from '../db/connection.js';
import type { AuthenticatedUser } from '../middleware/auth.js';
import { badRequest, conflict, notFound } from '../middleware/errorHandler.js';
import { assertVenueOwnerOrAdmin } from '../middleware/rbac.js';
import { persistUploadedFile } from '../middleware/upload.js';
import { ScheduleService } from './schedule.service.js';
import { VenueService } from './venue.service.js';

export class PartnerService {
  private readonly activeStatusPlaceholders = ACTIVE_BOOKING_STATUSES.map(() => '?').join(', ');

  constructor(
    private readonly db: DbInstance,
    private readonly config: AppConfig,
    private readonly mapAdapter: MapAdapter,
    private readonly venueService: VenueService,
    private readonly scheduleService: ScheduleService,
  ) {}

  listPartnerVenues(user: AuthenticatedUser): Array<Record<string, unknown>> {
    const rows =
      user.role === 'ADMIN'
        ? (this.db
            .prepare(
              "SELECT id FROM venues ORDER BY CASE approval_status WHEN 'APPROVED' THEN 0 ELSE 1 END, id ASC",
            )
            .all() as Array<{ id: number }>)
        : (this.db
            .prepare(
              "SELECT id FROM venues WHERE partner_id = ? ORDER BY CASE approval_status WHEN 'APPROVED' THEN 0 ELSE 1 END, id ASC",
            )
            .all(user.id) as Array<{ id: number }>);

    return rows.map((r) => this.venueService.getVenueDetail(r.id, user, { incrementView: false }));
  }

  private resolveRegionAndSubRegion(raw: Record<string, unknown>): {
    regionZoneId: number;
    subRegionId: number;
    geocodedLat?: number;
    geocodedLng?: number;
  } {
    let regionZoneId =
      raw.regionZoneId !== undefined && raw.regionZoneId !== null
        ? Number(raw.regionZoneId)
        : undefined;

    if (!regionZoneId && typeof raw.regionCode === 'string' && raw.regionCode.trim()) {
      const zone = this.db
        .prepare('SELECT id FROM region_zones WHERE code = ? OR name_ko = ?')
        .get(raw.regionCode.trim(), raw.regionCode.trim()) as { id: number } | undefined;
      if (zone) {
        regionZoneId = zone.id;
      }
    }

    const roadAddress = typeof raw.roadAddress === 'string' ? raw.roadAddress.trim() : '';
    const geocoded = roadAddress
      ? this.mapAdapter.geocodeKoreanAddress(
          roadAddress,
          typeof raw.regionCode === 'string' ? raw.regionCode : undefined,
        )
      : null;

    if (!regionZoneId && geocoded) {
      const zone = this.db
        .prepare('SELECT id FROM region_zones WHERE code = ?')
        .get(geocoded.regionCode) as { id: number } | undefined;
      if (zone) {
        regionZoneId = zone.id;
      }
    }

    if (!regionZoneId || !Number.isInteger(regionZoneId) || regionZoneId <= 0) {
      throw badRequest('유효한 소속 권역(regionZoneId 또는 regionCode)이 필요합니다.', 'INVALID_REGION');
    }

    const zoneExists = this.db
      .prepare('SELECT id, center_lat, center_lng FROM region_zones WHERE id = ?')
      .get(regionZoneId) as { id: number; center_lat: number; center_lng: number } | undefined;
    if (!zoneExists) {
      throw badRequest('존재하지 않는 권역입니다.', 'INVALID_REGION');
    }

    let subRegionId =
      raw.subRegionId !== undefined && raw.subRegionId !== null ? Number(raw.subRegionId) : undefined;

    if (!subRegionId) {
      const sido = typeof raw.sido === 'string' ? raw.sido.trim() : geocoded?.sido;
      const sigungu = typeof raw.sigungu === 'string' ? raw.sigungu.trim() : geocoded?.sigungu;

      if (sido && sigungu) {
        const matched = this.db
          .prepare(
            'SELECT id FROM sub_regions WHERE zone_id = ? AND sido_name = ? AND sigungu_name = ?',
          )
          .get(regionZoneId, sido, sigungu) as { id: number } | undefined;

        if (matched) {
          subRegionId = matched.id;
        } else {
          const lat = Number(raw.lat ?? raw.latitude ?? geocoded?.lat ?? zoneExists.center_lat);
          const lng = Number(raw.lng ?? raw.longitude ?? geocoded?.lng ?? zoneExists.center_lng);
          const inserted = this.db
            .prepare(
              `INSERT INTO sub_regions (zone_id, sido_name, sigungu_name, lat, lng)
               VALUES (?, ?, ?, ?, ?)`,
            )
            .run(regionZoneId, sido, sigungu, lat, lng);
          subRegionId = Number(inserted.lastInsertRowid);
        }
      } else {
        const firstSub = this.db
          .prepare('SELECT id FROM sub_regions WHERE zone_id = ? ORDER BY id ASC LIMIT 1')
          .get(regionZoneId) as { id: number } | undefined;
        if (firstSub) {
          subRegionId = firstSub.id;
        }
      }
    }

    if (!subRegionId || !Number.isInteger(subRegionId) || subRegionId <= 0) {
      throw badRequest('유효한 상세 지역(subRegionId 또는 sido/sigungu)이 필요합니다.', 'INVALID_SUB_REGION');
    }

    return {
      regionZoneId,
      subRegionId,
      geocodedLat: geocoded?.lat,
      geocodedLng: geocoded?.lng,
    };
  }

  private normalizeVenueInput(
    raw: Record<string, unknown>,
    existingVenue?: Record<string, unknown>,
  ): {
    parsed: ReturnType<typeof createVenueSchema.parse>;
    soundJson: string | null;
    lightingJson: string | null;
    videoJson: string | null;
  } {
    const merged: Record<string, unknown> = existingVenue
      ? {
          regionZoneId: existingVenue.regionZoneId,
          subRegionId: existingVenue.subRegionId,
          nameKo: existingVenue.nameKo,
          nameEn: existingVenue.nameEn,
          roadAddress: existingVenue.roadAddress,
          detailAddress: existingVenue.detailAddress,
          lat: existingVenue.lat,
          lng: existingVenue.lng,
          venueType: existingVenue.venueType,
          genres: existingVenue.genres,
          description: existingVenue.description,
          totalSeats: existingVenue.totalSeats,
          seatFloorBreakdown: existingVenue.seatFloorBreakdown,
          hasAccessibleSeats: existingVenue.hasAccessibleSeats,
          wheelchairSeats: existingVenue.wheelchairSeats,
          stageType: existingVenue.stageType,
          stageWidthM: existingVenue.stageWidthM,
          stageDepthM: existingVenue.stageDepthM,
          stageHeightM: existingVenue.stageHeightM,
          battenCount: existingVenue.battenCount,
          loadingDockHeightM: existingVenue.loadingDockHeightM,
          loadingDockWidthM: existingVenue.loadingDockWidthM,
          hasFreightElevator: existingVenue.hasFreightElevator,
          parkingCapacity: existingVenue.parkingCapacity,
          dressingRoomCount: existingVenue.dressingRoomCount,
          dressingRoomCapacity: existingVenue.dressingRoomCapacity,
          hasRehearsalRoom: existingVenue.hasRehearsalRoom,
          rehearsalRoomDetail: existingVenue.rehearsalRoomDetail,
          hasLobby: existingVenue.hasLobby,
          baseRates: existingVenue.baseRates,
          ancillaryFees: existingVenue.ancillaryFees,
          restrictions: existingVenue.restrictions,
          paymentDeadlineBusinessDays: existingVenue.paymentDeadlineBusinessDays,
          depositRatePct: existingVenue.depositRatePct,
          ...raw,
        }
      : { ...raw };

    // If partner omits regionZoneId/subRegionId when updating or uses regionCode/sido/sigungu
    const resolvedLoc = this.resolveRegionAndSubRegion(merged);

    const rawRestrictions =
      merged.restrictions && typeof merged.restrictions === 'object'
        ? (merged.restrictions as Record<string, unknown>)
        : {};

    const hasRestrictionsObject =
      merged.restrictions !== undefined && merged.restrictions !== null;
    const hasFlatRestrictions =
      merged.allowLateNightWork !== undefined ||
      merged.allowFirePyro !== undefined ||
      merged.allowConfetti !== undefined ||
      merged.allowFoodBeverage !== undefined;

    const restrictions =
      hasRestrictionsObject || hasFlatRestrictions
        ? {
            allowLateNightWork:
              rawRestrictions.allowLateNightWork ?? merged.allowLateNightWork,
            noiseRestriction:
              rawRestrictions.noiseRestriction ?? merged.noiseRestriction ?? '',
            allowFirePyro: rawRestrictions.allowFirePyro ?? merged.allowFirePyro,
            allowConfetti: rawRestrictions.allowConfetti ?? merged.allowConfetti,
            allowFoodBeverage:
              rawRestrictions.allowFoodBeverage ?? merged.allowFoodBeverage,
            rentalPolicyText:
              rawRestrictions.rentalPolicyText ?? merged.rentalPolicyText ?? '',
          }
        : undefined;

    const latVal = merged.lat ?? merged.latitude ?? resolvedLoc.geocodedLat;
    const lngVal = merged.lng ?? merged.longitude ?? resolvedLoc.geocodedLng;

    const paymentDeadlineBusinessDays =
      merged.paymentDeadlineBusinessDays ??
      rawRestrictions.paymentDeadlineBusinessDays ??
      3;

    const totalSeatsNum =
      typeof merged.totalSeats === 'string' ? Number(merged.totalSeats) : merged.totalSeats;
    let normalizedFloorBreakdown = merged.seatFloorBreakdown as Record<string, number> | undefined;
    if (
      normalizedFloorBreakdown &&
      typeof normalizedFloorBreakdown === 'object' &&
      !Array.isArray(normalizedFloorBreakdown) &&
      typeof totalSeatsNum === 'number' &&
      Number.isInteger(totalSeatsNum) &&
      totalSeatsNum > 0
    ) {
      const vals = Object.values(normalizedFloorBreakdown);
      const sum = vals.reduce((acc, v) => acc + (typeof v === 'number' ? v : 0), 0);
      if (vals.length > 0 && sum !== totalSeatsNum) {
        normalizedFloorBreakdown = { '1F': totalSeatsNum };
      }
    }

    const candidate = {
      regionZoneId: resolvedLoc.regionZoneId,
      subRegionId: resolvedLoc.subRegionId,
      nameKo: merged.nameKo,
      nameEn: merged.nameEn,
      roadAddress: merged.roadAddress,
      detailAddress: merged.detailAddress ?? '',
      lat: typeof latVal === 'string' ? Number(latVal) : latVal,
      lng: typeof lngVal === 'string' ? Number(lngVal) : lngVal,
      venueType: merged.venueType,
      genres: merged.genres,
      description: merged.description ?? '',
      totalSeats: totalSeatsNum,
      seatFloorBreakdown: normalizedFloorBreakdown,
      hasAccessibleSeats: merged.hasAccessibleSeats,
      wheelchairSeats:
        typeof merged.wheelchairSeats === 'string'
          ? Number(merged.wheelchairSeats)
          : merged.wheelchairSeats,
      stageType: merged.stageType ?? 'PROSCENIUM',
      stageWidthM:
        typeof merged.stageWidthM === 'string' ? Number(merged.stageWidthM) : merged.stageWidthM,
      stageDepthM:
        typeof merged.stageDepthM === 'string' ? Number(merged.stageDepthM) : merged.stageDepthM,
      stageHeightM:
        typeof merged.stageHeightM === 'string' ? Number(merged.stageHeightM) : merged.stageHeightM,
      battenCount:
        merged.battenCount !== undefined ? Number(merged.battenCount) : 0,
      loadingDockHeightM:
        merged.loadingDockHeightM === undefined || merged.loadingDockHeightM === null || merged.loadingDockHeightM === ''
          ? null
          : Number(merged.loadingDockHeightM),
      loadingDockWidthM:
        merged.loadingDockWidthM === undefined || merged.loadingDockWidthM === null || merged.loadingDockWidthM === ''
          ? null
          : Number(merged.loadingDockWidthM),
      hasFreightElevator:
        merged.hasFreightElevator === undefined ? null : merged.hasFreightElevator,
      parkingCapacity:
        merged.parkingCapacity === undefined || merged.parkingCapacity === null || merged.parkingCapacity === ''
          ? null
          : Number(merged.parkingCapacity),
      dressingRoomCount:
        typeof merged.dressingRoomCount === 'string'
          ? Number(merged.dressingRoomCount)
          : merged.dressingRoomCount,
      dressingRoomCapacity:
        typeof merged.dressingRoomCapacity === 'string'
          ? Number(merged.dressingRoomCapacity)
          : merged.dressingRoomCapacity,
      hasRehearsalRoom: merged.hasRehearsalRoom,
      rehearsalRoomDetail: merged.rehearsalRoomDetail ?? null,
      hasLobby: merged.hasLobby,
      equipment: Array.isArray(merged.equipment) ? merged.equipment : [],
      baseRates: merged.baseRates,
      ancillaryFees: merged.ancillaryFees,
      restrictions,
      paymentDeadlineBusinessDays: Number(paymentDeadlineBusinessDays),
      depositRatePct:
        merged.depositRatePct !== undefined ? Number(merged.depositRatePct) : 30,
    };

    const parsed = createVenueSchema.parse(candidate);

    // Serialize optional equipment fields supporting either structured equipment[] or soundEquipment/lightingEquipment/videoEquipment
    const audioItems = parsed.equipment.filter((e) => e.category === 'SOUND');
    const lightingItems = parsed.equipment.filter((e) => e.category === 'LIGHTING');
    const videoItems = parsed.equipment.filter((e) => e.category === 'VIDEO');

    const soundSource =
      raw.soundEquipment !== undefined
        ? raw.soundEquipment
        : audioItems.length > 0
          ? audioItems
          : existingVenue?.soundEquipment ?? null;
    const lightingSource =
      raw.lightingEquipment !== undefined
        ? raw.lightingEquipment
        : lightingItems.length > 0
          ? lightingItems
          : existingVenue?.lightingEquipment ?? null;
    const videoSource =
      raw.videoEquipment !== undefined
        ? raw.videoEquipment
        : videoItems.length > 0
          ? videoItems
          : existingVenue?.videoEquipment ?? null;

    return {
      parsed,
      soundJson: soundSource !== null && soundSource !== undefined ? JSON.stringify(soundSource) : null,
      lightingJson:
        lightingSource !== null && lightingSource !== undefined
          ? JSON.stringify(lightingSource)
          : null,
      videoJson: videoSource !== null && videoSource !== undefined ? JSON.stringify(videoSource) : null,
    };
  }

  createVenue(user: AuthenticatedUser, rawPayload: Record<string, unknown>): Record<string, unknown> {
    const { parsed, soundJson, lightingJson, videoJson } = this.normalizeVenueInput(rawPayload);
    const seatTier = deriveSeatTier(parsed.totalSeats);
    const approvalStatus = 'PENDING';

    let venueId = 0;

    runInImmediateTransaction(this.db, () => {
      const res = this.db
        .prepare(
          `INSERT INTO venues (
            partner_id, region_zone_id, sub_region_id,
            name_ko, name_en, road_address, detail_address, latitude, longitude,
            venue_type, genres_json, description,
            total_seats, seat_tier, seat_floor_breakdown_json, has_accessible_seats, wheelchair_seats,
            stage_type, stage_width_m, stage_depth_m, stage_height_m, batten_count,
            loading_dock_height_m, loading_dock_width_m, has_freight_elevator, parking_capacity,
            dressing_room_count, dressing_room_capacity, has_rehearsal_room, rehearsal_room_detail, has_lobby,
            sound_equipment_json, lighting_equipment_json, video_equipment_json,
            allow_late_night_work, noise_restriction, allow_fire_pyro, allow_confetti, allow_food_beverage,
            rental_policy_text, payment_deadline_business_days, deposit_rate_pct, approval_status
          ) VALUES (
            ?, ?, ?,
            ?, ?, ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?
          )`,
        )
        .run(
          user.id,
          parsed.regionZoneId,
          parsed.subRegionId,
          parsed.nameKo,
          parsed.nameEn,
          parsed.roadAddress,
          parsed.detailAddress ?? '',
          parsed.lat,
          parsed.lng,
          parsed.venueType,
          JSON.stringify(parsed.genres),
          parsed.description,
          parsed.totalSeats,
          seatTier,
          JSON.stringify(parsed.seatFloorBreakdown ?? {}),
          parsed.hasAccessibleSeats ? 1 : 0,
          parsed.wheelchairSeats,
          parsed.stageType,
          parsed.stageWidthM,
          parsed.stageDepthM,
          parsed.stageHeightM,
          parsed.battenCount,
          parsed.loadingDockHeightM ?? null,
          parsed.loadingDockWidthM ?? null,
          parsed.hasFreightElevator === null || parsed.hasFreightElevator === undefined
            ? null
            : parsed.hasFreightElevator
              ? 1
              : 0,
          parsed.parkingCapacity ?? null,
          parsed.dressingRoomCount,
          parsed.dressingRoomCapacity,
          parsed.hasRehearsalRoom ? 1 : 0,
          parsed.rehearsalRoomDetail ?? null,
          parsed.hasLobby ? 1 : 0,
          soundJson,
          lightingJson,
          videoJson,
          parsed.restrictions.allowLateNightWork ? 1 : 0,
          parsed.restrictions.noiseRestriction ?? '',
          parsed.restrictions.allowFirePyro ? 1 : 0,
          parsed.restrictions.allowConfetti ? 1 : 0,
          parsed.restrictions.allowFoodBeverage ? 1 : 0,
          parsed.restrictions.rentalPolicyText ?? '',
          parsed.paymentDeadlineBusinessDays,
          parsed.depositRatePct,
          approvalStatus,
        );

      venueId = Number(res.lastInsertRowid);

      const insertRate = this.db.prepare(
        `INSERT INTO venue_base_rates (venue_id, day_type, time_slot, price_krw)
         VALUES (?, ?, ?, ?)`,
      );
      for (const r of parsed.baseRates) {
        insertRate.run(venueId, r.dayType, r.timeSlot, r.priceKrw);
      }

      const insertAnc = this.db.prepare(
        `INSERT INTO venue_ancillary_fees (venue_id, category, item_name, unit_type, unit_price_krw, is_required, is_active)
         VALUES (?, ?, ?, ?, ?, ?, 1)`,
      );
      for (const f of parsed.ancillaryFees) {
        insertAnc.run(venueId, f.category, f.itemName, f.unitType, f.unitPriceKrw, f.isRequired ? 1 : 0);
      }
    });

    this.venueService.invalidateAllVenueCaches();
    return this.venueService.getVenueDetail(venueId, user, { incrementView: false });
  }

  updateVenue(
    venueId: number,
    user: AuthenticatedUser,
    rawPayload: Record<string, unknown>,
  ): Record<string, unknown> {
    const existingRow = this.db
      .prepare('SELECT id, partner_id FROM venues WHERE id = ?')
      .get(venueId) as { id: number; partner_id: number } | undefined;

    if (!existingRow) {
      throw notFound('공연장을 찾을 수 없습니다.', 'VENUE_NOT_FOUND');
    }
    assertVenueOwnerOrAdmin(user, existingRow.partner_id);

    const existingDetail = this.venueService.getVenueDetail(venueId, user, { incrementView: false });
    const { parsed, soundJson, lightingJson, videoJson } = this.normalizeVenueInput(
      rawPayload,
      existingDetail,
    );
    const seatTier = deriveSeatTier(parsed.totalSeats);

    runInImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE venues SET
            region_zone_id = ?, sub_region_id = ?,
            name_ko = ?, name_en = ?, road_address = ?, detail_address = ?,
            latitude = ?, longitude = ?, venue_type = ?, genres_json = ?, description = ?,
            total_seats = ?, seat_tier = ?, seat_floor_breakdown_json = ?,
            has_accessible_seats = ?, wheelchair_seats = ?,
            stage_type = ?, stage_width_m = ?, stage_depth_m = ?, stage_height_m = ?, batten_count = ?,
            loading_dock_height_m = ?, loading_dock_width_m = ?, has_freight_elevator = ?, parking_capacity = ?,
            dressing_room_count = ?, dressing_room_capacity = ?, has_rehearsal_room = ?, rehearsal_room_detail = ?, has_lobby = ?,
            sound_equipment_json = ?, lighting_equipment_json = ?, video_equipment_json = ?,
            allow_late_night_work = ?, noise_restriction = ?, allow_fire_pyro = ?, allow_confetti = ?, allow_food_beverage = ?,
            rental_policy_text = ?, payment_deadline_business_days = ?, deposit_rate_pct = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE id = ?`,
        )
        .run(
          parsed.regionZoneId,
          parsed.subRegionId,
          parsed.nameKo,
          parsed.nameEn,
          parsed.roadAddress,
          parsed.detailAddress ?? '',
          parsed.lat,
          parsed.lng,
          parsed.venueType,
          JSON.stringify(parsed.genres),
          parsed.description,
          parsed.totalSeats,
          seatTier,
          JSON.stringify(parsed.seatFloorBreakdown ?? {}),
          parsed.hasAccessibleSeats ? 1 : 0,
          parsed.wheelchairSeats,
          parsed.stageType,
          parsed.stageWidthM,
          parsed.stageDepthM,
          parsed.stageHeightM,
          parsed.battenCount,
          parsed.loadingDockHeightM ?? null,
          parsed.loadingDockWidthM ?? null,
          parsed.hasFreightElevator === null || parsed.hasFreightElevator === undefined
            ? null
            : parsed.hasFreightElevator
              ? 1
              : 0,
          parsed.parkingCapacity ?? null,
          parsed.dressingRoomCount,
          parsed.dressingRoomCapacity,
          parsed.hasRehearsalRoom ? 1 : 0,
          parsed.rehearsalRoomDetail ?? null,
          parsed.hasLobby ? 1 : 0,
          soundJson,
          lightingJson,
          videoJson,
          parsed.restrictions.allowLateNightWork ? 1 : 0,
          parsed.restrictions.noiseRestriction ?? '',
          parsed.restrictions.allowFirePyro ? 1 : 0,
          parsed.restrictions.allowConfetti ? 1 : 0,
          parsed.restrictions.allowFoodBeverage ? 1 : 0,
          parsed.restrictions.rentalPolicyText ?? '',
          parsed.paymentDeadlineBusinessDays,
          parsed.depositRatePct,
          venueId,
        );

      if (rawPayload.baseRates !== undefined) {
        this.db.prepare('DELETE FROM venue_base_rates WHERE venue_id = ?').run(venueId);
        const insertRate = this.db.prepare(
          `INSERT INTO venue_base_rates (venue_id, day_type, time_slot, price_krw)
           VALUES (?, ?, ?, ?)`,
        );
        for (const r of parsed.baseRates) {
          insertRate.run(venueId, r.dayType, r.timeSlot, r.priceKrw);
        }
      }

      if (rawPayload.ancillaryFees !== undefined) {
        this.db.prepare('UPDATE venue_ancillary_fees SET is_active = 0 WHERE venue_id = ?').run(venueId);
        const upsertAnc = this.db.prepare(
          `INSERT INTO venue_ancillary_fees (venue_id, category, item_name, unit_type, unit_price_krw, is_required, is_active)
           VALUES (?, ?, ?, ?, ?, ?, 1)
           ON CONFLICT(venue_id, category, item_name) DO UPDATE SET
             unit_type = excluded.unit_type,
             unit_price_krw = excluded.unit_price_krw,
             is_required = excluded.is_required,
             is_active = 1`,
        );
        for (const f of parsed.ancillaryFees) {
          upsertAnc.run(venueId, f.category, f.itemName, f.unitType, f.unitPriceKrw, f.isRequired ? 1 : 0);
        }
      }
    });

    this.venueService.invalidateAllVenueCaches();
    return this.venueService.getVenueDetail(venueId, user, { incrementView: false });
  }

  uploadEquipmentPdf(
    venueId: number,
    user: AuthenticatedUser,
    file: Express.Multer.File,
  ): Record<string, unknown> {
    const existingRow = this.db
      .prepare('SELECT id, partner_id FROM venues WHERE id = ?')
      .get(venueId) as { id: number; partner_id: number } | undefined;

    if (!existingRow) {
      throw notFound('공연장을 찾을 수 없습니다.', 'VENUE_NOT_FOUND');
    }
    assertVenueOwnerOrAdmin(user, existingRow.partner_id);

    const stored = persistUploadedFile(file, this.config.UPLOAD_DIR, 'equipment', { pdfOnly: true });

    this.db
      .prepare(
        `UPDATE venues
         SET equipment_spec_pdf_path = ?, equipment_spec_pdf_name = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      )
      .run(stored.relativePath, stored.originalFilename, venueId);

    this.venueService.invalidateAllVenueCaches();
    return this.venueService.getVenueDetail(venueId, user, { incrementView: false });
  }

  updateSchedule(
    venueId: number,
    user: AuthenticatedUser,
    input: { date: string; timeSlot: TimeSlot; blockType: PartnerBlockType; title?: string | null },
  ): {
    venueId: number;
    date: string;
    timeSlot: TimeSlot;
    blockType: PartnerBlockType;
    title: string | null;
    affectedSlots: AtomicTimeSlot[];
    pendingBookingCount: number;
    warning: string | null;
  } {
    const existingRow = this.db
      .prepare('SELECT id, partner_id FROM venues WHERE id = ?')
      .get(venueId) as { id: number; partner_id: number } | undefined;

    if (!existingRow) {
      throw notFound('공연장을 찾을 수 없습니다.', 'VENUE_NOT_FOUND');
    }
    assertVenueOwnerOrAdmin(user, existingRow.partner_id);

    const atomicSlots = expandTimeSlot(input.timeSlot);
    let pendingBookingCount = 0;

    runInImmediateTransaction(this.db, () => {
      const checkLockStmt = this.db.prepare(
        `SELECT booking_id FROM confirmed_slot_locks
         WHERE venue_id = ? AND slot_date = ? AND time_slot = ?`,
      );
      const checkSlotStmt = this.db.prepare(
        `SELECT status, block_source, confirmed_booking_id
         FROM venue_schedule_slots
         WHERE venue_id = ? AND slot_date = ? AND time_slot = ?`,
      );
      const countPendingStmt = this.db.prepare(
        `SELECT COUNT(DISTINCT b.id) AS cnt
         FROM booking_slot_requests r
         JOIN booking_applications b ON b.id = r.booking_id
         WHERE r.venue_id = ? AND r.slot_date = ? AND r.time_slot = ?
           AND b.status IN (${this.activeStatusPlaceholders})`,
      );

      for (const atomic of atomicSlots) {
        const lock = checkLockStmt.get(venueId, input.date, atomic);
        const slotRow = checkSlotStmt.get(venueId, input.date, atomic) as
          | { status: string; block_source: string; confirmed_booking_id: number | null }
          | undefined;

        if (
          lock ||
          (slotRow &&
            (slotRow.block_source === 'CONFIRMED_BOOKING' || slotRow.confirmed_booking_id !== null))
        ) {
          throw conflict(
            `이미 최종 확정된 대관이 존재하는 일정(${input.date} ${atomic})은 임의로 변경하거나 차단할 수 없습니다.`,
            'CONFIRMED_BOOKING_CONFLICT',
          );
        }

        const pCount = (
          countPendingStmt.get(venueId, input.date, atomic, ...ACTIVE_BOOKING_STATUSES) as {
            cnt: number;
          }
        ).cnt;
        pendingBookingCount += pCount;
      }

      if (input.blockType === 'OPEN') {
        const updateOpenStmt = this.db.prepare(
          `INSERT INTO venue_schedule_slots (venue_id, slot_date, time_slot, status, block_source, block_title)
           VALUES (?, ?, ?, ?, 'NONE', NULL)
           ON CONFLICT(venue_id, slot_date, time_slot) DO UPDATE SET
             status = excluded.status,
             block_source = 'NONE',
             block_title = NULL,
             version = venue_schedule_slots.version + 1,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
        );
        for (const atomic of atomicSlots) {
          const pCount = (
            countPendingStmt.get(venueId, input.date, atomic, ...ACTIVE_BOOKING_STATUSES) as {
              cnt: number;
            }
          ).cnt;
          updateOpenStmt.run(venueId, input.date, atomic, pCount > 0 ? 'PENDING' : 'AVAILABLE');
        }
      } else {
        const blockTitle =
          input.title?.trim() || (input.blockType === 'HOUSE_EVENT' ? '자체 기획공연' : '시설 점검');
        const upsertBlockStmt = this.db.prepare(
          `INSERT INTO venue_schedule_slots (venue_id, slot_date, time_slot, status, block_source, block_title)
           VALUES (?, ?, ?, 'OCCUPIED', ?, ?)
           ON CONFLICT(venue_id, slot_date, time_slot) DO UPDATE SET
             status = 'OCCUPIED',
             block_source = excluded.block_source,
             block_title = excluded.block_title,
             version = venue_schedule_slots.version + 1,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
        );
        for (const atomic of atomicSlots) {
          upsertBlockStmt.run(venueId, input.date, atomic, input.blockType, blockTitle);
        }
      }
    });

    this.scheduleService.invalidateVenueScheduleCache(venueId);

    const warning =
      input.blockType !== 'OPEN' && pendingBookingCount > 0
        ? `해당 일정에 심사 대기 중인 대관 신청이 ${pendingBookingCount}건 존재합니다. 신청자에게 안내 또는 반려 처리가 필요합니다.`
        : null;

    return {
      venueId,
      date: input.date,
      timeSlot: input.timeSlot,
      blockType: input.blockType,
      title: input.blockType === 'OPEN' ? null : (input.title?.trim() ?? null),
      affectedSlots: atomicSlots,
      pendingBookingCount,
      warning,
    };
  }
}

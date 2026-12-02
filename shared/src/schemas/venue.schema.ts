import { z } from 'zod';
import {
  CORE_ATOMIC_TIME_SLOTS,
  PARTNER_BLOCK_TYPES,
  TIME_SLOTS,
} from '../types/schedule.js';
import {
  ANCILLARY_FEE_CATEGORIES,
  ANCILLARY_UNIT_TYPES,
  DAY_TYPES,
  EQUIPMENT_CATEGORIES,
  SEAT_TIERS,
  STAGE_TYPES,
  VENUE_TYPES,
} from '../types/venue.js';
import {
  dateStrSchema,
  koreaLatSchema,
  koreaLngSchema,
  yearMonthSchema,
} from './primitives.js';

export const venueEquipmentItemSchema = z.object({
  category: z.enum(EQUIPMENT_CATEGORIES),
  name: z.string().trim().min(1).max(150),
  spec: z.string().trim().min(1).max(300),
  quantity: z.number().int().positive().optional(),
  feeKrw: z.number().int().nonnegative().optional(),
});

export const venueBaseRateSchema = z.object({
  dayType: z.enum(DAY_TYPES),
  timeSlot: z.enum(TIME_SLOTS),
  priceKrw: z.number().int().nonnegative(),
});

export const venueAncillaryFeeSchema = z.object({
  category: z.enum(ANCILLARY_FEE_CATEGORIES),
  itemName: z.string().trim().min(1).max(150),
  unitType: z.enum(ANCILLARY_UNIT_TYPES),
  unitPriceKrw: z.number().int().nonnegative(),
  isRequired: z.boolean().default(false),
});

export const venueRestrictionsSchema = z.object({
  allowLateNightWork: z.boolean(),
  noiseRestriction: z.string().trim().max(300).optional().nullable(),
  allowFirePyro: z.boolean(),
  allowConfetti: z.boolean(),
  allowFoodBeverage: z.boolean(),
  rentalPolicyText: z.string().trim().max(2000).optional().nullable(),
});

/**
 * Appendix 1 Partner Venue Registration Schema:
 * - 10 Required sections: Region, Name, Address/Coords, Type/Genres, Seats, Stage,
 *   Dressing/Ancillary Facilities, Base Rates, Ancillary Fees, Restrictions.
 * - 2 Optional sections: Loading Dock & Parking (#7), Equipment List (#9).
 */
const venueBaseObjectSchema = z.object({
  // 1. 소속 권역 / 상세 지역 (REQUIRED)
  regionZoneId: z.number().int().positive(),
  subRegionId: z.number().int().positive(),

  // 2. 공연장명 한글/영문 (REQUIRED)
  nameKo: z.string().trim().min(1, '공연장 국문명을 입력해주세요.').max(200),
  nameEn: z.string().trim().min(1, '공연장 영문명을 입력해주세요.').max(200),

  // 3. 도로명 주소 및 좌표 (REQUIRED)
  roadAddress: z.string().trim().min(1, '도로명 주소를 입력해주세요.').max(300),
  detailAddress: z.string().trim().max(200).optional().nullable(),
  lat: koreaLatSchema,
  lng: koreaLngSchema,

  // 4. 공연장 성격 / 장르 (REQUIRED)
  venueType: z.enum(VENUE_TYPES),
  genres: z.array(z.string().trim().min(1).max(50)).min(1, '최소 1개 이상의 장르를 선택해주세요.'),
  description: z.string().trim().max(2000).optional().default(''),

  // 5. 총 객석 수 (REQUIRED)
  totalSeats: z.number().int().positive('총 객석 수는 1석 이상이어야 합니다.'),
  seatFloorBreakdown: z
    .record(z.string().trim().min(1), z.number().int().nonnegative())
    .optional(),
  hasAccessibleSeats: z.boolean(),
  wheelchairSeats: z.number().int().min(0),

  // 6. 무대 규격 W×D×H (REQUIRED)
  stageType: z.enum(STAGE_TYPES).default('PROSCENIUM'),
  stageWidthM: z.number().positive().max(200),
  stageDepthM: z.number().positive().max(200),
  stageHeightM: z.number().positive().max(100),
  battenCount: z.number().int().min(0).max(500).default(0),

  // 7. 반입구 및 주차 정보 (OPTIONAL)
  loadingDockHeightM: z.number().positive().max(30).optional().nullable(),
  loadingDockWidthM: z.number().positive().max(30).optional().nullable(),
  hasFreightElevator: z.boolean().optional().nullable(),
  parkingCapacity: z.number().int().min(0).optional().nullable(),

  // 8. 분장실 및 부대시설 (REQUIRED)
  dressingRoomCount: z.number().int().min(0),
  dressingRoomCapacity: z.number().int().min(0),
  hasRehearsalRoom: z.boolean(),
  rehearsalRoomDetail: z.string().trim().max(500).optional().nullable(),
  hasLobby: z.boolean(),

  // 9. 음향/조명/영상 장비 (OPTIONAL)
  equipment: z.array(venueEquipmentItemSchema).optional().default([]),

  // 10. 기본 대관료 기준 (REQUIRED)
  baseRates: z.array(venueBaseRateSchema).min(6, '평일/주말 오전·오후·야간 기본 단가가 모두 필요합니다.'),

  // 11. 부대설비 사용료 (REQUIRED)
  ancillaryFees: z.array(venueAncillaryFeeSchema).min(1, '최소 1개 이상의 부대설비 단가를 등록해주세요.'),

  // 12. 대관 제한 사항 (REQUIRED)
  restrictions: venueRestrictionsSchema,

  paymentDeadlineBusinessDays: z.number().int().min(1).max(30).default(3),
  depositRatePct: z.number().int().min(10).max(100).default(30),
});

function validateVenueInvariants(
  data: z.infer<typeof venueBaseObjectSchema>,
  ctx: z.RefinementCtx,
): void {
  if (data.wheelchairSeats > data.totalSeats) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['wheelchairSeats'],
      message: '휠체어석 수는 총 객석 수를 초과할 수 없습니다.',
    });
  }
  if (!data.hasAccessibleSeats && data.wheelchairSeats > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['wheelchairSeats'],
      message: '장애인석 미보유 시 휠체어석 수는 0이어야 합니다.',
    });
  }

  if (data.seatFloorBreakdown) {
    const keys = Object.keys(data.seatFloorBreakdown);
    if (keys.length > 0) {
      const sum = keys.reduce((acc, k) => acc + data.seatFloorBreakdown![k], 0);
      if (sum !== data.totalSeats) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['seatFloorBreakdown'],
          message: `층별 객석 합계(${sum})가 총 객석 수(${data.totalSeats})와 일치해야 합니다.`,
        });
      }
    }
  }

  const seenRateKeys = new Set<string>();
  for (let i = 0; i < data.baseRates.length; i += 1) {
    const rate = data.baseRates[i];
    const key = `${rate.dayType}:${rate.timeSlot}`;
    if (seenRateKeys.has(key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['baseRates', i],
        message: `중복된 기본 단가 항목입니다: ${rate.dayType} ${rate.timeSlot}`,
      });
    }
    seenRateKeys.add(key);
  }

  for (const dayType of DAY_TYPES) {
    for (const coreSlot of CORE_ATOMIC_TIME_SLOTS) {
      if (!seenRateKeys.has(`${dayType}:${coreSlot}`)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['baseRates'],
          message: `필수 기본 단가가 누락되었습니다: ${dayType} ${coreSlot}`,
        });
      }
    }
  }
}

export const createVenueSchema = venueBaseObjectSchema.superRefine(validateVenueInvariants);
export const updateVenueSchema = venueBaseObjectSchema.superRefine(validateVenueInvariants);

const seatTierFilterSchema = z
  .union([z.string(), z.array(z.string())])
  .transform((val) => {
    const raw = Array.isArray(val) ? val.flatMap((item) => item.split(',')) : val.split(',');
    return raw.map((item) => item.trim()).filter(Boolean);
  })
  .pipe(z.array(z.enum(SEAT_TIERS)));

export const venueSearchQuerySchema = z
  .object({
    region: z.string().trim().min(1).optional(),
    sido: z.string().trim().min(1).optional(),
    sigungu: z.string().trim().min(1).optional(),
    seatTier: seatTierFilterSchema.optional(),
    venueType: z.enum(VENUE_TYPES).optional(),
    dateFrom: dateStrSchema.optional(),
    dateTo: dateStrSchema.optional(),
    q: z.string().trim().max(100).optional(),
    month: yearMonthSchema.optional(),
    sort: z
      .enum(['recommended', 'seats_desc', 'seats_asc', 'price_asc', 'price_desc', 'available_desc'])
      .optional()
      .default('recommended'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .superRefine((data, ctx) => {
    if (data.dateFrom && data.dateTo && data.dateFrom > data.dateTo) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dateTo'],
        message: '종료일(dateTo)은 시작일(dateFrom)보다 같거나 늦어야 합니다.',
      });
    }
  });

export const venueMapQuerySchema = z
  .object({
    region: z.string().trim().min(1).optional(),
    seatTier: seatTierFilterSchema.optional(),
    venueType: z.enum(VENUE_TYPES).optional(),
    q: z.string().trim().max(100).optional(),
    month: yearMonthSchema.optional(),
    neLat: z.coerce.number().finite().optional(),
    neLng: z.coerce.number().finite().optional(),
    swLat: z.coerce.number().finite().optional(),
    swLng: z.coerce.number().finite().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.swLat !== undefined && data.neLat !== undefined && data.swLat > data.neLat) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['swLat'],
        message: 'swLat는 neLat보다 작거나 같아야 합니다.',
      });
    }
    if (data.swLng !== undefined && data.neLng !== undefined && data.swLng > data.neLng) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['swLng'],
        message: 'swLng는 neLng보다 작거나 같아야 합니다.',
      });
    }
  });

export const venueAvailabilityQuerySchema = z
  .object({
    from: dateStrSchema,
    to: dateStrSchema,
  })
  .superRefine((data, ctx) => {
    if (data.from > data.to) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['to'],
        message: '조회 종료일(to)은 시작일(from)보다 같거나 늦어야 합니다.',
      });
      return;
    }
    const diffDays = Math.round(
      (Date.parse(`${data.to}T00:00:00Z`) - Date.parse(`${data.from}T00:00:00Z`)) /
        (24 * 60 * 60 * 1000),
    );
    if (diffDays > 366) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['to'],
        message: '최대 366일 범위까지만 조회할 수 있습니다.',
      });
    }
  });

export const partnerScheduleUpdateSchema = z.object({
  date: dateStrSchema,
  timeSlot: z.enum(TIME_SLOTS),
  blockType: z.enum(PARTNER_BLOCK_TYPES),
  title: z.string().trim().max(200).optional().nullable(),
});

export type CreateVenueInput = z.infer<typeof createVenueSchema>;
export type UpdateVenueInput = z.infer<typeof updateVenueSchema>;
export type VenueSearchQuery = z.infer<typeof venueSearchQuerySchema>;
export type VenueMapQuery = z.infer<typeof venueMapQuerySchema>;
export type VenueAvailabilityQuery = z.infer<typeof venueAvailabilityQuerySchema>;
export type PartnerScheduleUpdateInput = z.infer<typeof partnerScheduleUpdateSchema>;

import type { TimeSlot } from './schedule.js';

export const SEAT_TIERS = ['SMALL', 'MEDIUM', 'LARGE'] as const;
export type SeatTier = (typeof SEAT_TIERS)[number];

export const SEAT_TIER_LABELS_KO: Record<SeatTier, string> = {
  SMALL: '소극장 (~299석)',
  MEDIUM: '중극장 (300~999석)',
  LARGE: '대극장 (1,000석 이상)',
};

export const VENUE_TYPES = [
  'PUBLIC',
  'PRIVATE',
  'DAEHAKRO_SMALL',
  'CONCERT_HALL',
  'ARTS_CENTER',
  'MULTI_PURPOSE',
  'OUTDOOR',
  'OTHER',
] as const;
export type VenueType = (typeof VENUE_TYPES)[number];

export const VENUE_TYPE_LABELS_KO: Record<VenueType, string> = {
  PUBLIC: '공공 공연장',
  PRIVATE: '민간 공연장',
  DAEHAKRO_SMALL: '대학로 소극장',
  CONCERT_HALL: '콘서트홀',
  ARTS_CENTER: '문화예술회관/아트센터',
  MULTI_PURPOSE: '다목적 공연장',
  OUTDOOR: '야외 공연장',
  OTHER: '기타',
};

export const APPROVAL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const APPROVAL_STATUS_LABELS_KO: Record<ApprovalStatus, string> = {
  PENDING: '승인 대기',
  APPROVED: '승인 완료',
  REJECTED: '반려',
  SUSPENDED: '운영 중지',
};

export const DAY_TYPES = ['WEEKDAY', 'WEEKEND'] as const;
export type DayType = (typeof DAY_TYPES)[number];

export const EQUIPMENT_CATEGORIES = ['SOUND', 'LIGHTING', 'VIDEO', 'STAGE', 'OTHER'] as const;
export type EquipmentCategory = (typeof EQUIPMENT_CATEGORIES)[number];

export const ANCILLARY_FEE_CATEGORIES = [
  'HVAC',
  'PIANO_TUNING',
  'SPECIAL_LIGHTING',
  'EXTRA_STAFF',
  'EQUIPMENT',
  'OTHER',
] as const;
export type AncillaryFeeCategory = (typeof ANCILLARY_FEE_CATEGORIES)[number];

export const ANCILLARY_UNIT_TYPES = ['PER_HOUR', 'PER_DAY', 'PER_SESSION', 'FLAT'] as const;
export type AncillaryUnitType = (typeof ANCILLARY_UNIT_TYPES)[number];

export const STAGE_TYPES = [
  'PROSCENIUM',
  'BLACK_BOX',
  'THRUST',
  'ARENA',
  'CONCERT_PLATFORM',
  'OUTDOOR',
  'OTHER',
] as const;
export type StageType = (typeof STAGE_TYPES)[number];

export const STAGE_TYPE_LABELS_KO: Record<StageType, string> = {
  PROSCENIUM: '프로시니엄',
  BLACK_BOX: '블랙박스',
  THRUST: '돌출 무대',
  ARENA: '아레나',
  CONCERT_PLATFORM: '콘서트 플랫폼',
  OUTDOOR: '야외 무대',
  OTHER: '기타',
};

export interface VenueEquipmentDTO {
  id?: number;
  category: EquipmentCategory;
  name: string;
  spec: string;
  quantity?: number;
  feeKrw?: number;
}

export interface VenueBaseRateDTO {
  id?: number;
  dayType: DayType;
  timeSlot: TimeSlot;
  priceKrw: number;
}

export interface VenueAncillaryFeeDTO {
  id?: number;
  category: AncillaryFeeCategory;
  itemName: string;
  unitType: AncillaryUnitType;
  unitPriceKrw: number;
  isRequired: boolean;
}

export interface VenueRestrictionsDTO {
  allowLateNightWork: boolean;
  noiseRestriction: string | null;
  allowFirePyro: boolean;
  allowConfetti: boolean;
  allowFoodBeverage: boolean;
  rentalPolicyText: string | null;
}

export interface VenueSummaryDTO {
  id: number;
  partnerId: number;
  regionZoneId: number;
  regionCode: string;
  regionNameKo: string;
  subRegionId: number;
  sidoName: string;
  sigunguName: string;
  subRegion: string;
  nameKo: string;
  nameEn: string;
  roadAddress: string;
  lat: number;
  lng: number;
  venueType: VenueType;
  genres: string[];
  approvalStatus: ApprovalStatus;
  totalSeats: number;
  seatTier: SeatTier;
  hasAccessibleSeats: boolean;
  wheelchairSeats: number;
  allowLateNightWork: boolean;
  monthlyAvailableDays: number;
  minBaseFeeKrw: number;
}

export interface VenueDetailDTO extends VenueSummaryDTO {
  detailAddress: string | null;
  description: string;
  seatFloorBreakdown: Record<string, number>;
  stageType: StageType;
  stageWidthM: number;
  stageDepthM: number;
  stageHeightM: number;
  battenCount: number;
  // Optional Appendix 1 section 7 (반입구 및 주차 정보)
  loadingDockHeightM: number | null;
  loadingDockWidthM: number | null;
  hasFreightElevator: boolean | null;
  parkingCapacity: number | null;
  // Required Appendix 1 section 8 (분장실 및 부대시설)
  dressingRoomCount: number;
  dressingRoomCapacity: number;
  hasRehearsalRoom: boolean;
  rehearsalRoomDetail: string | null;
  hasLobby: boolean;
  // Optional Appendix 1 section 9 (장비 현황 & PDF)
  equipment: VenueEquipmentDTO[];
  hasEquipmentPdf: boolean;
  equipmentPdfUrl: string | null;
  // Required Appendix 1 sections 10-12 (대관 조건)
  baseRates: VenueBaseRateDTO[];
  ancillaryFees: VenueAncillaryFeeDTO[];
  restrictions: VenueRestrictionsDTO;
  paymentDeadlineBusinessDays: number;
  depositRatePct: number;
  createdAt: string;
  updatedAt: string;
}

export interface VenueListResponse {
  items: VenueSummaryDTO[];
  total: number;
  page: number;
  limit: number;
}

export interface VenueMapRegionSummary {
  code: string;
  nameKo: string;
  venueCount: number;
  totalAvailableDays: number;
}

export interface VenueMapPin {
  id: number;
  nameKo: string;
  regionCode: string;
  subRegion: string;
  seatTier: SeatTier;
  totalSeats: number;
  lat: number;
  lng: number;
  monthlyAvailableDays: number;
  minBaseFeeKrw: number;
}

export interface VenueMapResponse {
  month: string;
  regionSummary: VenueMapRegionSummary[];
  pins: VenueMapPin[];
}

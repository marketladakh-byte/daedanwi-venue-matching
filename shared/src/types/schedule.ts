import type { DayType } from './venue.js';

export const CORE_ATOMIC_TIME_SLOTS = ['MORNING', 'AFTERNOON', 'EVENING'] as const;
export type CoreAtomicTimeSlot = (typeof CORE_ATOMIC_TIME_SLOTS)[number];

export const ATOMIC_TIME_SLOTS = [
  'MORNING',
  'AFTERNOON',
  'EVENING',
  'LATE_NIGHT_SETUP',
] as const;
export type AtomicTimeSlot = (typeof ATOMIC_TIME_SLOTS)[number];

export const TIME_SLOTS = [
  'MORNING',
  'AFTERNOON',
  'EVENING',
  'LATE_NIGHT_SETUP',
  'FULL_DAY',
] as const;
export type TimeSlot = (typeof TIME_SLOTS)[number];

export const TIME_SLOT_META: Record<
  TimeSlot,
  { labelKo: string; shortKo: string; startTime: string; endTime: string }
> = {
  MORNING: { labelKo: '오전 (09:00~12:00)', shortKo: '오전', startTime: '09:00', endTime: '12:00' },
  AFTERNOON: { labelKo: '오후 (13:00~17:00)', shortKo: '오후', startTime: '13:00', endTime: '17:00' },
  EVENING: { labelKo: '야간 (18:00~22:00)', shortKo: '야간', startTime: '18:00', endTime: '22:00' },
  LATE_NIGHT_SETUP: {
    labelKo: '심야 셋업 (22:00~02:00)',
    shortKo: '심야 셋업',
    startTime: '22:00',
    endTime: '02:00',
  },
  FULL_DAY: { labelKo: '전일 (09:00~22:00)', shortKo: '전일', startTime: '09:00', endTime: '22:00' },
};

export const SLOT_STATUSES = ['AVAILABLE', 'PENDING', 'OCCUPIED'] as const;
export type SlotStatus = (typeof SLOT_STATUSES)[number];

export const SLOT_STATUS_LABELS_KO: Record<SlotStatus, string> = {
  AVAILABLE: '가능',
  PENDING: '대기',
  OCCUPIED: '점유',
};

export const BLOCK_SOURCES = ['NONE', 'CONFIRMED_BOOKING', 'HOUSE_EVENT', 'MAINTENANCE'] as const;
export type BlockSource = (typeof BLOCK_SOURCES)[number];

export const PARTNER_BLOCK_TYPES = ['OPEN', 'HOUSE_EVENT', 'MAINTENANCE'] as const;
export type PartnerBlockType = (typeof PARTNER_BLOCK_TYPES)[number];

export const SCHEDULE_PHASES = ['SETUP', 'REHEARSAL', 'PERFORMANCE', 'STRIKE'] as const;
export type SchedulePhase = (typeof SCHEDULE_PHASES)[number];

export const SCHEDULE_PHASE_LABELS_KO: Record<SchedulePhase, string> = {
  SETUP: '무대 셋업',
  REHEARSAL: '리허설',
  PERFORMANCE: '본공연',
  STRIKE: '철수',
};

export interface SlotPhaseSummaryDTO {
  phase: SchedulePhase;
  startDatetime: string;
  endDatetime: string;
  notes?: string | null;
}

export interface SlotCellDTO {
  status: SlotStatus;
  blockSource: BlockSource;
  blockTitle?: string | null;
  queueCount: number;
  phases?: SlotPhaseSummaryDTO[];
  disabled?: boolean;
  disabledReason?: string;
}

export interface DayAvailabilityDTO {
  date: string;
  dayType: DayType;
  slots: Record<TimeSlot, SlotCellDTO>;
}

export interface VenueAvailabilityResponse {
  venueId: number;
  from: string;
  to: string;
  allowLateNightWork: boolean;
  days: DayAvailabilityDTO[];
}

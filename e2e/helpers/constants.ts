/**
 * Canonical opaque-box E2E constants strictly derived from
 * PROJECT.md § Interface Contracts §§ 1–3.
 *
 * Zero imports from shared/, server/, or client/.
 */

export const E2E_PORT = Number(process.env.E2E_PORT || '3100');

export const DEFAULT_BASE_URL =
  process.env.E2E_BASE_URL?.trim() || `http://127.0.0.1:${E2E_PORT}`;

export const MAINTENANCE_KEY =
  process.env.E2E_MAINTENANCE_KEY || 'e2e-maintenance-key';

export const DEMO_PASSWORD = process.env.E2E_DEMO_PASSWORD || 'Demo1234!';

export type UserRole = 'PLANNER' | 'PARTNER' | 'ADMIN';
export type PartnerApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface DemoAccountSpec {
  readonly email: string;
  readonly password: string;
  readonly role: UserRole;
  readonly org?: string;
  readonly partnerApprovalStatus?: PartnerApprovalStatus;
}

export const DEMO_ACCOUNTS = {
  planner1: {
    email: 'planner1@demo.kr',
    password: DEMO_PASSWORD,
    role: 'PLANNER',
    org: '서울문화기획',
  },
  planner2: {
    email: 'planner2@demo.kr',
    password: DEMO_PASSWORD,
    role: 'PLANNER',
    org: '전국투어프로덕션',
  },
  partner1: {
    email: 'partner1@demo.kr',
    password: DEMO_PASSWORD,
    role: 'PARTNER',
    partnerApprovalStatus: 'APPROVED',
  },
  partner2: {
    email: 'partner2@demo.kr',
    password: DEMO_PASSWORD,
    role: 'PARTNER',
    partnerApprovalStatus: 'APPROVED',
  },
  partnerPending: {
    email: 'partner_pending@demo.kr',
    password: DEMO_PASSWORD,
    role: 'PARTNER',
    partnerApprovalStatus: 'PENDING',
  },
  admin: {
    email: 'admin@demo.kr',
    password: DEMO_PASSWORD,
    role: 'ADMIN',
  },
} as const satisfies Record<string, DemoAccountSpec>;

export type DemoRoleKey = keyof typeof DEMO_ACCOUNTS;

export const REGION_CODES = [
  'CAPITAL',
  'CHUNGCHEONG',
  'HONAM',
  'YEONGNAM',
  'GANGWON_JEJU',
] as const;

export type RegionCode = (typeof REGION_CODES)[number];

export const REGION_NAMES_KO: Readonly<Record<RegionCode, string>> = {
  CAPITAL: '수도권',
  CHUNGCHEONG: '충청권',
  HONAM: '호남권',
  YEONGNAM: '영남권',
  GANGWON_JEJU: '강원/제주권',
};

export const SEAT_TIERS = ['SMALL', 'MEDIUM', 'LARGE'] as const;
export type SeatTier = (typeof SEAT_TIERS)[number];

export const TIME_SLOTS = [
  'MORNING',
  'AFTERNOON',
  'EVENING',
  'LATE_NIGHT_SETUP',
  'FULL_DAY',
] as const;

export type TimeSlot = (typeof TIME_SLOTS)[number];

export const CORE_ATOMIC_SLOTS = ['MORNING', 'AFTERNOON', 'EVENING'] as const;
export type CoreAtomicSlot = (typeof CORE_ATOMIC_SLOTS)[number];

export const SLOT_STATUSES = ['AVAILABLE', 'PENDING', 'OCCUPIED'] as const;
export type SlotStatus = (typeof SLOT_STATUSES)[number];

export const MANDATORY_DOC_TYPES = [
  'PERFORMANCE_PROPOSAL',
  'CAST_STAFF_ROSTER',
  'SAFETY_PLAN',
  'BUSINESS_REG_CERT',
] as const;

export type MandatoryDocType = (typeof MANDATORY_DOC_TYPES)[number];

export const ALL_DOC_TYPES = [...MANDATORY_DOC_TYPES, 'SUPPLEMENT'] as const;
export type BookingDocType = (typeof ALL_DOC_TYPES)[number];

export const SCHEDULE_PHASES = [
  'SETUP',
  'REHEARSAL',
  'PERFORMANCE',
  'STRIKE',
] as const;
export type SchedulePhase = (typeof SCHEDULE_PHASES)[number];

export const BOOKING_STATUSES = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'SUPPLEMENT_REQUESTED',
  'CONDITIONALLY_APPROVED',
  'APPROVED',
  'CONTRACT_SIGNED',
  'PAYMENT_PENDING',
  'CONFIRMED',
  'REJECTED',
  'AUTO_CANCELLED',
  'CANCELLED',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const PAYMENT_METHODS = [
  'CARD',
  'VIRTUAL_ACCOUNT',
  'BANK_TRANSFER',
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_TYPES = ['DEPOSIT', 'FULL'] as const;
export type PaymentType = (typeof PAYMENT_TYPES)[number];

export const SCHEDULE_BLOCK_TYPES = [
  'OPEN',
  'HOUSE_EVENT',
  'MAINTENANCE',
] as const;
export type ScheduleBlockType = (typeof SCHEDULE_BLOCK_TYPES)[number];

export const AUTO_REJECT_COMPETING_REASON =
  '선순위 대관 최종 확정으로 인한 자동 반려';

export const CHEONGJU_VENUE_NAME = '청주예술의전당 대공연장';

export const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;
export const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;

/**
 * Every stable data-testid contracted in PROJECT.md § Interface Contracts § 3.
 */
export const TEST_IDS = {
  // Navigation
  navExplore: 'nav-explore',
  navTourPlanner: 'nav-tour-planner',
  navBookings: 'nav-bookings',
  navPlannerAnalytics: 'nav-planner-analytics',
  navPartner: 'nav-partner',
  navAdmin: 'nav-admin',
  navNotifications: 'nav-notifications',
  navLogin: 'nav-login',
  navLogout: 'nav-logout',

  // Login
  loginEmail: 'login-email',
  loginPassword: 'login-password',
  loginSubmit: 'login-submit',
  demoLoginPlanner1: 'demo-login-planner1',
  demoLoginPlanner2: 'demo-login-planner2',
  demoLoginPartner1: 'demo-login-partner1',
  demoLoginPartner2: 'demo-login-partner2',
  demoLoginAdmin: 'demo-login-admin',
  demoLogin: (
    role: 'planner1' | 'planner2' | 'partner1' | 'partner2' | 'admin',
  ): string => `demo-login-${role}`,

  // Explore / Map
  koreaRegionMap: 'korea-region-map',
  mapRegionCAPITAL: 'map-region-CAPITAL',
  mapRegionCHUNGCHEONG: 'map-region-CHUNGCHEONG',
  mapRegionHONAM: 'map-region-HONAM',
  mapRegionYEONGNAM: 'map-region-YEONGNAM',
  mapRegionGANGWON_JEJU: 'map-region-GANGWON_JEJU',
  mapRegion: (regionCode: RegionCode): string => `map-region-${regionCode}`,
  mapPin: (venueId: string | number): string => `map-pin-${venueId}`,
  filterRegion: 'filter-region',
  filterSigungu: 'filter-sigungu',
  filterSeatTier: 'filter-seat-tier',
  filterSearchInput: 'filter-search-input',
  venueCard: (venueId: string | number): string => `venue-card-${venueId}`,

  // Venue Detail & Schedule
  viewToggleCalendar: 'view-toggle-calendar',
  viewToggleTimeline: 'view-toggle-timeline',
  availabilityCalendar: 'availability-calendar',
  availabilityTimeline: 'availability-timeline',
  slotCell: (date: string, slot: TimeSlot): string =>
    `slot-cell-${date}-${slot}`,
  btnAddToTour: 'btn-add-to-tour',
  btnApplyBooking: 'btn-apply-booking',

  // Tour Planner
  tourPlanList: 'tour-plan-list',
  tourComparisonGrid: 'tour-comparison-grid',
  tourConflictBanner: 'tour-conflict-banner',
  tourStaleAlert: 'tour-stale-alert',

  // Booking / Workflow
  bookingWizard: 'booking-wizard',
  bookingSubmit: 'booking-submit',
  bookingStatusBadge: 'booking-status-badge',
  bookingQueueBadge: 'booking-queue-badge',
  btnEsignOpen: 'btn-esign-open',
  btnEsignConfirm: 'btn-esign-confirm',
  btnPayOpen: 'btn-pay-open',
  btnPayConfirm: 'btn-pay-confirm',
  btnExportXlsx: 'btn-export-xlsx',
  btnExportPdf: 'btn-export-pdf',

  // Partner / Admin
  partnerVenueForm: 'partner-venue-form',
  partnerScheduleBlocker: 'partner-schedule-blocker',
  partnerReviewQueue: 'partner-review-queue',
  adminPartnerApprovals: 'admin-partner-approvals',
  adminRegionMaster: 'admin-region-master',
  adminCsTickets: 'admin-cs-tickets',
} as const;

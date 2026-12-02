import type { AtomicTimeSlot, SchedulePhase, TimeSlot } from './schedule.js';
import type { UserRole } from './user.js';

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

export const BOOKING_STATUS_LABELS_KO: Record<BookingStatus, string> = {
  SUBMITTED: '신청 완료',
  UNDER_REVIEW: '서류 심사 중',
  SUPPLEMENT_REQUESTED: '보완 대기',
  CONDITIONALLY_APPROVED: '조건부 승인',
  APPROVED: '승인 완료',
  CONTRACT_SIGNED: '계약서 전자서명 완료',
  PAYMENT_PENDING: '결제 대기',
  CONFIRMED: '최종 확정',
  REJECTED: '반려',
  AUTO_CANCELLED: '기한 만료 자동 취소',
  CANCELLED: '신청 취소',
};

export const BOOKING_ACTIONS = [
  'START_REVIEW',
  'REQUEST_SUPPLEMENT',
  'RESUBMIT_SUPPLEMENT',
  'CONDITIONAL_APPROVE',
  'ACCEPT_CONDITIONS',
  'APPROVE',
  'REJECT',
  'SIGN_CONTRACT',
  'INITIATE_PAYMENT',
  'CONFIRM_PAYMENT',
  'AUTO_CANCEL',
  'CANCEL',
] as const;
export type BookingAction = (typeof BOOKING_ACTIONS)[number];

export const MANDATORY_DOCUMENT_TYPES = [
  'PERFORMANCE_PROPOSAL',
  'CAST_STAFF_ROSTER',
  'SAFETY_PLAN',
  'BUSINESS_REG_CERT',
] as const;
export type MandatoryDocumentType = (typeof MANDATORY_DOCUMENT_TYPES)[number];

export const DOCUMENT_TYPES = [
  ...MANDATORY_DOCUMENT_TYPES,
  'SUPPLEMENT',
  'CONDITIONAL_DOC',
  'SIGNED_CONTRACT',
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const DOCUMENT_TYPE_LABELS_KO: Record<DocumentType, string> = {
  PERFORMANCE_PROPOSAL: '공연 기획서',
  CAST_STAFF_ROSTER: '출연진/스태프 명단',
  SAFETY_PLAN: '안전 관리 계획서',
  BUSINESS_REG_CERT: '사업자등록증',
  SUPPLEMENT: '보완 서류',
  CONDITIONAL_DOC: '조건부 승인 추가 서류',
  SIGNED_CONTRACT: '전자서명 계약서',
};

export const PAYMENT_METHODS = ['CARD', 'VIRTUAL_ACCOUNT', 'BANK_TRANSFER'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_TYPES = ['DEPOSIT', 'BALANCE', 'FULL'] as const;
export type PaymentType = (typeof PAYMENT_TYPES)[number];

export const PAYMENT_STATUSES = [
  'READY',
  'WAITING_FOR_DEPOSIT',
  'PAID',
  'FAILED',
  'CANCELLED',
  'REFUNDED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const CONTRACT_STATUSES = [
  'DRAFT',
  'SENT',
  'SIGNED',
  'COMPLETED',
  'VOIDED',
] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export const NOTIFICATION_CHANNELS = ['IN_APP', 'PUSH', 'EMAIL', 'ALIMTALK', 'SMS'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_DELIVERY_STATUSES = [
  'PENDING',
  'SENT',
  'FAILED',
  'FALLBACK_SENT',
] as const;
export type NotificationDeliveryStatus = (typeof NOTIFICATION_DELIVERY_STATUSES)[number];

export interface BookingSlotDTO {
  id: number;
  slotDate: string;
  timeSlot: AtomicTimeSlot;
  requestedSlot?: TimeSlot;
  queueNumber: number;
}

export interface BookingScheduleSegmentDTO {
  id: number;
  phase: SchedulePhase;
  startDatetime: string;
  endDatetime: string;
  notes: string | null;
}

export interface BookingDocumentDTO {
  id: number;
  docType: DocumentType;
  version: number;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  checksumSha256: string;
  supplementNote: string | null;
  uploadedBy: number;
  uploadedAt: string;
}

export interface BookingStatusHistoryDTO {
  id: number;
  fromStatus: BookingStatus | null;
  toStatus: BookingStatus;
  actorId: number | null;
  actorRole: UserRole | 'SYSTEM';
  action: string;
  reason: string | null;
  createdAt: string;
}

export interface ContractDTO {
  id: number;
  bookingId: number;
  provider: string;
  externalDocumentId: string;
  status: ContractStatus;
  signerName: string | null;
  contractHash: string | null;
  signedAt: string | null;
  expiresAt: string | null;
}

export interface PaymentDTO {
  id: number;
  bookingId: number;
  paymentType: PaymentType;
  method: PaymentMethod;
  pgProvider: string;
  pgTransactionId: string;
  amountKrw: number;
  status: PaymentStatus;
  virtualAccountInfo: { bankName: string; accountNumber: string; dueAt: string } | null;
  paidAt: string | null;
  refundedAt: string | null;
  receiptNo: string | null;
}

export interface BookingSummaryDTO {
  id: number;
  applicationNo: string;
  venueId: number;
  venueNameKo: string;
  regionCode: string;
  regionNameKo: string;
  plannerId: number;
  plannerName: string;
  performanceTitle: string;
  performanceGenre: string;
  expectedAudienceCount: number;
  status: BookingStatus;
  queueNumber: number;
  slots: BookingSlotDTO[];
  baseFeeKrw: number;
  ancillaryFeeKrw: number;
  vatKrw: number;
  totalFeeKrw: number;
  depositFeeKrw: number;
  submittedAt: string;
  approvedAt: string | null;
  paymentDueAt: string | null;
  confirmedAt: string | null;
}

export interface BookingDetailDTO extends BookingSummaryDTO {
  tourPlanId: number | null;
  hostOrg: string;
  organizerOrg: string;
  organizerContact: string | null;
  reviewComment: string | null;
  rejectionReason: string | null;
  supplementRequestReason: string | null;
  conditionalTerms: string | null;
  scheduleSegments: BookingScheduleSegmentDTO[];
  documents: BookingDocumentDTO[];
  statusHistory: BookingStatusHistoryDTO[];
  contract: ContractDTO | null;
  payments: PaymentDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateBookingResponse {
  booking: BookingDetailDTO;
  queueNumbers: Array<{ slotDate: string; timeSlot: AtomicTimeSlot; queueNumber: number }>;
}

export interface NotificationDTO {
  id: number;
  userId: number;
  bookingId: number | null;
  eventType: string;
  channel: NotificationChannel;
  title: string;
  body: string;
  deliveryStatus: NotificationDeliveryStatus;
  isRead: boolean;
  sentAt: string | null;
  createdAt: string;
}

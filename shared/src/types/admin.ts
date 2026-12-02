export const CS_TICKET_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED'] as const;
export type CsTicketStatus = (typeof CS_TICKET_STATUSES)[number];

export const CS_TICKET_STATUS_LABELS_KO: Record<CsTicketStatus, string> = {
  OPEN: '접수 대기',
  IN_PROGRESS: '처리 중',
  RESOLVED: '해결 완료',
};

export const CS_TICKET_CATEGORIES = [
  'BOOKING',
  'CONTRACT',
  'PAYMENT',
  'VENUE',
  'ACCOUNT',
  'GENERAL',
  'OTHER',
] as const;
export type CsTicketCategory = (typeof CS_TICKET_CATEGORIES)[number];

export const CS_TICKET_CATEGORY_LABELS_KO: Record<CsTicketCategory, string> = {
  BOOKING: '대관 신청/심사',
  CONTRACT: '전자계약',
  PAYMENT: '결제/정산',
  VENUE: '공연장 정보',
  ACCOUNT: '계정/권한',
  GENERAL: '일반 문의',
  OTHER: '기타',
};

export interface CsTicketDTO {
  id: number;
  userId: number;
  bookingId: number | null;
  userEmail?: string;
  userName?: string;
  category: CsTicketCategory;
  subject: string;
  body: string;
  status: CsTicketStatus;
  adminReply: string | null;
  resolvedBy: number | null;
  createdAt: string;
  resolvedAt: string | null;
  updatedAt: string;
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface HealthResponse {
  status: 'ok';
  db: 'ok' | 'error';
  timestamp: string;
}

export interface MaintenanceResponse {
  expiredCount: number;
  dDayRemindersSent: number;
}

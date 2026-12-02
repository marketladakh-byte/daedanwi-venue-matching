export const USER_ROLES = ['PLANNER', 'PARTNER', 'ADMIN'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const USER_ROLE_LABELS_KO: Record<UserRole, string> = {
  PLANNER: '공연 기획자',
  PARTNER: '공연장 운영자',
  ADMIN: '시스템 관리자',
};

export const PARTNER_APPROVAL_STATUSES = ['NONE', 'PENDING', 'APPROVED', 'REJECTED'] as const;
export type PartnerApprovalStatus = (typeof PARTNER_APPROVAL_STATUSES)[number];

export const PARTNER_APPROVAL_LABELS_KO: Record<PartnerApprovalStatus, string> = {
  NONE: '해당 없음',
  PENDING: '승인 대기',
  APPROVED: '승인 완료',
  REJECTED: '반려',
};

/** Safe public/authenticated user DTO. NEVER includes passwordHash or *_enc columns. */
export interface UserDTO {
  id: number;
  email: string;
  name: string;
  role: UserRole;
  organization: string | null;
  phone: string | null;
  businessRegNo: string | null;
  partnerApprovalStatus: PartnerApprovalStatus;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuthTokenPayload {
  sub: number;
  email: string;
  role: UserRole;
  iat?: number;
  exp?: number;
}

export interface AuthResponse {
  user: UserDTO;
  token: string;
}

export interface MeResponse {
  user: UserDTO;
}

export interface LogoutResponse {
  ok: true;
}

import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from '@venue/shared';
import type { AuthenticatedUser } from './auth.js';
import { forbidden, unauthorized } from './errorHandler.js';

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(unauthorized('인증이 필요합니다.', 'UNAUTHORIZED'));
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      next(forbidden('이 작업을 수행할 권한이 없습니다.', 'FORBIDDEN'));
      return;
    }
    next();
  };
}

export function requireApprovedPartner(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(unauthorized('인증이 필요합니다.', 'UNAUTHORIZED'));
    return;
  }
  if (req.user.role === 'ADMIN') {
    next();
    return;
  }
  if (req.user.role !== 'PARTNER') {
    next(forbidden('공연장 운영자 권한이 필요합니다.', 'FORBIDDEN'));
    return;
  }
  if (req.user.partnerApprovalStatus !== 'APPROVED') {
    next(
      forbidden(
        '관리자의 파트너 입점 승인이 완료된 후 이용 가능합니다.',
        'PARTNER_NOT_APPROVED',
      ),
    );
    return;
  }
  next();
}

export function assertSelfOrAdmin(user: AuthenticatedUser, targetUserId: number): void {
  if (user.role === 'ADMIN' || user.id === targetUserId) {
    return;
  }
  throw forbidden('본인 또는 관리자만 접근할 수 있습니다.', 'FORBIDDEN');
}

export function assertVenueOwnerOrAdmin(user: AuthenticatedUser, venuePartnerId: number): void {
  if (user.role === 'ADMIN') {
    return;
  }
  if (user.role === 'PARTNER' && user.id === venuePartnerId) {
    return;
  }
  throw forbidden('해당 공연장의 운영자 또는 관리자만 접근할 수 있습니다.', 'FORBIDDEN');
}

export function assertBookingAccess(
  user: AuthenticatedUser,
  booking: { plannerId: number; venuePartnerId: number },
): void {
  if (user.role === 'ADMIN') {
    return;
  }
  if (user.role === 'PLANNER' && user.id === booking.plannerId) {
    return;
  }
  if (user.role === 'PARTNER' && user.id === booking.venuePartnerId) {
    return;
  }
  throw forbidden('해당 대관 신청에 대한 접근 권한이 없습니다.', 'FORBIDDEN');
}

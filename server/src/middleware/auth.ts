import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { PartnerApprovalStatus, UserRole } from '@venue/shared';
import type { AppConfig } from '../config/env.js';
import type { DbInstance } from '../db/connection.js';
import { unauthorized } from './errorHandler.js';

export interface AuthenticatedUser {
  id: number;
  email: string;
  name: string;
  role: UserRole;
  organization: string | null;
  partnerApprovalStatus: PartnerApprovalStatus;
  isActive: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

interface LiveUserRow {
  id: number;
  email: string;
  name: string;
  role: UserRole;
  organization: string;
  partner_approval_status: PartnerApprovalStatus;
  is_active: number;
}

export function extractAuthToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token.length > 0) {
      return token;
    }
  }

  const cookieToken = (req.cookies as Record<string, unknown> | undefined)?.auth_token;
  if (typeof cookieToken === 'string' && cookieToken.trim().length > 0) {
    return cookieToken.trim();
  }

  return null;
}

export interface AuthMiddleware {
  attachUser: (req: Request, res: Response, next: NextFunction) => void;
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
}

function verifyJwtSubject(token: string, jwtSecret: string): number | null {
  try {
    const decoded = jwt.verify(token, jwtSecret, {
      algorithms: ['HS256'],
    });
    if (typeof decoded !== 'object' || decoded === null) {
      return null;
    }
    const rawSub = (decoded as jwt.JwtPayload).sub;
    const userId = typeof rawSub === 'number' ? rawSub : Number(rawSub);
    if (!Number.isInteger(userId) || userId <= 0) {
      return null;
    }
    return userId;
  } catch {
    return null;
  }
}

export function createAuthMiddleware(db: DbInstance, config: AppConfig): AuthMiddleware {
  const findLiveUserStmt = db.prepare<[number], LiveUserRow>(
    `SELECT id, email, name, role, organization, partner_approval_status, is_active
     FROM users
     WHERE id = ?`,
  );

  function toAuthUser(row: LiveUserRow): AuthenticatedUser {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      organization: row.organization ? row.organization : null,
      partnerApprovalStatus: row.partner_approval_status,
      isActive: row.is_active === 1,
    };
  }

  const attachUser = (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractAuthToken(req);
    if (!token) {
      next();
      return;
    }

    const userId = verifyJwtSubject(token, config.JWT_SECRET);
    if (!userId) {
      next();
      return;
    }

    const row = findLiveUserStmt.get(userId);
    if (row && row.is_active === 1) {
      req.user = toAuthUser(row);
    }
    next();
  };

  const requireAuth = (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractAuthToken(req);
    if (!token) {
      next(unauthorized('로그인이 필요합니다.', 'UNAUTHORIZED'));
      return;
    }

    const userId = verifyJwtSubject(token, config.JWT_SECRET);
    if (!userId) {
      next(unauthorized('유효하지 않거나 만료된 인증 토큰입니다.', 'INVALID_TOKEN'));
      return;
    }

    const row = findLiveUserStmt.get(userId);
    if (!row) {
      next(unauthorized('유효하지 않은 사용자 계정입니다.', 'INVALID_TOKEN'));
      return;
    }
    if (row.is_active !== 1) {
      next(unauthorized('비활성화된 계정입니다. 관리자에게 문의하세요.', 'ACCOUNT_INACTIVE'));
      return;
    }

    req.user = toAuthUser(row);
    next();
  };

  return { attachUser, requireAuth };
}

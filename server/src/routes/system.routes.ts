import { Router } from 'express';
import type { AppConfig } from '../config/env.js';
import type { AuthMiddleware } from '../middleware/auth.js';
import { forbidden, unauthorized } from '../middleware/errorHandler.js';
import { BookingService } from '../services/booking.service.js';

export function createSystemRouter(
  bookingService: BookingService,
  authMiddleware: AuthMiddleware,
  config: AppConfig,
): Router {
  const router = Router();

  router.post('/run-maintenance', authMiddleware.attachUser, (req, res, next) => {
    try {
      const headerKey = req.header('X-Maintenance-Key');
      const hasValidKey = Boolean(headerKey && headerKey === config.MAINTENANCE_KEY);
      const isAdmin = req.user?.role === 'ADMIN';

      if (!hasValidKey && !isAdmin) {
        if (!req.user) {
          throw unauthorized('시스템 유지보수 실행 권한이 없습니다.', 'UNAUTHORIZED');
        }
        throw forbidden('관리자 또는 유효한 유지보수 키가 필요합니다.', 'FORBIDDEN');
      }

      const rawBody = (req.body ?? {}) as Record<string, unknown>;
      const asOf = typeof rawBody.asOf === 'string' && rawBody.asOf.trim() ? rawBody.asOf.trim() : undefined;
      const result = bookingService.runMaintenance(asOf);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

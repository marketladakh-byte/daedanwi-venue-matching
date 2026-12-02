import { Router } from 'express';
import type { AuthMiddleware } from '../middleware/auth.js';
import { notFound } from '../middleware/errorHandler.js';
import { NotificationService } from '../services/notification.service.js';

function parsePositiveInt(raw: string, label = 'id'): number {
  if (!/^\d+$/.test(raw)) {
    throw notFound(`요청하신 ${label} 리소스를 찾을 수 없습니다.`, 'NOT_FOUND');
  }
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw notFound(`요청하신 ${label} 리소스를 찾을 수 없습니다.`, 'NOT_FOUND');
  }
  return num;
}

export function createNotificationsRouter(
  notificationService: NotificationService,
  authMiddleware: AuthMiddleware,
): Router {
  const router = Router();

  router.use(authMiddleware.requireAuth);

  router.get('/', (req, res, next) => {
    try {
      const unreadOnly = req.query.unreadOnly === 'true' || req.query.unreadOnly === '1';
      const channel = typeof req.query.channel === 'string' && req.query.channel.trim() ? req.query.channel.trim() : undefined;
      const limit =
        typeof req.query.limit === 'string' && /^\d+$/.test(req.query.limit)
          ? Number(req.query.limit)
          : undefined;
      const data = notificationService.listForUser(req.user!, { unreadOnly, channel, limit });
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id/read', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'notificationId');
      const notification = notificationService.markRead(id, req.user!);
      res.status(200).json({ notification });
    } catch (err) {
      next(err);
    }
  });

  router.post('/read-all', (req, res, next) => {
    try {
      const result = notificationService.markAllRead(req.user!);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

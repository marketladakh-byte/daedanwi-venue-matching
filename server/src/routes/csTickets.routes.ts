import { Router } from 'express';
import { createCsTicketSchema } from '@venue/shared';
import type { AuthMiddleware } from '../middleware/auth.js';
import { AdminService } from '../services/admin.service.js';

export function createCsTicketsRouter(
  adminService: AdminService,
  authMiddleware: AuthMiddleware,
): Router {
  const router = Router();

  router.use(authMiddleware.requireAuth);

  router.get('/', (req, res, next) => {
    try {
      const tickets = adminService.listCsTickets(req.user!);
      res.status(200).json({ tickets, items: tickets });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', (req, res, next) => {
    try {
      const raw = (req.body ?? {}) as Record<string, unknown>;
      const normalized = {
        ...raw,
        body: raw.body ?? raw.content,
        bookingId:
          raw.bookingId === undefined || raw.bookingId === null || raw.bookingId === ''
            ? undefined
            : Number(raw.bookingId),
      };
      const input = createCsTicketSchema.parse(normalized);
      const ticket = adminService.createCsTicket(req.user!, input);
      res.status(201).json({ ticket });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

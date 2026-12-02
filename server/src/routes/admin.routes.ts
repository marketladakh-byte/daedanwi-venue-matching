import { Router } from 'express';
import {
  createRegionSchema,
  partnerApprovalSchema,
  updateCsTicketSchema,
  updateRegionSchema,
  updateUserRoleSchema,
  venueApprovalSchema,
} from '@venue/shared';
import type { AuthMiddleware } from '../middleware/auth.js';
import { notFound } from '../middleware/errorHandler.js';
import { requireRole } from '../middleware/rbac.js';
import { AdminService } from '../services/admin.service.js';
import { AnalyticsService } from '../services/analytics.service.js';
import { PartnerService } from '../services/partner.service.js';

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

export function createAdminRouter(
  adminService: AdminService,
  partnerService: PartnerService,
  analyticsService: AnalyticsService,
  authMiddleware: AuthMiddleware,
): Router {
  const router = Router();

  router.use(authMiddleware.requireAuth, requireRole('ADMIN'));

  // Regions master
  router.get('/regions', (_req, res, next) => {
    try {
      const regions = adminService.listRegions();
      res.status(200).json({ regions, items: regions });
    } catch (err) {
      next(err);
    }
  });

  router.post('/regions', (req, res, next) => {
    try {
      const raw = (req.body ?? {}) as Record<string, unknown>;
      const input = createRegionSchema.parse({
        ...raw,
        centerLat: raw.centerLat ?? 36.5,
        centerLng: raw.centerLng ?? 127.5,
      });
      const region = adminService.createRegion(input);
      res.status(201).json({ region });
    } catch (err) {
      next(err);
    }
  });

  router.put('/regions/:id', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'regionId');
      const input = updateRegionSchema.parse(req.body ?? {});
      const region = adminService.updateRegion(id, input);
      res.status(200).json({ region });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/regions/:id', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'regionId');
      const result = adminService.deleteRegion(id);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Partner onboarding approvals
  router.get('/partners', (_req, res, next) => {
    try {
      const partners = adminService.listPartners();
      res.status(200).json({ partners, items: partners });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/partners/:id/approval', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'partnerId');
      const input = partnerApprovalSchema.parse(req.body ?? {});
      const partner = adminService.approvePartner(id, input);
      res.status(200).json({ partner });
    } catch (err) {
      next(err);
    }
  });

  // Venue approvals & master editing
  router.get('/venues', (_req, res, next) => {
    try {
      const venues = adminService.listAdminVenues();
      res.status(200).json({ venues, items: venues });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/venues/:id/approval', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'venueId');
      const input = venueApprovalSchema.parse(req.body ?? {});
      const venue = adminService.approveVenue(id, input);
      res.status(200).json({ venue });
    } catch (err) {
      next(err);
    }
  });

  router.put('/venues/:id', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'venueId');
      const venue = partnerService.updateVenue(id, req.user!, (req.body ?? {}) as Record<string, unknown>);
      res.status(200).json({ venue });
    } catch (err) {
      next(err);
    }
  });

  // Users & RBAC
  router.get('/users', (_req, res, next) => {
    try {
      const users = adminService.listUsers();
      res.status(200).json({ users, items: users });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/users/:id/role', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'userId');
      const input = updateUserRoleSchema.parse(req.body ?? {});
      const user = adminService.updateUserRole(id, input.role);
      res.status(200).json({ user });
    } catch (err) {
      next(err);
    }
  });

  // Platform KPIs
  router.get('/analytics', (_req, res, next) => {
    try {
      const data = analyticsService.getAdminAnalytics();
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  // CS ticket resolution
  router.patch('/cs-tickets/:id', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'ticketId');
      const input = updateCsTicketSchema.parse(req.body ?? {});
      const ticket = adminService.updateCsTicket(id, req.user!, input);
      res.status(200).json({ ticket });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

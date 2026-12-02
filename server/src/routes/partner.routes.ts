import { Router } from 'express';
import { dateStrSchema, partnerScheduleUpdateSchema } from '@venue/shared';
import type { AuthMiddleware } from '../middleware/auth.js';
import { badRequest, notFound } from '../middleware/errorHandler.js';
import { requireRole } from '../middleware/rbac.js';
import { uploadSingleFile } from '../middleware/upload.js';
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

export function createPartnerRouter(
  partnerService: PartnerService,
  analyticsService: AnalyticsService,
  authMiddleware: AuthMiddleware,
): Router {
  const router = Router();

  router.use(authMiddleware.requireAuth, requireRole('PARTNER', 'ADMIN'));

  router.get('/venues', (req, res, next) => {
    try {
      const venues = partnerService.listPartnerVenues(req.user!);
      res.status(200).json({ venues, items: venues });
    } catch (err) {
      next(err);
    }
  });

  router.post('/venues', (req, res, next) => {
    try {
      const venue = partnerService.createVenue(req.user!, (req.body ?? {}) as Record<string, unknown>);
      res.status(201).json({ venue });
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

  router.post('/venues/:id/equipment-pdf', uploadSingleFile('file'), (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'venueId');
      if (!req.file) {
        throw badRequest('업로드할 PDF 파일(file)이 필요합니다.', 'FILE_REQUIRED');
      }
      const venue = partnerService.uploadEquipmentPdf(id, req.user!, req.file);
      res.status(200).json({ venue });
    } catch (err) {
      next(err);
    }
  });

  router.put('/venues/:id/schedules', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'venueId');
      const input = partnerScheduleUpdateSchema.parse(req.body ?? {});
      const result = partnerService.updateSchedule(id, req.user!, input);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/analytics', (req, res, next) => {
    try {
      const venueIdRaw = typeof req.query.venueId === 'string' ? req.query.venueId.trim() : '';
      if (!venueIdRaw) {
        throw badRequest('조회할 공연장 ID(venueId)를 지정해주세요.', 'VENUE_ID_REQUIRED');
      }
      const venueId = parsePositiveInt(venueIdRaw, 'venueId');
      const from =
        typeof req.query.from === 'string' && req.query.from.trim()
          ? dateStrSchema.parse(req.query.from.trim())
          : undefined;
      const to =
        typeof req.query.to === 'string' && req.query.to.trim()
          ? dateStrSchema.parse(req.query.to.trim())
          : undefined;

      const data = analyticsService.getPartnerAnalytics(req.user!, { venueId, from, to });
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

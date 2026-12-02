import fs from 'node:fs';
import { Router } from 'express';
import {
  venueAvailabilityQuerySchema,
  venueMapQuerySchema,
  venueSearchQuerySchema,
} from '@venue/shared';
import type { AuthMiddleware } from '../middleware/auth.js';
import { notFound } from '../middleware/errorHandler.js';
import { ScheduleService } from '../services/schedule.service.js';
import { VenueService } from '../services/venue.service.js';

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

export function createVenuesRouter(
  venueService: VenueService,
  scheduleService: ScheduleService,
  authMiddleware: AuthMiddleware,
): Router {
  const router = Router();

  router.get('/map', (req, res, next) => {
    try {
      const query = venueMapQuerySchema.parse(req.query);
      const data = venueService.getMapData(query);
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/', (req, res, next) => {
    try {
      const query = venueSearchQuerySchema.parse(req.query);
      const data = venueService.searchVenues(query);
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', authMiddleware.attachUser, (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'venueId');
      const venue = venueService.getVenueDetail(id, req.user);
      res.status(200).json({ venue });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/equipment-pdf', authMiddleware.attachUser, (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'venueId');
      const { filePath, originalName } = venueService.getEquipmentPdf(id, req.user);
      const encodedName = encodeURIComponent(originalName);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `inline; filename="equipment_${id}.pdf"; filename*=UTF-8''${encodedName}`,
      );
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/availability', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'venueId');
      const query = venueAvailabilityQuerySchema.parse(req.query);
      const data = scheduleService.getVenueAvailability(id, query.from, query.to);
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

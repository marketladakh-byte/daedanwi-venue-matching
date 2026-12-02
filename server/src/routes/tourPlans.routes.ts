import { Router } from 'express';
import {
  addTourPlanStopSchema,
  createTourPlanSchema,
  updateTourPlanSchema,
} from '@venue/shared';
import type { AuthMiddleware } from '../middleware/auth.js';
import { notFound } from '../middleware/errorHandler.js';
import { requireRole } from '../middleware/rbac.js';
import { TourPlanService } from '../services/tourPlan.service.js';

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

export function createTourPlansRouter(
  tourPlanService: TourPlanService,
  authMiddleware: AuthMiddleware,
): Router {
  const router = Router();

  router.use(authMiddleware.requireAuth, requireRole('PLANNER', 'ADMIN'));

  router.get('/', (req, res, next) => {
    try {
      const plans = tourPlanService.listPlans(req.user!);
      res.status(200).json({ items: plans, plans });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', (req, res, next) => {
    try {
      const input = createTourPlanSchema.parse(req.body);
      const plan = tourPlanService.createPlan(req.user!, input);
      res.status(201).json({ plan });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'tourPlanId');
      const plan = tourPlanService.getPlan(id, req.user!);
      res.status(200).json({ plan });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'tourPlanId');
      const input = updateTourPlanSchema.parse(req.body);
      const plan = tourPlanService.updatePlan(id, req.user!, input);
      res.status(200).json({ plan });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'tourPlanId');
      const result = tourPlanService.deletePlan(id, req.user!);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/stops', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'tourPlanId');
      const rawBody = (req.body ?? {}) as Record<string, unknown>;
      const normalized = {
        ...rawBody,
        venueId: typeof rawBody.venueId === 'string' ? Number(rawBody.venueId) : rawBody.venueId,
      };
      const input = addTourPlanStopSchema.parse(normalized);
      const stop = tourPlanService.addStop(id, req.user!, input);
      res.status(201).json({ stop });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id/stops/:stopId', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'tourPlanId');
      const stopId = parsePositiveInt(String(req.params.stopId), 'stopId');
      const result = tourPlanService.removeStop(id, stopId, req.user!);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/compare', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'tourPlanId');
      const comparison = tourPlanService.comparePlan(id, req.user!);
      res.status(200).json(comparison);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

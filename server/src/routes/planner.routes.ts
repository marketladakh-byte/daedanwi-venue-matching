import { Router } from 'express';
import { dateStrSchema } from '@venue/shared';
import type { AuthMiddleware } from '../middleware/auth.js';
import { badRequest } from '../middleware/errorHandler.js';
import { requireRole } from '../middleware/rbac.js';
import { AnalyticsService } from '../services/analytics.service.js';

function parsePlannerQuery(query: Record<string, unknown>): {
  from?: string;
  to?: string;
  region?: string;
  status?: string;
} {
  const from =
    typeof query.from === 'string' && query.from.trim()
      ? dateStrSchema.parse(query.from.trim())
      : undefined;
  const to =
    typeof query.to === 'string' && query.to.trim()
      ? dateStrSchema.parse(query.to.trim())
      : undefined;
  const region =
    typeof query.region === 'string' && query.region.trim() ? query.region.trim() : undefined;
  const status =
    typeof query.status === 'string' && query.status.trim() ? query.status.trim() : undefined;

  if (from && to && from > to) {
    throw badRequest('종료일(to)은 시작일(from)보다 같거나 늦어야 합니다.', 'INVALID_DATE_RANGE');
  }
  return { from, to, region, status };
}

export function createPlannerRouter(
  analyticsService: AnalyticsService,
  authMiddleware: AuthMiddleware,
): Router {
  const router = Router();

  router.use(authMiddleware.requireAuth, requireRole('PLANNER', 'ADMIN'));

  router.get('/analytics', (req, res, next) => {
    try {
      const filters = parsePlannerQuery(req.query as Record<string, unknown>);
      const data = analyticsService.getPlannerAnalytics(req.user!, filters);
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/analytics/export', async (req, res, next) => {
    try {
      const formatRaw =
        typeof req.query.format === 'string' ? req.query.format.trim().toLowerCase() : '';
      const filters = parsePlannerQuery(req.query as Record<string, unknown>);

      if (formatRaw === 'xlsx') {
        const buf = await analyticsService.exportPlannerAnalyticsXlsx(req.user!, filters);
        const filename = encodeURIComponent('대관_정산_내역.xlsx');
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="planner_settlements.xlsx"; filename*=UTF-8''${filename}`,
        );
        res.status(200).send(buf);
        return;
      }

      if (formatRaw === 'pdf') {
        const buf = await analyticsService.exportPlannerAnalyticsPdf(req.user!, filters);
        const filename = encodeURIComponent('대관_정산_리포트.pdf');
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="planner_settlements.pdf"; filename*=UTF-8''${filename}`,
        );
        res.status(200).send(buf);
        return;
      }

      throw badRequest(
        '지원하지 않는 내보내기 형식입니다. format=xlsx 또는 format=pdf를 지정해주세요.',
        'INVALID_EXPORT_FORMAT',
      );
    } catch (err) {
      next(err);
    }
  });

  return router;
}

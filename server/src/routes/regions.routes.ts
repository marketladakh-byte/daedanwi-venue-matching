import { Router } from 'express';
import { VenueService } from '../services/venue.service.js';

export function createRegionsRouter(venueService: VenueService): Router {
  const router = Router();

  router.get('/', (_req, res, next) => {
    try {
      const regions = venueService.listRegions();
      res.status(200).json({ regions });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

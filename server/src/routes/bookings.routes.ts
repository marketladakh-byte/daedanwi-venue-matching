import fs from 'node:fs';
import { Router } from 'express';
import { z } from 'zod';
import {
  BOOKING_ACTIONS,
  bookingDocumentMetaSchema,
  contractSignSchema,
  createBookingSchema,
  createPaymentSchema,
} from '@venue/shared';
import type { AuthMiddleware } from '../middleware/auth.js';
import { badRequest, notFound } from '../middleware/errorHandler.js';
import { requireRole } from '../middleware/rbac.js';
import { uploadAnyFiles, uploadSingleFile } from '../middleware/upload.js';
import { BookingService } from '../services/booking.service.js';
import { ContractPaymentService } from '../services/contractPayment.service.js';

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

function maybeJsonParse(val: unknown): unknown {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    (trimmed.startsWith('{') && trimmed.endsWith('}'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return val;
    }
  }
  return val;
}

function maybeNumber(val: unknown): unknown {
  if (typeof val === 'number') return val;
  if (typeof val === 'string' && val.trim().length > 0 && /^-?\d+(\.\d+)?$/.test(val.trim())) {
    return Number(val.trim());
  }
  return val;
}

function normalizeCreateBookingBody(raw: Record<string, unknown>): Record<string, unknown> {
  const slotsRaw = maybeJsonParse(raw.slots);
  const segmentsRaw = maybeJsonParse(raw.scheduleSegments);
  const ancillaryRaw = maybeJsonParse(raw.ancillaryItems);

  const normalizedAncillary = Array.isArray(ancillaryRaw)
    ? ancillaryRaw.map((item) => {
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          return {
            ...rec,
            feeId: maybeNumber(rec.feeId),
            quantity: maybeNumber(rec.quantity),
          };
        }
        return item;
      })
    : ancillaryRaw;

  const tourPlanRaw =
    raw.tourPlanId === '' || raw.tourPlanId === 'null' || raw.tourPlanId === undefined
      ? undefined
      : maybeNumber(raw.tourPlanId);

  return {
    ...raw,
    venueId: maybeNumber(raw.venueId),
    tourPlanId: tourPlanRaw,
    expectedAudienceCount: maybeNumber(raw.expectedAudienceCount),
    slots: slotsRaw,
    scheduleSegments: segmentsRaw,
    ...(normalizedAncillary !== undefined ? { ancillaryItems: normalizedAncillary } : {}),
  };
}

const transitionBodySchema = z.object({
  action: z.enum(BOOKING_ACTIONS),
  reason: z.string().max(2000).optional(),
  conditions: z.string().max(2000).optional(),
  paymentDeadlineBusinessDays: z.coerce.number().int().min(1).max(30).optional(),
});

export function createBookingsRouter(
  bookingService: BookingService,
  contractPaymentService: ContractPaymentService,
  authMiddleware: AuthMiddleware,
): Router {
  const router = Router();

  router.use(authMiddleware.requireAuth);

  router.post(
    '/',
    requireRole('PLANNER'),
    uploadAnyFiles(),
    (req, res, next) => {
      try {
        const normalized = normalizeCreateBookingBody((req.body ?? {}) as Record<string, unknown>);
        const input = createBookingSchema.parse(normalized);
        const files = Array.isArray(req.files) ? (req.files as Express.Multer.File[]) : [];
        const result = bookingService.createBooking(req.user!, input, files);
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/', (req, res, next) => {
    try {
      const status = typeof req.query.status === 'string' && req.query.status.trim() ? req.query.status.trim() : undefined;
      const region = typeof req.query.region === 'string' && req.query.region.trim() ? req.query.region.trim() : undefined;
      const venueId =
        typeof req.query.venueId === 'string' && req.query.venueId.trim()
          ? parsePositiveInt(req.query.venueId.trim(), 'venueId')
          : undefined;
      const items = bookingService.listBookings(req.user!, { status, venueId, region });
      res.status(200).json({ items, bookings: items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'bookingId');
      const booking = bookingService.getBooking(id, req.user!);
      res.status(200).json({ booking });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:id/documents',
    uploadSingleFile('file'),
    (req, res, next) => {
      try {
        const id = parsePositiveInt(String(req.params.id), 'bookingId');
        const meta = bookingDocumentMetaSchema.parse(req.body ?? {});
        if (!req.file) {
          throw badRequest('업로드할 파일(file)이 필요합니다.', 'FILE_REQUIRED');
        }
        const result = bookingService.uploadDocument(
          id,
          req.user!,
          meta.docType,
          req.file,
          meta.supplementNote,
        );
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/:id/documents/:docId', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'bookingId');
      const docId = parsePositiveInt(String(req.params.docId), 'docId');
      const file = bookingService.getDocumentForDownload(id, docId, req.user!);
      const encodedName = encodeURIComponent(file.originalFilename);
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="document_${docId}"; filename*=UTF-8''${encodedName}`,
      );
      fs.createReadStream(file.absolutePath).pipe(res);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/transition', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'bookingId');
      const input = transitionBodySchema.parse(req.body ?? {});
      const booking = bookingService.transitionBooking(id, req.user!, input);
      res.status(200).json({ booking });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/contract/sign', async (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'bookingId');
      const rawBody = (req.body ?? {}) as Record<string, unknown>;
      const input = contractSignSchema.parse({
        signerName: rawBody.signerName ?? req.user!.name,
        signatureData: rawBody.signatureData ?? `SIGNED_BY_${req.user!.id}_${Date.now()}`,
        agreedToTerms: rawBody.agreedToTerms ?? true,
      });
      const result = await contractPaymentService.signContract(id, req.user!, input);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/contract/pdf', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'bookingId');
      const file = contractPaymentService.getSignedContractPdf(id, req.user!);
      const encodedName = encodeURIComponent(file.filename);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `inline; filename="contract_${id}.pdf"; filename*=UTF-8''${encodedName}`,
      );
      fs.createReadStream(file.absolutePath).pipe(res);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/payments', (req, res, next) => {
    try {
      const id = parsePositiveInt(String(req.params.id), 'bookingId');
      const input = createPaymentSchema.parse(req.body ?? {});
      const result = contractPaymentService.processBookingPayment(id, req.user!, input);
      res.status(result.idempotentReplay ? 200 : 201).json({
        payment: result.payment,
        booking: result.booking,
        idempotentReplay: result.idempotentReplay,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

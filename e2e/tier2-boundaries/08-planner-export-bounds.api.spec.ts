import { expect, test } from '@playwright/test';
import {
  assertErrorEnvelope,
  createAnonymousClient,
  driveBookingToConfirmed,
  expectStatus,
  extractId,
  findCheongjuVenue,
  loginAs,
  registerFreshUser,
} from '../helpers/api';
import { CHEONGJU_VENUE_NAME } from '../helpers/constants';
import {
  assertValidKoreanPdf,
  assertXlsxContent,
  parseAndValidatePdf,
  parseAndValidateXlsx,
} from '../helpers/exportValidators';
import { allocateDate } from '../helpers/slotAllocator';

test.describe('Tier 2 Boundaries — Planner Analytics & Binary Excel/PDF Exports (F-17)', () => {
  test('T2-F17-01: GET /api/planner/analytics/export rejects unsupported (csv, docx) and missing format params', async () => {
    const { client: planner1 } = await loginAs('planner1');
    try {
      assertErrorEnvelope(
        await planner1.exportPlannerAnalytics('csv'),
        [400, 422],
        'T2-F17-01 format=csv',
      );
      assertErrorEnvelope(
        await planner1.exportPlannerAnalytics('docx'),
        [400, 422],
        'T2-F17-01 format=docx',
      );
      assertErrorEnvelope(
        await planner1.exportPlannerAnalytics(undefined),
        [400, 422],
        'T2-F17-01 missing format',
      );
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F17-02: GET /api/planner/analytics rejects inverted from > to date range', async () => {
    const { client: planner1 } = await loginAs('planner1');
    try {
      const res = await planner1.getPlannerAnalytics({
        from: '2028-12-31',
        to: '2028-01-01',
      });
      assertErrorEnvelope(res, [400, 422], 'T2-F17-02 inverted planner analytics range');
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F17-03: EC-17 fresh planner with 0 bookings gets zero-safe analytics and valid non-empty .xlsx & .pdf exports', async () => {
    const fresh = await registerFreshUser({
      role: 'PLANNER',
      prefix: 't2f1703_empty',
    });
    try {
      const analyticsRes = await fresh.client.getPlannerAnalytics();
      expectStatus(analyticsRes, 200, 'T2-F17-03 empty planner analytics');
      expect(analyticsRes.body.totalPaidKrw).toBe(0);
      expect(Array.isArray(analyticsRes.body.settlements)).toBe(true);
      expect(analyticsRes.body.settlements).toHaveLength(0);

      const xlsxRes = await fresh.client.exportPlannerAnalytics('xlsx');
      expectStatus(xlsxRes, 200, 'T2-F17-03 empty planner xlsx export');
      expect(xlsxRes.headers['content-type'] ?? '').toContain(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      expect(xlsxRes.buffer).toBeDefined();
      const parsedXlsx = parseAndValidateXlsx(xlsxRes.buffer!);
      expect(parsedXlsx.sheetPaths.length).toBeGreaterThanOrEqual(1);
      assertXlsxContent(parsedXlsx, { requireNoReplacementChar: true });

      const pdfRes = await fresh.client.exportPlannerAnalytics('pdf');
      expectStatus(pdfRes, 200, 'T2-F17-03 empty planner pdf export');
      expect(pdfRes.headers['content-type'] ?? '').toContain('application/pdf');
      expect(pdfRes.buffer).toBeDefined();
      const parsedPdf = parseAndValidatePdf(pdfRes.buffer!, { minBytes: 512 });
      expect(parsedPdf.hasHeader).toBe(true);
      expect(parsedPdf.hasEof).toBe(true);
      expect(parsedPdf.pageCount).toBeGreaterThanOrEqual(1);
    } finally {
      await fresh.client.dispose();
    }
  });

  test("T2-F17-04: EC-17 Korean + XML special characters preserve UTF-8 in .xlsx and embedded Korean font in .pdf", async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 56, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const specialTitle = "청주 갈라 콘서트 <2028> & '특별전'";

      const confirmed = await driveBookingToConfirmed({
        plannerClient: planner1,
        partnerClient: partner1,
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: specialTitle,
        method: 'CARD',
        paymentType: 'DEPOSIT',
      });
      expect(confirmed.booking.status).toBe('CONFIRMED');

      // Validate .xlsx binary structure & uncorrupted Hangul/XML entity decoding
      const xlsxRes = await planner1.exportPlannerAnalytics('xlsx');
      expectStatus(xlsxRes, 200, 'T2-F17-04 xlsx export');
      expect(xlsxRes.headers['content-type'] ?? '').toContain(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      expect(xlsxRes.buffer).toBeDefined();
      const parsedXlsx = parseAndValidateXlsx(xlsxRes.buffer!);
      assertXlsxContent(parsedXlsx, {
        mustContain: ['청주 갈라 콘서트', CHEONGJU_VENUE_NAME],
        requireNoReplacementChar: true,
      });

      // Validate .pdf binary structure & embedded Korean TrueType/CID font (anti-tofu)
      const pdfRes = await planner1.exportPlannerAnalytics('pdf');
      expectStatus(pdfRes, 200, 'T2-F17-04 pdf export');
      expect(pdfRes.headers['content-type'] ?? '').toContain('application/pdf');
      expect(pdfRes.buffer).toBeDefined();
      const parsedPdf = assertValidKoreanPdf(pdfRes.buffer!, {
        minBytes: 2000,
        requireEmbeddedFont: true,
      });
      expect(parsedPdf.hasHeader).toBe(true);
      expect(parsedPdf.hasEof).toBe(true);
      expect(parsedPdf.hasFontDescriptor).toBe(true);
      expect(parsedPdf.hasEmbeddedFontStream).toBe(true);
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F17-05: EC-18 planner analytics and export endpoints enforce 401 anonymous and 403 PARTNER role', async () => {
    const anon = await createAnonymousClient();
    const { client: partner1 } = await loginAs('partner1');

    try {
      assertErrorEnvelope(
        await anon.getPlannerAnalytics(),
        401,
        'T2-F17-05 anon GET /api/planner/analytics',
      );
      assertErrorEnvelope(
        await anon.exportPlannerAnalytics('xlsx'),
        401,
        'T2-F17-05 anon GET /api/planner/analytics/export',
      );

      assertErrorEnvelope(
        await partner1.getPlannerAnalytics(),
        403,
        'T2-F17-05 partner GET /api/planner/analytics',
      );
      assertErrorEnvelope(
        await partner1.exportPlannerAnalytics('xlsx'),
        403,
        'T2-F17-05 partner GET /api/planner/analytics/export',
      );
    } finally {
      await anon.dispose();
      await partner1.dispose();
    }
  });
});

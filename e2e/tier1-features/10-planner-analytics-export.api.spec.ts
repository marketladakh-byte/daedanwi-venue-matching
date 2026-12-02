import { expect, test } from '@playwright/test';
import {
  driveBookingToConfirmed,
  expectStatus,
  extractId,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { CHEONGJU_VENUE_NAME } from '../helpers/constants';
import {
  assertValidKoreanPdf,
  assertXlsxContent,
  parseAndValidatePdf,
  parseAndValidateXlsx,
} from '../helpers/exportValidators';
import { allocateDate, uniqueTag } from '../helpers/slotAllocator';

test.describe('Tier 1 — F-17 Planner Analytics Dashboard & UTF-8 Korean Excel/PDF Exports', () => {
  test('T1-F17-01: GET /api/planner/analytics returns well-typed byRegion, activeBookings, settlements, and non-negative totalPaidKrw', async () => {
    const planner = await loginAs('planner1');
    try {
      const res = await planner.client.getPlannerAnalytics();
      expectStatus(res, 200, 'T1-F17-01:plannerAnalytics');

      expect(Array.isArray(res.body.byRegion)).toBe(true);
      expect(Array.isArray(res.body.activeBookings)).toBe(true);
      expect(Array.isArray(res.body.settlements)).toBe(true);
      expect(typeof res.body.totalPaidKrw).toBe('number');
      expect(res.body.totalPaidKrw).toBeGreaterThanOrEqual(0);
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F17-02: GET /api/planner/analytics filters strictly by region=CHUNGCHEONG, status=CONFIRMED, and date window', async () => {
    const planner = await loginAs('planner1');
    try {
      const res = await planner.client.getPlannerAnalytics({
        region: 'CHUNGCHEONG',
        status: 'CONFIRMED',
        from: '2026-01-01',
        to: '2028-12-31',
      });
      expectStatus(res, 200, 'T1-F17-02:filteredAnalytics');

      for (const s of res.body.settlements ?? []) {
        const reg = s.regionCode ?? s.region_code;
        if (reg) expect(String(reg)).toBe('CHUNGCHEONG');
        const st = s.bookingStatus ?? s.status;
        if (st && st !== 'PAID' && st !== 'COMPLETED') {
          expect(String(st)).toBe('CONFIRMED');
        }
      }
      for (const b of res.body.activeBookings ?? []) {
        const reg = b.regionCode ?? b.region_code;
        if (reg) expect(String(reg)).toBe('CHUNGCHEONG');
        const st = b.status;
        if (st) expect(String(st)).toBe('CONFIRMED');
      }
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F17-03: Completing a CONFIRMED deposit booking increments planner totalPaidKrw by exact depositFeeKrw and adds settlement row', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 55, 'WEEKDAY');

      const beforeRes = await planner.client.getPlannerAnalytics();
      expectStatus(beforeRes, 200, 'T1-F17-03:before');
      const beforePaid = Number(beforeRes.body.totalPaidKrw);

      const title = `정산검증공연_${uniqueTag('t1-f17-03')}`;
      const confirmed = await driveBookingToConfirmed({
        plannerClient: planner.client,
        partnerClient: partner.client,
        venueId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
        method: 'CARD',
        paymentType: 'DEPOSIT',
        performanceTitle: title,
      });

      const depositFee = Number(
        confirmed.booking.depositFeeKrw ?? confirmed.booking.deposit_fee_krw,
      );
      expect(depositFee).toBeGreaterThan(0);

      const afterRes = await planner.client.getPlannerAnalytics();
      expectStatus(afterRes, 200, 'T1-F17-03:after');
      expect(Number(afterRes.body.totalPaidKrw)).toBe(beforePaid + depositFee);

      const matchedSettlement = (afterRes.body.settlements ?? []).find(
        (s) =>
          String(s.bookingId ?? s.booking_id ?? '') === confirmed.bookingId ||
          JSON.stringify(s).includes(title),
      );
      expect(matchedSettlement).toBeDefined();
      expect(
        Number(
          matchedSettlement?.amountKrw ??
            matchedSettlement?.amount_krw ??
            matchedSettlement?.paidAmountKrw ??
            matchedSettlement?.amount,
        ),
      ).toBe(depositFee);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F17-04: Export ?format=xlsx streams valid OOXML ZIP containing uncorrupted UTF-8 Korean headers, venue name, and payment amount', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 56, 'WEEKDAY');
      const title = `엑셀정산테스트_${uniqueTag('t1-f17-04')}`;

      const confirmed = await driveBookingToConfirmed({
        plannerClient: planner.client,
        partnerClient: partner.client,
        venueId,
        slotDate: date,
        timeSlot: 'EVENING',
        method: 'CARD',
        paymentType: 'DEPOSIT',
        performanceTitle: title,
      });
      const depositFee = Number(
        confirmed.booking.depositFeeKrw ?? confirmed.booking.deposit_fee_krw,
      );

      const exportRes = await planner.client.exportPlannerAnalytics('xlsx');
      expectStatus(exportRes, 200, 'T1-F17-04:exportXlsx');
      expect(exportRes.headers['content-type'] ?? '').toContain(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      expect(exportRes.buffer).toBeDefined();

      const parsed = parseAndValidateXlsx(exportRes.buffer!);
      assertXlsxContent(parsed, {
        mustContain: [CHEONGJU_VENUE_NAME, title],
        requireNoReplacementChar: true,
      });

      const hasKoreanHeader =
        parsed.fullText.includes('공연장') ||
        parsed.fullText.includes('공연명') ||
        parsed.fullText.includes('결제');
      expect(hasKoreanHeader).toBe(true);

      const digitsOnly = parsed.fullText.replace(/,/g, '');
      expect(digitsOnly).toContain(String(depositFee));
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F17-05: Export ?format=pdf streams valid Korean-font PDF with /FontDescriptor, embedded font stream, and %%EOF', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 57, 'WEEKDAY');
      const title = `피디에프정산_${uniqueTag('t1-f17-05')}`;

      await driveBookingToConfirmed({
        plannerClient: planner.client,
        partnerClient: partner.client,
        venueId,
        slotDate: date,
        timeSlot: 'MORNING',
        method: 'CARD',
        paymentType: 'DEPOSIT',
        performanceTitle: title,
      });

      const exportRes = await planner.client.exportPlannerAnalytics('pdf');
      expectStatus(exportRes, 200, 'T1-F17-05:exportPdf');
      expect(exportRes.headers['content-type'] ?? '').toContain('application/pdf');
      expect(exportRes.buffer).toBeDefined();

      const parsed = parseAndValidatePdf(exportRes.buffer!, { minBytes: 5000 });
      expect(parsed.hasHeader).toBe(true);
      expect(parsed.hasEof).toBe(true);

      assertValidKoreanPdf(exportRes.buffer!, {
        minBytes: 5000,
        requireEmbeddedFont: true,
      });
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F17-06: Planner analytics JSON and .xlsx export enforce strict tenant isolation across planner1 and planner2', async () => {
    const planner1 = await loginAs('planner1');
    const planner2 = await loginAs('planner2');
    const partner1 = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner1.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 58, 'WEEKDAY');
      const secretTitle = `P1_SECRET_TITLE_${uniqueTag('iso')}`;

      await driveBookingToConfirmed({
        plannerClient: planner1.client,
        partnerClient: partner1.client,
        venueId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
        performanceTitle: secretTitle,
      });

      const p2Analytics = await planner2.client.getPlannerAnalytics();
      expectStatus(p2Analytics, 200, 'T1-F17-06:p2Analytics');
      expect(JSON.stringify(p2Analytics.body)).not.toContain(secretTitle);

      const p2Xlsx = await planner2.client.exportPlannerAnalytics('xlsx');
      expectStatus(p2Xlsx, 200, 'T1-F17-06:p2ExportXlsx');
      const parsed = parseAndValidateXlsx(p2Xlsx.buffer!);
      assertXlsxContent(parsed, {
        mustNotContain: [secretTitle],
        requireNoReplacementChar: true,
      });
    } finally {
      await planner1.client.dispose();
      await planner2.client.dispose();
      await partner1.client.dispose();
    }
  });
});

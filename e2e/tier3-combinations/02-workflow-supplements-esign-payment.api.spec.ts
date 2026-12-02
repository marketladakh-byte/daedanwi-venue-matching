import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  ApiClient,
  assertErrorEnvelope,
  createAnonymousClient,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  extractVenue,
  findCheongjuVenue,
  loginAs,
  registerFreshUser,
} from '../helpers/api';
import { assertValidKoreanPdf } from '../helpers/exportValidators';
import {
  createSupplementDoc,
  submitCompleteBooking,
} from '../helpers/fixtures';
import {
  allocateWeekWindow,
  T3_HOLIDAY_PAIR,
  uniqueTag,
} from '../helpers/slotAllocator';

function readNumber(
  obj: Record<string, unknown>,
  ...keys: string[]
): number | undefined {
  for (const k of keys) {
    const val = obj[k];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
    if (typeof val === 'string' && val.trim() !== '' && Number.isFinite(Number(val))) {
      return Number(val);
    }
  }
  return undefined;
}

function extractDocuments(booking: Record<string, unknown>): Array<Record<string, unknown>> {
  for (const key of ['documents', 'docs', 'attachments']) {
    const val = booking[key];
    if (Array.isArray(val)) {
      return val as Array<Record<string, unknown>>;
    }
  }
  return [];
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

test.describe('Tier 3 — Supplements, Conditional Approval, E-Sign, Payment Methods, Holiday Math & Confidential RBAC', () => {
  test('T3-07: Multi-round Supplement Request <-> Re-Upload versioning loop (v1 -> v2 -> v3) + audit trail & notifications', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, partner1.client);

      const venue = await findCheongjuVenue(p1.client);
      const venueId = extractId(venue);
      const win = allocateWeekWindow('T3', 7);
      const slotDate = win.weekdays[0];
      const title = `다중보완공연_${uniqueTag('t307')}`;

      const createRes = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: title,
        docTag: 't307_v1',
      });
      expectStatus(createRes, 201, 'T3-07 submit v1');
      const bookingId = extractId(createRes.body);

      // Round 1: START_REVIEW -> REQUEST_SUPPLEMENT
      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T3-07 START_REVIEW',
      );
      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'REQUEST_SUPPLEMENT',
          reason: '1차 보완: 안전요원 배치도 누락',
        }),
        200,
        'T3-07 REQUEST_SUPPLEMENT #1',
      );

      let detail = extractBooking((await p1.client.getBooking(bookingId)).body);
      expect(detail.status).toBe('SUPPLEMENT_REQUESTED');

      // Planner re-uploads SAFETY_PLAN v2 -> MUST auto-transition to UNDER_REVIEW
      const v2File = createSupplementDoc(2, 'pdf');
      const up2Res = await p1.client.uploadBookingDocument(
        bookingId,
        'SAFETY_PLAN',
        v2File,
        { supplementNote: '1차 보완 완료' },
      );
      expectStatus(up2Res, [200, 201], 'T3-07 upload v2');

      detail = extractBooking((await p1.client.getBooking(bookingId)).body);
      expect(detail.status).toBe('UNDER_REVIEW');

      // Round 2: REQUEST_SUPPLEMENT again -> Planner re-uploads SAFETY_PLAN v3
      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'REQUEST_SUPPLEMENT',
          reason: '2차 보완: 비상구 동선 명시 필요',
        }),
        200,
        'T3-07 REQUEST_SUPPLEMENT #2',
      );

      const v3File = createSupplementDoc(3, 'pdf');
      const up3Res = await p1.client.uploadBookingDocument(
        bookingId,
        'SAFETY_PLAN',
        v3File,
        { supplementNote: '2차 보완 완료' },
      );
      expectStatus(up3Res, [200, 201], 'T3-07 upload v3');

      detail = extractBooking((await p1.client.getBooking(bookingId)).body);
      expect(detail.status).toBe('UNDER_REVIEW');

      // Partner approves after round 2
      expectStatus(
        await partner1.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
        'T3-07 APPROVE',
      );

      const finalBooking = extractBooking(
        (await p1.client.getBooking(bookingId)).body,
      );
      expect(finalBooking.status).toBe('APPROVED');

      // Verify SAFETY_PLAN versions 1, 2, 3 exist with 3 distinct SHA-256 checksums & valid %PDF- bytes
      const allDocs = extractDocuments(finalBooking);
      const safetyDocs = allDocs.filter(
        (d) => (d.docType ?? d.doc_type) === 'SAFETY_PLAN',
      );
      expect(safetyDocs.length).toBeGreaterThanOrEqual(3);

      const versions = safetyDocs
        .map((d) => Number(d.version ?? d.versionNumber ?? 0))
        .filter((v) => v > 0)
        .sort((a, b) => a - b);
      if (versions.length >= 3) {
        expect(versions.slice(-3)).toEqual([1, 2, 3]);
      }

      const hashes = new Set<string>();
      for (const doc of safetyDocs) {
        const docId = extractId(doc);
        const dl = await p1.client.downloadBookingDocument(bookingId, docId);
        expectStatus(dl, 200, `T3-07 download doc ${docId}`);
        expect(dl.buffer).toBeDefined();
        expect(dl.buffer!.subarray(0, 5).toString('ascii')).toBe('%PDF-');
        hashes.add(sha256Hex(dl.buffer!));
      }
      expect(hashes.size).toBeGreaterThanOrEqual(3);

      // Verify audit trail preserves both supplement reasons & chronological states
      const rawBookingJson = JSON.stringify(finalBooking);
      expect(rawBookingJson).toContain('1차 보완: 안전요원 배치도 누락');
      expect(rawBookingJson).toContain('2차 보완: 비상구 동선 명시 필요');

      // Verify notifications delivered to both Planner (>=2 supplement requests) and Partner (>=2 re-uploads)
      const p1Notifs = extractList<Record<string, unknown>>(
        (await p1.client.listNotifications()).body,
        'notifications',
        'items',
      );
      const supplementNotifs = p1Notifs.filter((n) => {
        const s = JSON.stringify(n);
        return s.includes('보완') || s.includes('SUPPLEMENT');
      });
      expect(supplementNotifs.length).toBeGreaterThanOrEqual(2);

      const partnerNotifs = extractList<Record<string, unknown>>(
        (await partner1.client.listNotifications()).body,
        'notifications',
        'items',
      );
      const reuploadNotifs = partnerNotifs.filter((n) => {
        const s = JSON.stringify(n);
        return (
          s.includes('보완') ||
          s.includes('재업로드') ||
          s.includes('서류') ||
          s.includes(title)
        );
      });
      expect(reuploadNotifs.length).toBeGreaterThanOrEqual(2);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-08: Conditional Approval -> Accept Conditions -> E-Sign (SHA-256 PDF) -> VIRTUAL_ACCOUNT Deposit -> CONFIRMED + Multi-Channel Notifications', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, partner1.client);

      const venue = await findCheongjuVenue(p1.client);
      const venueId = extractId(venue);
      const win = allocateWeekWindow('T3', 8);
      const slotDate = win.weekdays[0];
      const condText = '리허설 소음 80dB 이하 준수 및 화기 미사용';

      const createRes = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
        performanceTitle: `조건부승인공연_${uniqueTag('t308')}`,
      });
      expectStatus(createRes, 201, 'T3-08 submit');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T3-08 START_REVIEW',
      );
      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'CONDITIONAL_APPROVE',
          conditions: condText,
        }),
        200,
        'T3-08 CONDITIONAL_APPROVE',
      );

      let booking = extractBooking((await p1.client.getBooking(bookingId)).body);
      expect(booking.status).toBe('CONDITIONALLY_APPROVED');
      expect(JSON.stringify(booking)).toContain(condText);

      // Planner accepts conditions; if partner promotion is still required, promote to APPROVED
      expectStatus(
        await p1.client.transitionBooking(bookingId, {
          action: 'ACCEPT_CONDITIONS',
        }),
        200,
        'T3-08 ACCEPT_CONDITIONS',
      );
      booking = extractBooking((await p1.client.getBooking(bookingId)).body);
      if (booking.status !== 'APPROVED') {
        expectStatus(
          await partner1.client.transitionBooking(bookingId, { action: 'APPROVE' }),
          200,
          'T3-08 promote to APPROVED',
        );
        booking = extractBooking((await p1.client.getBooking(bookingId)).body);
      }
      expect(booking.status).toBe('APPROVED');
      expect(booking.paymentDueAt ?? booking.payment_due_at).toBeTruthy();

      // E-Sign contract -> verify SHA-256 hash & downloadable PDF
      const signRes = await p1.client.signContract(bookingId, {
        signerName: '김기획 대표',
        signatureData: 'SIGNATURE_DATA_T3_08',
      });
      expectStatus(signRes, [200, 201], 'T3-08 signContract');

      const contractObj = (signRes.body.contract ?? signRes.body) as Record<
        string,
        unknown
      >;
      const contractHash = String(
        contractObj.documentHash ??
          contractObj.document_hash ??
          contractObj.sha256Hash ??
          contractObj.sha256 ??
          contractObj.hash ??
          '',
      );
      expect(contractHash).toMatch(/^[a-f0-9]{64}$/i);

      const contractPdfRes = await p1.client.downloadContractPdf(bookingId);
      expectStatus(contractPdfRes, 200, 'T3-08 downloadContractPdf');
      expect(contractPdfRes.buffer).toBeDefined();
      assertValidKoreanPdf(contractPdfRes.buffer!, {
        minBytes: 512,
        requireEmbeddedFont: true,
      });

      // VIRTUAL_ACCOUNT DEPOSIT payment (30%)
      const totalFeeKrw =
        readNumber(booking, 'totalFeeKrw', 'total_fee_krw', 'totalFee') ?? 0;
      expect(totalFeeKrw).toBeGreaterThan(0);
      const expectedDeposit = Math.round(totalFeeKrw * 0.3);

      const payRes = await p1.client.payBooking(bookingId, {
        method: 'VIRTUAL_ACCOUNT',
        paymentType: 'DEPOSIT',
        idempotencyKey: uniqueTag('t308_va'),
      });
      expectStatus(payRes, [200, 201], 'T3-08 pay VIRTUAL_ACCOUNT DEPOSIT');

      const paymentObj = (payRes.body.payment ?? payRes.body) as Record<
        string,
        unknown
      >;
      const paidAmount = readNumber(
        paymentObj,
        'amountKrw',
        'amount_krw',
        'paidAmountKrw',
        'amount',
      );
      if (paidAmount !== undefined) {
        expect(paidAmount).toBe(expectedDeposit);
      }

      const finalBooking = extractBooking(
        (await p1.client.getBooking(bookingId)).body,
      );
      expect(finalBooking.status).toBe('CONFIRMED');

      // Slot must be OCCUPIED
      const availRes = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availRes, 200, 'T3-08 availability');
      const day = (availRes.body.days ?? []).find((d) => d.date === slotDate);
      expect(day?.slots.EVENING?.status).toBe('OCCUPIED');

      // Verify notifications exist for both Planner 1 and Partner 1
      const p1Notifs = extractList<Record<string, unknown>>(
        (await p1.client.listNotifications()).body,
        'notifications',
        'items',
      );
      const partnerNotifs = extractList<Record<string, unknown>>(
        (await partner1.client.listNotifications()).body,
        'notifications',
        'items',
      );
      expect(p1Notifs.length).toBeGreaterThan(0);
      expect(partnerNotifs.length).toBeGreaterThan(0);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-09: Payment methods (CARD 100% FULL vs BANK_TRANSFER 30% DEPOSIT), pre-sign guard (409) & idempotency replay', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, p2.client, partner1.client);

      const venue = await findCheongjuVenue(p1.client);
      const venueId = extractId(venue);
      const win = allocateWeekWindow('T3', 9);
      const slotDate = win.weekdays[0];

      // Booking 1: MORNING (CARD FULL)
      const b1Res = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
        performanceTitle: `카드전액_${uniqueTag('t309')}`,
      });
      expectStatus(b1Res, 201, 'T3-09 submit MORNING');
      const b1Id = extractId(b1Res.body);

      // Booking 2: EVENING (BANK_TRANSFER DEPOSIT)
      const b2Res = await submitCompleteBooking(p2.client, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
        performanceTitle: `계좌이체보증금_${uniqueTag('t309')}`,
      });
      expectStatus(b2Res, 201, 'T3-09 submit EVENING');
      const b2Id = extractId(b2Res.body);

      // Approve both
      for (const bid of [b1Id, b2Id]) {
        expectStatus(
          await partner1.client.transitionBooking(bid, { action: 'START_REVIEW' }),
          200,
          'T3-09 START_REVIEW',
        );
        expectStatus(
          await partner1.client.transitionBooking(bid, { action: 'APPROVE' }),
          200,
          'T3-09 APPROVE',
        );
      }

      // (a) Pre-sign guard: paying BEFORE signing contract MUST fail 409
      const preSignPay = await p1.client.payBooking(b1Id, {
        method: 'CARD',
        paymentType: 'FULL',
        idempotencyKey: uniqueTag('t309_presign'),
      });
      assertErrorEnvelope(preSignPay, 409, 'T3-09 payment before contract sign');

      // (b) Sign MORNING, pay CARD FULL with fixed idempotencyKey, then replay exact same request
      const b1Before = extractBooking((await p1.client.getBooking(b1Id)).body);
      const b1Total =
        readNumber(b1Before, 'totalFeeKrw', 'total_fee_krw', 'totalFee') ?? 0;
      expect(b1Total).toBeGreaterThan(0);

      expectStatus(await p1.client.signContract(b1Id), [200, 201], 'T3-09 sign b1');

      const idemKey = `idem-t3-09-card-${uniqueTag('k')}`;
      const pay1First = await p1.client.payBooking(b1Id, {
        method: 'CARD',
        paymentType: 'FULL',
        idempotencyKey: idemKey,
      });
      expectStatus(pay1First, [200, 201], 'T3-09 CARD FULL first');
      const pay1Obj = (pay1First.body.payment ?? pay1First.body) as Record<
        string,
        unknown
      >;
      const paid1 = readNumber(
        pay1Obj,
        'amountKrw',
        'amount_krw',
        'paidAmountKrw',
        'amount',
      );
      if (paid1 !== undefined) {
        expect(paid1).toBe(b1Total);
      }

      // Replay with exact same idempotencyKey -> idempotent 200/201 (returning same tx) or 409, NEVER 500 or double charge
      const pay1Replay = await p1.client.payBooking(b1Id, {
        method: 'CARD',
        paymentType: 'FULL',
        idempotencyKey: idemKey,
      });
      expect([200, 201, 409]).toContain(pay1Replay.status);

      const b1After = extractBooking((await p1.client.getBooking(b1Id)).body);
      expect(b1After.status).toBe('CONFIRMED');
      if (Array.isArray(b1After.payments)) {
        const completed = (b1After.payments as Array<Record<string, unknown>>).filter(
          (p) => String(p.status ?? 'COMPLETED') !== 'FAILED',
        );
        expect(completed.length).toBe(1);
      }

      // (c) Sign EVENING, pay BANK_TRANSFER DEPOSIT (30%)
      const b2Before = extractBooking((await p2.client.getBooking(b2Id)).body);
      const b2Total =
        readNumber(b2Before, 'totalFeeKrw', 'total_fee_krw', 'totalFee') ?? 0;
      expect(b2Total).toBeGreaterThan(0);
      const expectedB2Deposit = Math.round(b2Total * 0.3);

      expectStatus(await p2.client.signContract(b2Id), [200, 201], 'T3-09 sign b2');
      const pay2Res = await p2.client.payBooking(b2Id, {
        method: 'BANK_TRANSFER',
        paymentType: 'DEPOSIT',
        idempotencyKey: `idem-t3-09-bank-${uniqueTag('k')}`,
      });
      expectStatus(pay2Res, [200, 201], 'T3-09 BANK_TRANSFER DEPOSIT');
      const pay2Obj = (pay2Res.body.payment ?? pay2Res.body) as Record<
        string,
        unknown
      >;
      const paid2 = readNumber(
        pay2Obj,
        'amountKrw',
        'amount_krw',
        'paidAmountKrw',
        'amount',
      );
      if (paid2 !== undefined) {
        expect(paid2).toBe(expectedB2Deposit);
      }

      const b2After = extractBooking((await p2.client.getBooking(b2Id)).body);
      expect(b2After.status).toBe('CONFIRMED');
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-10: Holiday pricing (WEEKEND rate on 2027-05-05 어린이날 vs 2027-05-06 weekday) + Ancillary + VAT 10% + 30% Deposit math', async () => {
    const clients: ApiClient[] = [];
    try {
      const plannerA = await registerFreshUser({
        role: 'PLANNER',
        prefix: 't3_10_holiday',
      });
      const plannerB = await registerFreshUser({
        role: 'PLANNER',
        prefix: 't3_10_weekday',
      });
      const partner1 = await loginAs('partner1');
      clients.push(plannerA.client, plannerB.client, partner1.client);

      const cheongju = await findCheongjuVenue(plannerA.client);
      const venueId = extractId(cheongju);

      // Fetch full venue details to read exact WEEKDAY & WEEKEND AFTERNOON base rates + 1 ancillary fee
      const venueDetailRes = await plannerA.client.getVenue(venueId);
      expectStatus(venueDetailRes, 200, 'T3-10 getVenue');
      const venue = extractVenue(venueDetailRes.body);

      const baseRates = (venue.baseRates ?? venue.base_rates ?? []) as Array<
        Record<string, unknown>
      >;
      const ancillaryFees = (venue.ancillaryFees ??
        venue.ancillary_fees ??
        []) as Array<Record<string, unknown>>;

      const findRate = (dayType: 'WEEKDAY' | 'WEEKEND', slot: string): number => {
        const match = baseRates.find(
          (r) =>
            String(r.dayType ?? r.day_type) === dayType &&
            String(r.timeSlot ?? r.time_slot) === slot,
        );
        expect(
          match,
          `Venue must have baseRate for ${dayType} ${slot}`,
        ).toBeDefined();
        const price = readNumber(match!, 'priceKrw', 'price_krw', 'price', 'amountKrw');
        expect(price).toBeGreaterThan(0);
        return price!;
      };

      const weekdayAfternoonRate = findRate('WEEKDAY', 'AFTERNOON');
      const weekendAfternoonRate = findRate('WEEKEND', 'AFTERNOON');
      expect(weekendAfternoonRate).toBeGreaterThanOrEqual(weekdayAfternoonRate);

      expect(ancillaryFees.length).toBeGreaterThan(0);
      const firstAncillary = ancillaryFees[0];
      const feeId = extractId(firstAncillary);
      const unitPrice = readNumber(
        firstAncillary,
        'unitPriceKrw',
        'unit_price_krw',
        'priceKrw',
        'price',
      )!;
      expect(unitPrice).toBeGreaterThan(0);
      const ancQty = 2;
      const expectedAncillary = unitPrice * ancQty;

      // Exact expected math per PROJECT.md A-09
      const holSubtotal = weekendAfternoonRate + expectedAncillary;
      const holVat = Math.round(holSubtotal * 0.1);
      const holTotal = holSubtotal + holVat;
      const holDeposit = Math.round(holTotal * 0.3);

      const wkSubtotal = weekdayAfternoonRate + expectedAncillary;
      const wkVat = Math.round(wkSubtotal * 0.1);
      const wkTotal = wkSubtotal + wkVat;

      // Planner A books 2027-05-05 (Wed, 어린이날 holiday -> WEEKEND rate) + qty 2 ancillary -> DEPOSIT (30%)
      const holRes = await submitCompleteBooking(plannerA.client, {
        venueId,
        slotDate: T3_HOLIDAY_PAIR.holiday,
        timeSlot: 'AFTERNOON',
        performanceTitle: `어린이날특공_${uniqueTag('t310')}`,
        ancillaryItems: [{ feeId, quantity: ancQty }],
      });
      expectStatus(holRes, 201, 'T3-10 submit holiday');
      const holId = extractId(holRes.body);

      // Planner B books 2027-05-06 (Thu, normal weekday -> WEEKDAY rate) + qty 2 ancillary -> FULL (100%)
      const wkRes = await submitCompleteBooking(plannerB.client, {
        venueId,
        slotDate: T3_HOLIDAY_PAIR.weekday,
        timeSlot: 'AFTERNOON',
        performanceTitle: `평일정기공연_${uniqueTag('t310')}`,
        ancillaryItems: [{ feeId, quantity: ancQty }],
      });
      expectStatus(wkRes, 201, 'T3-10 submit weekday');
      const wkId = extractId(wkRes.body);

      const holBooking = extractBooking((await plannerA.client.getBooking(holId)).body);
      const wkBooking = extractBooking((await plannerB.client.getBooking(wkId)).body);

      expect(
        readNumber(holBooking, 'baseFeeKrw', 'base_fee_krw', 'baseFee'),
      ).toBe(weekendAfternoonRate);
      expect(
        readNumber(holBooking, 'ancillaryFeeKrw', 'ancillary_fee_krw', 'ancillaryFee'),
      ).toBe(expectedAncillary);
      expect(readNumber(holBooking, 'vatKrw', 'vat_krw', 'vat')).toBe(holVat);
      expect(
        readNumber(holBooking, 'totalFeeKrw', 'total_fee_krw', 'totalFee'),
      ).toBe(holTotal);
      const reportedDeposit = readNumber(
        holBooking,
        'depositFeeKrw',
        'deposit_fee_krw',
        'depositFee',
      );
      if (reportedDeposit !== undefined) {
        expect(reportedDeposit).toBe(holDeposit);
      }

      expect(
        readNumber(wkBooking, 'baseFeeKrw', 'base_fee_krw', 'baseFee'),
      ).toBe(weekdayAfternoonRate);
      expect(
        readNumber(wkBooking, 'ancillaryFeeKrw', 'ancillary_fee_krw', 'ancillaryFee'),
      ).toBe(expectedAncillary);
      expect(readNumber(wkBooking, 'vatKrw', 'vat_krw', 'vat')).toBe(wkVat);
      expect(
        readNumber(wkBooking, 'totalFeeKrw', 'total_fee_krw', 'totalFee'),
      ).toBe(wkTotal);

      // Drive both to CONFIRMED (Planner A pays DEPOSIT 30%, Planner B pays FULL 100%)
      for (const [bid, pClient, payType] of [
        [holId, plannerA.client, 'DEPOSIT'],
        [wkId, plannerB.client, 'FULL'],
      ] as const) {
        expectStatus(
          await partner1.client.transitionBooking(bid, { action: 'START_REVIEW' }),
          200,
          'T3-10 START_REVIEW',
        );
        expectStatus(
          await partner1.client.transitionBooking(bid, { action: 'APPROVE' }),
          200,
          'T3-10 APPROVE',
        );
        expectStatus(await pClient.signContract(bid), [200, 201], 'T3-10 sign');
        expectStatus(
          await pClient.payBooking(bid, {
            method: 'CARD',
            paymentType: payType,
            idempotencyKey: uniqueTag(`t310_${payType}`),
          }),
          [200, 201],
          `T3-10 pay ${payType}`,
        );
      }

      // Verify exact paid amounts reflected in Planner Analytics to the single won
      const analyticsA = await plannerA.client.getPlannerAnalytics();
      expectStatus(analyticsA, 200, 'T3-10 analytics Planner A');
      expect(analyticsA.body.totalPaidKrw).toBe(holDeposit);

      const analyticsB = await plannerB.client.getPlannerAnalytics();
      expectStatus(analyticsB, 200, 'T3-10 analytics Planner B');
      expect(analyticsB.body.totalPaidKrw).toBe(wkTotal);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-11: Cross-role confidential proposal & signed contract PDF RBAC access matrix across 6 actors', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1Cookie = await loginAs('planner1', { authMode: 'cookie' });
      const p1Bearer = await loginAs('planner1', { authMode: 'bearer' });
      const p2 = await loginAs('planner2');
      const partner1 = await loginAs('partner1');
      const partner2 = await loginAs('partner2');
      const admin = await loginAs('admin');
      const anon = await createAnonymousClient();
      clients.push(
        p1Cookie.client,
        p1Bearer.client,
        p2.client,
        partner1.client,
        partner2.client,
        admin.client,
        anon,
      );

      const venue = await findCheongjuVenue(p1Cookie.client);
      const venueId = extractId(venue);
      const win = allocateWeekWindow('T3', 11);
      const slotDate = win.weekdays[0];

      // Create & confirm booking to produce both PERFORMANCE_PROPOSAL docId and signed contract PDF
      const createRes = await submitCompleteBooking(p1Cookie.client, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
        performanceTitle: `기밀서류권한검증_${uniqueTag('t311')}`,
      });
      expectStatus(createRes, 201, 'T3-11 submit');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T3-11 START_REVIEW',
      );
      expectStatus(
        await partner1.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
        'T3-11 APPROVE',
      );
      expectStatus(
        await p1Cookie.client.signContract(bookingId),
        [200, 201],
        'T3-11 sign',
      );
      expectStatus(
        await p1Cookie.client.payBooking(bookingId, {
          method: 'CARD',
          paymentType: 'DEPOSIT',
          idempotencyKey: uniqueTag('t311_pay'),
        }),
        [200, 201],
        'T3-11 pay',
      );

      const detail = extractBooking((await p1Cookie.client.getBooking(bookingId)).body);
      const docs = extractDocuments(detail);
      const proposal =
        docs.find((d) => (d.docType ?? d.doc_type) === 'PERFORMANCE_PROPOSAL') ??
        docs[0];
      expect(proposal, 'Booking must contain PERFORMANCE_PROPOSAL document').toBeDefined();
      const docId = extractId(proposal!);

      // Authorized actors: planner1 (cookie & Bearer), partner1 (venue owner), admin -> 200 valid %PDF-
      for (const [actorName, client] of [
        ['planner1(cookie)', p1Cookie.client],
        ['planner1(bearer)', p1Bearer.client],
        ['partner1(owner)', partner1.client],
        ['admin', admin.client],
      ] as const) {
        const docRes = await client.downloadBookingDocument(bookingId, docId);
        expectStatus(docRes, 200, `T3-11 ${actorName} download proposal`);
        expect(docRes.buffer?.subarray(0, 5).toString('ascii')).toBe('%PDF-');

        const pdfRes = await client.downloadContractPdf(bookingId);
        expectStatus(pdfRes, 200, `T3-11 ${actorName} download contract PDF`);
        expect(pdfRes.buffer?.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      }

      // Unauthorized authenticated actors: planner2 & partner2 -> strict 403 Forbidden
      for (const [actorName, client] of [
        ['planner2', p2.client],
        ['partner2', partner2.client],
      ] as const) {
        assertErrorEnvelope(
          await client.downloadBookingDocument(bookingId, docId),
          403,
          `T3-11 ${actorName} blocked from proposal`,
        );
        assertErrorEnvelope(
          await client.downloadContractPdf(bookingId),
          403,
          `T3-11 ${actorName} blocked from contract PDF`,
        );
      }

      // Unauthenticated actor: Anonymous -> strict 401 Unauthorized
      assertErrorEnvelope(
        await anon.downloadBookingDocument(bookingId, docId),
        401,
        'T3-11 anon blocked from proposal',
      );
      assertErrorEnvelope(
        await anon.downloadContractPdf(bookingId),
        401,
        'T3-11 anon blocked from contract PDF',
      );
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});

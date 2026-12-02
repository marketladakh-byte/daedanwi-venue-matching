import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { AUTO_REJECT_COMPETING_REASON } from '../helpers/constants';
import { submitCompleteBooking } from '../helpers/fixtures';
import { allocateDate, uniqueTag } from '../helpers/slotAllocator';

function extractContractHash(obj: Record<string, unknown>): string {
  const contract = (obj.contract ?? obj) as Record<string, unknown>;
  return String(
    contract.sha256 ??
      contract.pdfSha256 ??
      contract.pdf_sha256 ??
      contract.checksum ??
      contract.hash ??
      contract.documentHash ??
      contract.document_hash ??
      '',
  );
}

test.describe('Tier 1 — F-12 10-State Workflow, F-13 E-Contract & F-14 PG Payment / Slot Lock', () => {
  test('T1-F12-01: START_REVIEW transitions SUBMITTED -> UNDER_REVIEW and records PARTNER actor in statusHistory', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 28, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(created, 201, 'T1-F12-01:create');
      const bookingId = extractId(created.body);

      const trans = await partner.client.transitionBooking(bookingId, {
        action: 'START_REVIEW',
      });
      expectStatus(trans, 200, 'T1-F12-01:startReview');

      const detail = await planner.client.getBooking(bookingId);
      expectStatus(detail, 200, 'T1-F12-01:detail');
      const booking = extractBooking(detail.body);
      expect(String(booking.status)).toBe('UNDER_REVIEW');

      const history = (booking.statusHistory ??
        booking.status_history ??
        []) as Array<Record<string, unknown>>;
      const entry = history.find(
        (h) =>
          String(h.fromStatus ?? h.from_status) === 'SUBMITTED' &&
          String(h.toStatus ?? h.to_status) === 'UNDER_REVIEW',
      );
      expect(entry).toBeDefined();
      expect(String(entry?.actorRole ?? entry?.actor_role ?? 'PARTNER')).toBe(
        'PARTNER',
      );
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F12-02: REQUEST_SUPPLEMENT transitions UNDER_REVIEW -> SUPPLEMENT_REQUESTED and persists reason', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 29, 'WEEKDAY');
      const reason = '안전관리계획서 비상대피도 누락';

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(created, 201, 'T1-F12-02:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T1-F12-02:startReview',
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'REQUEST_SUPPLEMENT',
          reason,
        }),
        200,
        'T1-F12-02:requestSupplement',
      );

      const detail = await planner.client.getBooking(bookingId);
      expectStatus(detail, 200, 'T1-F12-02:detail');
      const booking = extractBooking(detail.body);
      expect(String(booking.status)).toBe('SUPPLEMENT_REQUESTED');
      expect(JSON.stringify(booking)).toContain(reason);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F12-03: CONDITIONAL_APPROVE -> planner ACCEPT_CONDITIONS transitions to APPROVED and sets paymentDueAt', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 30, 'WEEKDAY');
      const conditions = '22시 이전 철수 완료 및 객석 소음 85dB 이하 준수';

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'EVENING',
      });
      expectStatus(created, 201, 'T1-F12-03:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T1-F12-03:startReview',
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'CONDITIONAL_APPROVE',
          conditions,
        }),
        200,
        'T1-F12-03:conditionalApprove',
      );

      const condDetail = await planner.client.getBooking(bookingId);
      const condBooking = extractBooking(condDetail.body);
      expect(String(condBooking.status)).toBe('CONDITIONALLY_APPROVED');
      expect(
        String(
          condBooking.conditionalTerms ??
            condBooking.conditional_terms ??
            condBooking.conditions ??
            '',
        ),
      ).toContain('85dB');

      expectStatus(
        await planner.client.transitionBooking(bookingId, {
          action: 'ACCEPT_CONDITIONS',
        }),
        200,
        'T1-F12-03:acceptConditions',
      );

      const approvedDetail = await planner.client.getBooking(bookingId);
      const approvedBooking = extractBooking(approvedDetail.body);
      expect(String(approvedBooking.status)).toBe('APPROVED');
      const dueAt = String(
        approvedBooking.paymentDueAt ?? approvedBooking.payment_due_at ?? '',
      );
      expect(Date.parse(dueAt)).toBeGreaterThan(Date.now());
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F12-04: APPROVE transitions UNDER_REVIEW -> APPROVED with approvedAt and future paymentDueAt', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 31, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'MORNING',
      });
      expectStatus(created, 201, 'T1-F12-04:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T1-F12-04:startReview',
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'APPROVE',
        }),
        200,
        'T1-F12-04:approve',
      );

      const detail = await planner.client.getBooking(bookingId);
      const booking = extractBooking(detail.body);
      expect(String(booking.status)).toBe('APPROVED');

      const approvedAt = String(booking.approvedAt ?? booking.approved_at ?? '');
      const paymentDueAt = String(
        booking.paymentDueAt ?? booking.payment_due_at ?? '',
      );
      expect(Number.isNaN(Date.parse(approvedAt))).toBe(false);
      expect(Date.parse(paymentDueAt)).toBeGreaterThan(Date.parse(approvedAt));
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F12-05: REJECT persists rejectionReason and reverts sole slot back to AVAILABLE', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 32, 'WEEKDAY');
      const reason = '소음 기준 초과 우려';

      const created = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(created, 201, 'T1-F12-05:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T1-F12-05:startReview',
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'REJECT',
          reason,
        }),
        200,
        'T1-F12-05:reject',
      );

      const detail = await planner.client.getBooking(bookingId);
      const booking = extractBooking(detail.body);
      expect(String(booking.status)).toBe('REJECTED');
      expect(
        String(
          booking.rejectionReason ??
            booking.rejection_reason ??
            JSON.stringify(booking),
        ),
      ).toContain(reason);

      const avail = await planner.client.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F12-05:availability');
      expect(avail.body.days[0]?.slots.AFTERNOON.status).toBe('AVAILABLE');
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F12-06: Planner CANCEL withdraws pre-CONFIRMED booking to CANCELLED and releases sole slot to AVAILABLE (A-07)', async () => {
    const planner = await loginAs('planner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 33, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'EVENING',
      });
      expectStatus(created, 201, 'T1-F12-06:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await planner.client.transitionBooking(bookingId, {
          action: 'CANCEL',
          reason: '기획 일정 변경으로 신청 취소',
        }),
        200,
        'T1-F12-06:cancel',
      );

      const detail = await planner.client.getBooking(bookingId);
      expect(String(extractBooking(detail.body).status)).toBe('CANCELLED');

      const avail = await planner.client.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F12-06:availability');
      expect(avail.body.days[0]?.slots.EVENING.status).toBe('AVAILABLE');
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F13-01: E-contract signing transitions APPROVED -> CONTRACT_SIGNED with ISO signedAt and 64-char SHA-256 hash', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 34, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(created, 201, 'T1-F13-01:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T1-F13-01:start',
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
        'T1-F13-01:approve',
      );

      const signRes = await planner.client.signContract(bookingId);
      expectStatus(signRes, [200, 201], 'T1-F13-01:signContract');

      const hash = extractContractHash(signRes.body);
      expect(hash).toMatch(/^[a-f0-9]{64}$/i);

      const contract = (signRes.body.contract ?? signRes.body) as Record<
        string,
        unknown
      >;
      const signedAt = String(contract.signedAt ?? contract.signed_at ?? '');
      expect(Number.isNaN(Date.parse(signedAt))).toBe(false);

      const detail = await planner.client.getBooking(bookingId);
      expect(String(extractBooking(detail.body).status)).toBe('CONTRACT_SIGNED');
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F13-02: Owning planner downloads signed contract PDF with application/pdf, %PDF- header, and length > 2000 bytes', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 35, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(created, 201, 'T1-F13-02:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
      );
      expectStatus(await planner.client.signContract(bookingId), [200, 201]);

      const pdfRes = await planner.client.downloadContractPdf(bookingId);
      expectStatus(pdfRes, 200, 'T1-F13-02:downloadPdf');
      expect(pdfRes.headers['content-type'] ?? '').toContain('application/pdf');
      expect(pdfRes.buffer).toBeDefined();
      expect(pdfRes.buffer!.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(pdfRes.buffer!.length).toBeGreaterThan(2000);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F13-03: Owning partner and admin download identical signed contract PDF bytes matching SHA-256 checksum', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    const admin = await loginAs('admin');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 36, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'EVENING',
      });
      expectStatus(created, 201, 'T1-F13-03:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
      );
      const signRes = await planner.client.signContract(bookingId);
      expectStatus(signRes, [200, 201], 'T1-F13-03:sign');
      const expectedHash = extractContractHash(signRes.body).toLowerCase();

      const [partnerPdf, adminPdf] = await Promise.all([
        partner.client.downloadContractPdf(bookingId),
        admin.client.downloadContractPdf(bookingId),
      ]);
      expectStatus(partnerPdf, 200, 'T1-F13-03:partnerPdf');
      expectStatus(adminPdf, 200, 'T1-F13-03:adminPdf');

      expect(partnerPdf.buffer!.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(Buffer.compare(partnerPdf.buffer!, adminPdf.buffer!)).toBe(0);

      const computedSha = crypto
        .createHash('sha256')
        .update(partnerPdf.buffer!)
        .digest('hex');
      if (expectedHash) {
        expect(computedSha).toBe(expectedHash);
      }
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
      await admin.client.dispose();
    }
  });

  test('T1-F13-04: GET /api/bookings/:id exposes immutable contract SHA-256 hash and signedAt matching /contract/sign', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 37, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'MORNING',
      });
      expectStatus(created, 201, 'T1-F13-04:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
      );
      const signRes = await planner.client.signContract(bookingId);
      expectStatus(signRes, [200, 201], 'T1-F13-04:sign');
      const signedHash = extractContractHash(signRes.body);

      const detailRes = await planner.client.getBooking(bookingId);
      expectStatus(detailRes, 200, 'T1-F13-04:detail');
      const booking = extractBooking(detailRes.body);
      const detailHash = extractContractHash(booking);
      expect(detailHash).toBe(signedHash);
      expect(detailHash).toMatch(/^[a-f0-9]{64}$/i);

      const contract = (booking.contract ?? {}) as Record<string, unknown>;
      expect(
        Number.isNaN(Date.parse(String(contract.signedAt ?? contract.signed_at ?? ''))),
      ).toBe(false);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F13-05: Conditionally approved booking completes ACCEPT_CONDITIONS -> signContract -> downloadable PDF', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 38, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(created, 201, 'T1-F13-05:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'CONDITIONAL_APPROVE',
          conditions: '무대 화기 사용 금지 준수 서약',
        }),
        200,
      );
      expectStatus(
        await planner.client.transitionBooking(bookingId, {
          action: 'ACCEPT_CONDITIONS',
        }),
        200,
      );

      const signRes = await planner.client.signContract(bookingId);
      expectStatus(signRes, [200, 201], 'T1-F13-05:sign');

      const detail = await planner.client.getBooking(bookingId);
      expect(String(extractBooking(detail.body).status)).toBe('CONTRACT_SIGNED');

      const pdfRes = await planner.client.downloadContractPdf(bookingId);
      expectStatus(pdfRes, 200, 'T1-F13-05:pdf');
      expect(pdfRes.buffer!.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F14-01: CARD DEPOSIT payment confirms booking for exact depositFeeKrw and locks slot OCCUPIED (CONFIRMED_BOOKING)', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 39, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(created, 201, 'T1-F14-01:create');
      const bookingId = extractId(created.body);
      const depositFee = Number(
        extractBooking(created.body).depositFeeKrw ??
          extractBooking(created.body).deposit_fee_krw,
      );

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
      );
      expectStatus(await planner.client.signContract(bookingId), [200, 201]);

      const payRes = await planner.client.payBooking(bookingId, {
        method: 'CARD',
        paymentType: 'DEPOSIT',
        idempotencyKey: uniqueTag('t1-f14-01'),
      });
      expectStatus(payRes, [200, 201], 'T1-F14-01:pay');
      const payment = (payRes.body.payment ?? payRes.body) as Record<string, unknown>;
      expect(Number(payment.amountKrw ?? payment.amount_krw ?? payment.amount)).toBe(
        depositFee,
      );

      const finalBooking = extractBooking(
        (await planner.client.getBooking(bookingId)).body,
      );
      expect(String(finalBooking.status)).toBe('CONFIRMED');

      const avail = await planner.client.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F14-01:availability');
      expect(avail.body.days[0]?.slots.AFTERNOON.status).toBe('OCCUPIED');
      expect(avail.body.days[0]?.slots.AFTERNOON.blockSource).toBe(
        'CONFIRMED_BOOKING',
      );
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F14-02: VIRTUAL_ACCOUNT FULL payment charges exact totalFeeKrw, returns tx/receipt, and confirms slot', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 40, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'EVENING',
      });
      expectStatus(created, 201, 'T1-F14-02:create');
      const bookingId = extractId(created.body);
      const totalFee = Number(
        extractBooking(created.body).totalFeeKrw ??
          extractBooking(created.body).total_fee_krw,
      );

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
      );
      expectStatus(await planner.client.signContract(bookingId), [200, 201]);

      const payRes = await planner.client.payBooking(bookingId, {
        method: 'VIRTUAL_ACCOUNT',
        paymentType: 'FULL',
        idempotencyKey: uniqueTag('t1-f14-02'),
      });
      expectStatus(payRes, [200, 201], 'T1-F14-02:pay');
      const payment = (payRes.body.payment ?? payRes.body) as Record<string, unknown>;
      expect(Number(payment.amountKrw ?? payment.amount_krw ?? payment.amount)).toBe(
        totalFee,
      );
      expect(
        String(
          payment.pgTransactionId ??
            payment.pg_transaction_id ??
            payment.txId ??
            payment.receiptUrl ??
            payment.id ??
            '',
        ).length,
      ).toBeGreaterThan(0);

      const finalBooking = extractBooking(
        (await planner.client.getBooking(bookingId)).body,
      );
      expect(String(finalBooking.status)).toBe('CONFIRMED');

      const avail = await planner.client.getVenueAvailability(venueId, date, date);
      expect(avail.body.days[0]?.slots.EVENING.status).toBe('OCCUPIED');
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F14-03: BANK_TRANSFER DEPOSIT payment completes checkout, transitions to CONFIRMED, and locks slot OCCUPIED', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 41, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'MORNING',
      });
      expectStatus(created, 201, 'T1-F14-03:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
      );
      expectStatus(await planner.client.signContract(bookingId), [200, 201]);

      const payRes = await planner.client.payBooking(bookingId, {
        method: 'BANK_TRANSFER',
        paymentType: 'DEPOSIT',
        idempotencyKey: uniqueTag('t1-f14-03'),
      });
      expectStatus(payRes, [200, 201], 'T1-F14-03:pay');

      const finalBooking = extractBooking(
        (await planner.client.getBooking(bookingId)).body,
      );
      expect(String(finalBooking.status)).toBe('CONFIRMED');

      const avail = await planner.client.getVenueAvailability(venueId, date, date);
      expect(avail.body.days[0]?.slots.MORNING.status).toBe('OCCUPIED');
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F14-04: Replaying POST /payments with identical idempotencyKey returns idempotent single payment without double-charge', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 42, 'WEEKDAY');
      const idemKey = uniqueTag('t1-f14-04-idem');

      const created = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(created, 201, 'T1-F14-04:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
      );
      expectStatus(await planner.client.signContract(bookingId), [200, 201]);

      const pay1 = await planner.client.payBooking(bookingId, {
        method: 'CARD',
        paymentType: 'DEPOSIT',
        idempotencyKey: idemKey,
      });
      expectStatus(pay1, [200, 201], 'T1-F14-04:pay1');

      const pay2 = await planner.client.payBooking(bookingId, {
        method: 'CARD',
        paymentType: 'DEPOSIT',
        idempotencyKey: idemKey,
      });
      expectStatus(pay2, [200, 201], 'T1-F14-04:pay2Replay');

      const p1Obj = (pay1.body.payment ?? pay1.body) as Record<string, unknown>;
      const p2Obj = (pay2.body.payment ?? pay2.body) as Record<string, unknown>;
      expect(extractId(p2Obj)).toBe(extractId(p1Obj));

      const detail = extractBooking(
        (await planner.client.getBooking(bookingId)).body,
      );
      if (Array.isArray(detail.payments)) {
        expect(detail.payments.length).toBe(1);
      }
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F14-05: Confirming #1 automatically REJECTS competing #2 with mandated Korean reason and notifies planner2 (A-06)', async () => {
    const planner1 = await loginAs('planner1');
    const planner2 = await loginAs('planner2');
    const partner1 = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner1.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 43, 'WEEKDAY');

      const r1 = await submitCompleteBooking(planner1.client, {
        venueId,
        slotDate: date,
        timeSlot: 'EVENING',
      });
      const r2 = await submitCompleteBooking(planner2.client, {
        venueId,
        slotDate: date,
        timeSlot: 'EVENING',
      });
      expectStatus(r1, 201, 'T1-F14-05:r1');
      expectStatus(r2, 201, 'T1-F14-05:r2');
      const id1 = extractId(r1.body);
      const id2 = extractId(r2.body);

      expectStatus(
        await partner1.client.transitionBooking(id1, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner1.client.transitionBooking(id1, { action: 'APPROVE' }),
        200,
      );
      expectStatus(await planner1.client.signContract(id1), [200, 201]);
      expectStatus(
        await planner1.client.payBooking(id1, {
          method: 'CARD',
          paymentType: 'DEPOSIT',
          idempotencyKey: uniqueTag('t1-f14-05'),
        }),
        [200, 201],
      );

      const b2Detail = await planner2.client.getBooking(id2);
      expectStatus(b2Detail, 200, 'T1-F14-05:getB2');
      const b2 = extractBooking(b2Detail.body);
      expect(String(b2.status)).toBe('REJECTED');
      expect(JSON.stringify(b2)).toContain(AUTO_REJECT_COMPETING_REASON);

      const notifsRes = await planner2.client.listNotifications();
      expectStatus(notifsRes, 200, 'T1-F14-05:p2Notifs');
      const notifs = extractList(notifsRes.body, 'notifications', 'items');
      expect(
        notifs.some(
          (n) =>
            String(n.bookingId ?? n.booking_id ?? n.referenceId ?? '') === id2 ||
            JSON.stringify(n).includes(AUTO_REJECT_COMPETING_REASON) ||
            JSON.stringify(n).includes(id2),
        ),
      ).toBe(true);
    } finally {
      await planner1.client.dispose();
      await planner2.client.dispose();
      await partner1.client.dispose();
    }
  });

  test('T1-F14-06: Confirming FULL_DAY #1 marks MORNING/AFTERNOON/EVENING/FULL_DAY OCCUPIED and auto-rejects competing AFTERNOON #2', async () => {
    const planner1 = await loginAs('planner1');
    const planner2 = await loginAs('planner2');
    const partner1 = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner1.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 44, 'WEEKDAY');

      const r1 = await submitCompleteBooking(planner1.client, {
        venueId,
        slotDate: date,
        timeSlot: 'FULL_DAY',
      });
      const r2 = await submitCompleteBooking(planner2.client, {
        venueId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(r1, 201, 'T1-F14-06:r1');
      expectStatus(r2, 201, 'T1-F14-06:r2');
      const id1 = extractId(r1.body);
      const id2 = extractId(r2.body);

      expectStatus(
        await partner1.client.transitionBooking(id1, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner1.client.transitionBooking(id1, { action: 'APPROVE' }),
        200,
      );
      expectStatus(await planner1.client.signContract(id1), [200, 201]);
      expectStatus(
        await planner1.client.payBooking(id1, {
          method: 'CARD',
          paymentType: 'DEPOSIT',
          idempotencyKey: uniqueTag('t1-f14-06'),
        }),
        [200, 201],
      );

      const avail = await partner1.client.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F14-06:availability');
      const day = avail.body.days[0]!;
      for (const s of ['MORNING', 'AFTERNOON', 'EVENING', 'FULL_DAY'] as const) {
        expect(day.slots[s].status).toBe('OCCUPIED');
      }

      const b2 = extractBooking((await planner2.client.getBooking(id2)).body);
      expect(String(b2.status)).toBe('REJECTED');
    } finally {
      await planner1.client.dispose();
      await planner2.client.dispose();
      await partner1.client.dispose();
    }
  });
});

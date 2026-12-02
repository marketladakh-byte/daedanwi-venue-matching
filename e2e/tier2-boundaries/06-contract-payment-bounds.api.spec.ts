import { expect, test } from '@playwright/test';
import {
  assertErrorEnvelope,
  createAnonymousClient,
  driveBookingToConfirmed,
  expectStatus,
  extractBooking,
  extractId,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { submitCompleteBooking } from '../helpers/fixtures';
import { allocateDate, uniqueTag } from '../helpers/slotAllocator';

test.describe('Tier 2 Boundaries — E-Contract Signing & PG Payment Locks (F-13, F-14)', () => {
  test('T2-F13-01: signing e-contract before APPROVED (SUBMITTED and UNDER_REVIEW) returns strict 409', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 34, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
      });
      expectStatus(createRes, 201, 'T2-F13-01 create booking');
      const bookingId = extractId(createRes.body);

      assertErrorEnvelope(
        await planner1.signContract(bookingId),
        409,
        'T2-F13-01 sign while SUBMITTED',
      );

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F13-01 START_REVIEW',
      );

      assertErrorEnvelope(
        await planner1.signContract(bookingId),
        409,
        'T2-F13-01 sign while UNDER_REVIEW',
      );
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F13-02: signing e-contract on terminal REJECTED and CANCELLED bookings returns 409/410', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const d1 = allocateDate('T2', 35, 'WEEKDAY');
    const d2 = allocateDate('T2', 36, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const bRej = await submitCompleteBooking(planner1, {
        venueId,
        slotDate: d1,
        timeSlot: 'MORNING',
      });
      expectStatus(bRej, 201, 'T2-F13-02 create rejected booking');
      const rejId = extractId(bRej.body);
      expectStatus(
        await partner1.transitionBooking(rejId, { action: 'START_REVIEW' }),
        200,
        'T2-F13-02 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(rejId, {
          action: 'REJECT',
          reason: '반려된 건 서명 불가',
        }),
        200,
        'T2-F13-02 REJECT',
      );
      assertErrorEnvelope(
        await planner1.signContract(rejId),
        [409, 410],
        'T2-F13-02 sign on REJECTED',
      );

      const bCan = await submitCompleteBooking(planner1, {
        venueId,
        slotDate: d2,
        timeSlot: 'MORNING',
      });
      expectStatus(bCan, 201, 'T2-F13-02 create cancelled booking');
      const canId = extractId(bCan.body);
      expectStatus(
        await planner1.transitionBooking(canId, { action: 'CANCEL' }),
        200,
        'T2-F13-02 CANCEL',
      );
      assertErrorEnvelope(
        await planner1.signContract(canId),
        [409, 410],
        'T2-F13-02 sign on CANCELLED',
      );
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F13-03: double e-contract signing on already CONTRACT_SIGNED booking returns strict 409', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 37, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(createRes, 201, 'T2-F13-03 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F13-03 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
        'T2-F13-03 APPROVE',
      );

      const firstSign = await planner1.signContract(bookingId);
      expectStatus(firstSign, [200, 201], 'T2-F13-03 first sign');

      const secondSign = await planner1.signContract(bookingId);
      assertErrorEnvelope(
        secondSign,
        409,
        'T2-F13-03 second sign on immutable CONTRACT_SIGNED',
      );
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F13-04: EC-18 planner2 and partner1 attempting to sign planner1 APPROVED booking receive strict 403', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 38, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(createRes, 201, 'T2-F13-04 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F13-04 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
        'T2-F13-04 APPROVE',
      );

      assertErrorEnvelope(
        await planner2.signContract(bookingId),
        403,
        'T2-F13-04 planner2 IDOR signContract',
      );
      assertErrorEnvelope(
        await partner1.signContract(bookingId),
        403,
        'T2-F13-04 partner1 wrong-role signContract',
      );

      const checkRes = await planner1.getBooking(bookingId);
      expectStatus(checkRes, 200, 'T2-F13-04 verify still APPROVED');
      expect(extractBooking(checkRes.body).status).toBe('APPROVED');
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F13-05: EC-18 contract PDF returns 404 pre-sign, 401 anonymous, and 403 cross-tenant post-sign', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const { client: partner2 } = await loginAs('partner2');
    const anon = await createAnonymousClient();
    const slotDate = allocateDate('T2', 39, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(createRes, 201, 'T2-F13-05 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F13-05 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
        'T2-F13-05 APPROVE',
      );

      // Before signing: 404
      assertErrorEnvelope(
        await planner1.downloadContractPdf(bookingId),
        404,
        'T2-F13-05 contract PDF before signing',
      );

      // Sign contract
      expectStatus(
        await planner1.signContract(bookingId),
        [200, 201],
        'T2-F13-05 sign contract',
      );

      // After signing: anon -> 401, planner2 -> 403, partner2 -> 403
      assertErrorEnvelope(
        await anon.downloadContractPdf(bookingId),
        401,
        'T2-F13-05 anonymous contract PDF',
      );
      assertErrorEnvelope(
        await planner2.downloadContractPdf(bookingId),
        403,
        'T2-F13-05 planner2 IDOR contract PDF',
      );
      assertErrorEnvelope(
        await partner2.downloadContractPdf(bookingId),
        403,
        'T2-F13-05 partner2 IDOR contract PDF',
      );
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
      await partner2.dispose();
      await anon.dispose();
    }
  });

  test('T2-F14-01: payment attempts before e-contract signature (SUBMITTED and APPROVED) return strict 409', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 40, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
      });
      expectStatus(createRes, 201, 'T2-F14-01 create booking');
      const bookingId = extractId(createRes.body);

      assertErrorEnvelope(
        await planner1.payBooking(bookingId, {
          method: 'CARD',
          paymentType: 'DEPOSIT',
        }),
        409,
        'T2-F14-01 pay while SUBMITTED',
      );

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F14-01 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
        'T2-F14-01 APPROVE',
      );

      assertErrorEnvelope(
        await planner1.payBooking(bookingId, {
          method: 'CARD',
          paymentType: 'DEPOSIT',
        }),
        409,
        'T2-F14-01 pay while APPROVED (unsigned)',
      );
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F14-02: payment endpoint rejects unsupported payment method and invalid paymentType', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 41, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
      });
      expectStatus(createRes, 201, 'T2-F14-02 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F14-02 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
        'T2-F14-02 APPROVE',
      );
      expectStatus(
        await planner1.signContract(bookingId),
        [200, 201],
        'T2-F14-02 signContract',
      );

      assertErrorEnvelope(
        await planner1.payBooking(bookingId, {
          method: 'BITCOIN',
          paymentType: 'DEPOSIT',
        }),
        [400, 422],
        'T2-F14-02 invalid method=BITCOIN',
      );

      assertErrorEnvelope(
        await planner1.payBooking(bookingId, {
          method: 'CARD',
          paymentType: 'ZERO',
        }),
        [400, 422],
        'T2-F14-02 invalid paymentType=ZERO',
      );
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F14-03: duplicate payment with a different idempotencyKey on already CONFIRMED booking returns strict 409', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 42, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const confirmed = await driveBookingToConfirmed({
        plannerClient: planner1,
        partnerClient: partner1,
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'AFTERNOON',
        method: 'CARD',
        paymentType: 'DEPOSIT',
        idempotencyKey: uniqueTag('t2f1403_key1'),
      });
      expect(confirmed.booking.status).toBe('CONFIRMED');

      const dupPay = await planner1.payBooking(confirmed.bookingId, {
        method: 'CARD',
        paymentType: 'DEPOSIT',
        idempotencyKey: uniqueTag('t2f1403_key2'),
      });
      assertErrorEnvelope(
        dupPay,
        409,
        'T2-F14-03 second payment with distinct idempotencyKey on CONFIRMED',
      );
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F14-04: EC-05 competing #1 and #2 double-confirmation race guarantees strictly 1 CONFIRMED and loser 409', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 43, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const b1Res = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(b1Res, 201, 'T2-F14-04 #1 submit');
      const b1Id = extractId(b1Res.body);

      const b2Res = await submitCompleteBooking(planner2, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(b2Res, 201, 'T2-F14-04 #2 submit');
      const b2Id = extractId(b2Res.body);

      expectStatus(
        await partner1.transitionBooking(b1Id, { action: 'START_REVIEW' }),
        200,
        'T2-F14-04 #1 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(b2Id, { action: 'START_REVIEW' }),
        200,
        'T2-F14-04 #2 START_REVIEW',
      );

      expectStatus(
        await partner1.transitionBooking(b1Id, { action: 'APPROVE' }),
        200,
        'T2-F14-04 #1 APPROVE',
      );

      const approve2 = await partner1.transitionBooking(b2Id, {
        action: 'APPROVE',
      });

      if (approve2.status === 409) {
        // Strict single-approval lock design
        assertErrorEnvelope(approve2, 409, 'T2-F14-04 single-approval guard on #2');
        expectStatus(await planner1.signContract(b1Id), [200, 201], 'T2-F14-04 #1 sign');
        expectStatus(
          await planner1.payBooking(b1Id, {
            method: 'CARD',
            paymentType: 'DEPOSIT',
          }),
          [200, 201],
          'T2-F14-04 #1 pay',
        );
      } else {
        // Concurrent payment lock design (confirmed_slot_locks UNIQUE)
        expectStatus(approve2, 200, 'T2-F14-04 #2 APPROVE');
        expectStatus(await planner1.signContract(b1Id), [200, 201], 'T2-F14-04 #1 sign');
        expectStatus(await planner2.signContract(b2Id), [200, 201], 'T2-F14-04 #2 sign');

        const [pay1, pay2] = await Promise.all([
          planner1.payBooking(b1Id, {
            method: 'CARD',
            paymentType: 'DEPOSIT',
            idempotencyKey: uniqueTag('race1'),
          }),
          planner2.payBooking(b2Id, {
            method: 'CARD',
            paymentType: 'DEPOSIT',
            idempotencyKey: uniqueTag('race2'),
          }),
        ]);

        const statuses = [pay1.status, pay2.status];
        const winners = statuses.filter((s) => s === 200 || s === 201);
        const losers = [pay1, pay2].filter((r) => r.status === 409);
        expect(winners).toHaveLength(1);
        expect(losers).toHaveLength(1);
        assertErrorEnvelope(losers[0], 409, 'T2-F14-04 double-confirm race loser');
      }

      const [f1, f2, avail] = await Promise.all([
        planner1.getBooking(b1Id),
        planner2.getBooking(b2Id),
        planner1.getVenueAvailability(venueId, slotDate, slotDate),
      ]);
      expectStatus(f1, 200, 'T2-F14-04 final #1');
      expectStatus(f2, 200, 'T2-F14-04 final #2');
      expectStatus(avail, 200, 'T2-F14-04 final availability');

      const finalStatuses = [
        String(extractBooking(f1.body).status),
        String(extractBooking(f2.body).status),
      ];
      expect(finalStatuses.filter((s) => s === 'CONFIRMED')).toHaveLength(1);
      expect(
        avail.body.days.find((d) => d.date === slotDate)?.slots.AFTERNOON.status,
      ).toBe('OCCUPIED');
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F14-05: EC-18 cross-tenant payment returns 403 and payment on CANCELLED booking returns 409', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const d1 = allocateDate('T2', 44, 'WEEKDAY');
    const d2 = allocateDate('T2', 45, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      // Booking A: CONTRACT_SIGNED owned by planner1
      const b1 = await submitCompleteBooking(planner1, {
        venueId,
        slotDate: d1,
        timeSlot: 'EVENING',
      });
      expectStatus(b1, 201, 'T2-F14-05 create A');
      const b1Id = extractId(b1.body);
      expectStatus(
        await partner1.transitionBooking(b1Id, { action: 'START_REVIEW' }),
        200,
        'T2-F14-05 A START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(b1Id, { action: 'APPROVE' }),
        200,
        'T2-F14-05 A APPROVE',
      );
      expectStatus(await planner1.signContract(b1Id), [200, 201], 'T2-F14-05 A sign');

      assertErrorEnvelope(
        await planner2.payBooking(b1Id, {
          method: 'CARD',
          paymentType: 'DEPOSIT',
        }),
        403,
        'T2-F14-05 planner2 IDOR payBooking',
      );
      assertErrorEnvelope(
        await partner1.payBooking(b1Id, {
          method: 'CARD',
          paymentType: 'DEPOSIT',
        }),
        403,
        'T2-F14-05 partner1 wrong-role payBooking',
      );

      // Booking B: CANCELLED by planner1
      const b2 = await submitCompleteBooking(planner1, {
        venueId,
        slotDate: d2,
        timeSlot: 'EVENING',
      });
      expectStatus(b2, 201, 'T2-F14-05 create B');
      const b2Id = extractId(b2.body);
      expectStatus(
        await planner1.transitionBooking(b2Id, { action: 'CANCEL' }),
        200,
        'T2-F14-05 B CANCEL',
      );

      assertErrorEnvelope(
        await planner1.payBooking(b2Id, {
          method: 'CARD',
          paymentType: 'DEPOSIT',
        }),
        409,
        'T2-F14-05 pay on CANCELLED booking',
      );
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
    }
  });
});

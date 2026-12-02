import { expect, test } from '@playwright/test';
import {
  assertErrorEnvelope,
  driveBookingToConfirmed,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  extractQueueNumber,
  findCheongjuVenue,
  loginAs,
  registerFreshUser,
  type ApiClient,
} from '../helpers/api';
import { submitCompleteBooking } from '../helpers/fixtures';
import { allocateDate } from '../helpers/slotAllocator';

test.describe('Tier 2 Boundaries — FIFO Queueing & 10-State Workflow Guards (F-11, F-12)', () => {
  test('T2-F11-01: EC-02 duplicate active self-booking by same planner on identical slot returns strict 409', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 20, 'WEEKDAY');
    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const first = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(first, 201, 'T2-F11-01 first booking');
      expect(extractQueueNumber(first.body)).toBe(1);

      const second = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      assertErrorEnvelope(second, 409, 'T2-F11-01 duplicate self-booking');
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F11-02: EC-02 composite overlapping self-booking (FULL_DAY then EVENING) returns strict 409', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 21, 'WEEKDAY');
    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const fullDayRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'FULL_DAY',
      });
      expectStatus(fullDayRes, 201, 'T2-F11-02 FULL_DAY booking');

      const eveningRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
      });
      assertErrorEnvelope(
        eveningRes,
        409,
        'T2-F11-02 overlapping EVENING self-booking',
      );
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F11-03: EC-03 planner2 applying on slot OCCUPIED by CONFIRMED booking returns strict 409', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 22, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const confirmed = await driveBookingToConfirmed({
        plannerClient: planner1,
        partnerClient: partner1,
        venueId,
        slotDate,
        timeSlot: 'MORNING',
      });
      expect(confirmed.booking.status).toBe('CONFIRMED');

      const blockedRes = await submitCompleteBooking(planner2, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
      });
      assertErrorEnvelope(
        blockedRes,
        409,
        'T2-F11-03 apply on CONFIRMED OCCUPIED slot',
      );
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F11-04: EC-04 rejecting #1 keeps slot PENDING while #2 is active, and allows #1 to re-apply as #3', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 23, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const b1 = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(b1, 201, 'T2-F11-04 #1 submit');
      expect(extractQueueNumber(b1.body)).toBe(1);
      const b1Id = extractId(b1.body);

      const b2 = await submitCompleteBooking(planner2, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(b2, 201, 'T2-F11-04 #2 submit');
      expect(extractQueueNumber(b2.body)).toBe(2);

      expectStatus(
        await partner1.transitionBooking(b1Id, { action: 'START_REVIEW' }),
        200,
        'T2-F11-04 #1 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(b1Id, {
          action: 'REJECT',
          reason: '안전 기준 미달로 1순위 반려',
        }),
        200,
        'T2-F11-04 #1 REJECT',
      );

      const availMid = await planner1.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availMid, 200, 'T2-F11-04 availability after #1 reject');
      const midSlot = availMid.body.days.find((d) => d.date === slotDate)?.slots
        .AFTERNOON;
      expect(midSlot?.status).toBe('PENDING');
      expect(midSlot?.queueCount).toBe(1);

      // Rejected #1 is terminal, so planner1 may re-apply and receive monotonic queueNumber === 3
      const b3 = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(b3, 201, 'T2-F11-04 planner1 re-apply as #3');
      expect(extractQueueNumber(b3.body)).toBe(3);

      const availAfter = await planner1.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availAfter, 200, 'T2-F11-04 availability after #3');
      const afterSlot = availAfter.body.days.find((d) => d.date === slotDate)
        ?.slots.AFTERNOON;
      expect(afterSlot?.status).toBe('PENDING');
      expect(afterSlot?.queueCount).toBe(2);
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F11-05: EC-01 10 concurrent planners burst yields exact contiguous queue numbers 1..10 sorted ASC', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 24, 'WEEKDAY');
    const ephemeralClients: ApiClient[] = [];

    try {
      const cheongju = await findCheongjuVenue(partner1);
      const venueId = extractId(cheongju);

      const users = await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          registerFreshUser({
            role: 'PLANNER',
            prefix: `t2f1105_p${idx}`,
          }),
        ),
      );
      for (const u of users) {
        ephemeralClients.push(u.client);
      }

      const results = await Promise.all(
        users.map((u, idx) =>
          submitCompleteBooking(u.client, {
            venueId,
            slotDate,
            timeSlot: 'EVENING',
            performanceTitle: `동시오픈버스트10_${idx}`,
          }),
        ),
      );

      const createdIds = new Set<string>();
      const queueNumbers: number[] = [];
      for (const res of results) {
        expectStatus(res, 201, 'T2-F11-05 burst booking');
        createdIds.add(extractId(res.body));
        queueNumbers.push(extractQueueNumber(res.body));
      }

      const sorted = [...queueNumbers].sort((a, b) => a - b);
      expect(sorted).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

      const partnerListRes = await partner1.listBookings({ venueId });
      expectStatus(partnerListRes, 200, 'T2-F11-05 partner bookings list');
      const partnerBookings = extractList(partnerListRes.body, 'bookings', 'items')
        .filter((b) => createdIds.has(extractId(b)));
      expect(partnerBookings).toHaveLength(10);

      const listedQueueOrder = partnerBookings.map((b) => extractQueueNumber(b));
      expect(listedQueueOrder).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

      const availRes = await partner1.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availRes, 200, 'T2-F11-05 availability check');
      const slot = availRes.body.days.find((d) => d.date === slotDate)?.slots
        .EVENING;
      expect(slot?.status).toBe('PENDING');
      expect(slot?.queueCount).toBe(10);
    } finally {
      await Promise.all(ephemeralClients.map((c) => c.dispose()));
      await partner1.dispose();
    }
  });

  test('T2-F12-01: EC-20 REJECT with empty or whitespace-only reason returns strict 422', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 25, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
      });
      expectStatus(createRes, 201, 'T2-F12-01 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F12-01 START_REVIEW',
      );

      assertErrorEnvelope(
        await partner1.transitionBooking(bookingId, {
          action: 'REJECT',
          reason: '',
        }),
        422,
        'T2-F12-01 REJECT empty reason',
      );
      assertErrorEnvelope(
        await partner1.transitionBooking(bookingId, {
          action: 'REJECT',
          reason: '   \t\n  ',
        }),
        422,
        'T2-F12-01 REJECT whitespace reason',
      );

      const getRes = await partner1.getBooking(bookingId);
      expectStatus(getRes, 200, 'T2-F12-01 verify status unchanged');
      expect(extractBooking(getRes.body).status).toBe('UNDER_REVIEW');
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F12-02: EC-20 REQUEST_SUPPLEMENT with empty or whitespace reason returns strict 422', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 26, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
      });
      expectStatus(createRes, 201, 'T2-F12-02 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F12-02 START_REVIEW',
      );

      assertErrorEnvelope(
        await partner1.transitionBooking(bookingId, {
          action: 'REQUEST_SUPPLEMENT',
          reason: '',
        }),
        422,
        'T2-F12-02 REQUEST_SUPPLEMENT empty reason',
      );
      assertErrorEnvelope(
        await partner1.transitionBooking(bookingId, {
          action: 'REQUEST_SUPPLEMENT',
          reason: '   ',
        }),
        422,
        'T2-F12-02 REQUEST_SUPPLEMENT whitespace reason',
      );

      const getRes = await partner1.getBooking(bookingId);
      expectStatus(getRes, 200, 'T2-F12-02 verify status unchanged');
      expect(extractBooking(getRes.body).status).toBe('UNDER_REVIEW');
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F12-03: EC-20 CONDITIONAL_APPROVE with empty or whitespace conditions returns strict 422', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 27, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
      });
      expectStatus(createRes, 201, 'T2-F12-03 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F12-03 START_REVIEW',
      );

      assertErrorEnvelope(
        await partner1.transitionBooking(bookingId, {
          action: 'CONDITIONAL_APPROVE',
          conditions: '',
        }),
        422,
        'T2-F12-03 CONDITIONAL_APPROVE empty conditions',
      );
      assertErrorEnvelope(
        await partner1.transitionBooking(bookingId, {
          action: 'CONDITIONAL_APPROVE',
          conditions: '   ',
        }),
        422,
        'T2-F12-03 CONDITIONAL_APPROVE whitespace conditions',
      );

      const getRes = await partner1.getBooking(bookingId);
      expectStatus(getRes, 200, 'T2-F12-03 verify status unchanged');
      expect(extractBooking(getRes.body).status).toBe('UNDER_REVIEW');
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F12-04: all 6 illegal 10-state transitions return strict 409 and preserve booking state', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const d1 = allocateDate('T2', 28, 'WEEKDAY');
    const d2 = allocateDate('T2', 29, 'WEEKDAY');
    const d3 = allocateDate('T2', 30, 'WEEKDAY');
    const d4 = allocateDate('T2', 31, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      // Booking A: SUBMITTED -> ACCEPT_CONDITIONS (409), UNDER_REVIEW -> ACCEPT_CONDITIONS (409), APPROVED -> REQUEST_SUPPLEMENT (409)
      const resA = await submitCompleteBooking(planner1, {
        venueId,
        slotDate: d1,
        timeSlot: 'MORNING',
      });
      expectStatus(resA, 201, 'T2-F12-04 create A');
      const idA = extractId(resA.body);

      assertErrorEnvelope(
        await planner1.transitionBooking(idA, { action: 'ACCEPT_CONDITIONS' }),
        409,
        'T2-F12-04 SUBMITTED -> ACCEPT_CONDITIONS',
      );

      expectStatus(
        await partner1.transitionBooking(idA, { action: 'START_REVIEW' }),
        200,
        'T2-F12-04 A START_REVIEW',
      );
      assertErrorEnvelope(
        await planner1.transitionBooking(idA, { action: 'ACCEPT_CONDITIONS' }),
        409,
        'T2-F12-04 UNDER_REVIEW -> ACCEPT_CONDITIONS',
      );

      expectStatus(
        await partner1.transitionBooking(idA, { action: 'APPROVE' }),
        200,
        'T2-F12-04 A APPROVE',
      );
      assertErrorEnvelope(
        await partner1.transitionBooking(idA, {
          action: 'REQUEST_SUPPLEMENT',
          reason: '승인 후 보완 요청 불가',
        }),
        409,
        'T2-F12-04 APPROVED -> REQUEST_SUPPLEMENT',
      );
      expect(extractBooking((await partner1.getBooking(idA)).body).status).toBe(
        'APPROVED',
      );

      // Booking B: REJECTED -> APPROVE (409)
      const resB = await submitCompleteBooking(planner1, {
        venueId,
        slotDate: d2,
        timeSlot: 'MORNING',
      });
      expectStatus(resB, 201, 'T2-F12-04 create B');
      const idB = extractId(resB.body);
      expectStatus(
        await partner1.transitionBooking(idB, { action: 'START_REVIEW' }),
        200,
        'T2-F12-04 B START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(idB, {
          action: 'REJECT',
          reason: '반려 상태 고정 확인',
        }),
        200,
        'T2-F12-04 B REJECT',
      );
      assertErrorEnvelope(
        await partner1.transitionBooking(idB, { action: 'APPROVE' }),
        409,
        'T2-F12-04 REJECTED -> APPROVE',
      );
      expect(extractBooking((await partner1.getBooking(idB)).body).status).toBe(
        'REJECTED',
      );

      // Booking C: CANCELLED -> START_REVIEW (409)
      const resC = await submitCompleteBooking(planner1, {
        venueId,
        slotDate: d3,
        timeSlot: 'MORNING',
      });
      expectStatus(resC, 201, 'T2-F12-04 create C');
      const idC = extractId(resC.body);
      expectStatus(
        await planner1.transitionBooking(idC, { action: 'CANCEL' }),
        200,
        'T2-F12-04 C CANCEL',
      );
      assertErrorEnvelope(
        await partner1.transitionBooking(idC, { action: 'START_REVIEW' }),
        409,
        'T2-F12-04 CANCELLED -> START_REVIEW',
      );
      expect(extractBooking((await partner1.getBooking(idC)).body).status).toBe(
        'CANCELLED',
      );

      // Booking D: CONFIRMED -> REJECT (409)
      const confirmedD = await driveBookingToConfirmed({
        plannerClient: planner1,
        partnerClient: partner1,
        venueId,
        slotDate: d4,
        timeSlot: 'MORNING',
      });
      assertErrorEnvelope(
        await partner1.transitionBooking(confirmedD.bookingId, {
          action: 'REJECT',
          reason: '확정 후 반려 불가',
        }),
        409,
        'T2-F12-04 CONFIRMED -> REJECT',
      );
      expect(
        extractBooking((await partner1.getBooking(confirmedD.bookingId)).body)
          .status,
      ).toBe('CONFIRMED');
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F12-05: role mismatches on workflow transitions return strict 403', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 32, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(createRes, 201, 'T2-F12-05 create booking');
      const bookingId = extractId(createRes.body);

      // Planner cannot execute partner-only actions
      assertErrorEnvelope(
        await planner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        403,
        'T2-F12-05 planner START_REVIEW',
      );

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F12-05 partner START_REVIEW',
      );

      assertErrorEnvelope(
        await planner1.transitionBooking(bookingId, { action: 'APPROVE' }),
        403,
        'T2-F12-05 planner APPROVE',
      );
      assertErrorEnvelope(
        await planner1.transitionBooking(bookingId, {
          action: 'REJECT',
          reason: '기획자 임의 반려 불가',
        }),
        403,
        'T2-F12-05 planner REJECT',
      );

      // Partner cannot execute planner-only actions
      assertErrorEnvelope(
        await partner1.transitionBooking(bookingId, { action: 'CANCEL' }),
        403,
        'T2-F12-05 partner CANCEL',
      );

      expectStatus(
        await partner1.transitionBooking(bookingId, {
          action: 'CONDITIONAL_APPROVE',
          conditions: '소음 제한 준수 서약',
        }),
        200,
        'T2-F12-05 partner CONDITIONAL_APPROVE',
      );

      assertErrorEnvelope(
        await partner1.transitionBooking(bookingId, {
          action: 'ACCEPT_CONDITIONS',
        }),
        403,
        'T2-F12-05 partner ACCEPT_CONDITIONS',
      );
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F12-06: approving queued #2 after #1 confirms and occupies the slot returns strict 409', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 33, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const b1 = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
      });
      expectStatus(b1, 201, 'T2-F12-06 #1 submit');
      const b1Id = extractId(b1.body);

      const b2 = await submitCompleteBooking(planner2, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
      });
      expectStatus(b2, 201, 'T2-F12-06 #2 submit');
      const b2Id = extractId(b2.body);

      // Drive #1 to CONFIRMED
      expectStatus(
        await partner1.transitionBooking(b1Id, { action: 'START_REVIEW' }),
        200,
        'T2-F12-06 #1 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(b1Id, { action: 'APPROVE' }),
        200,
        'T2-F12-06 #1 APPROVE',
      );
      expectStatus(await planner1.signContract(b1Id), [200, 201], 'T2-F12-06 #1 sign');
      expectStatus(
        await planner1.payBooking(b1Id, { method: 'CARD', paymentType: 'DEPOSIT' }),
        [200, 201],
        'T2-F12-06 #1 pay',
      );

      // Now #2 has been auto-rejected and slot is OCCUPIED; APPROVE must return 409
      const approve2 = await partner1.transitionBooking(b2Id, {
        action: 'APPROVE',
      });
      assertErrorEnvelope(
        approve2,
        409,
        'T2-F12-06 APPROVE #2 on already occupied/auto-rejected slot',
      );
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
    }
  });
});

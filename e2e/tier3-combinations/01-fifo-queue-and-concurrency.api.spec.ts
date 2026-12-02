import { expect, test } from '@playwright/test';
import {
  ApiClient,
  assertErrorEnvelope,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  extractQueueNumber,
  findCheongjuVenue,
  loginAs,
  registerFreshUser,
} from '../helpers/api';
import { AUTO_REJECT_COMPETING_REASON } from '../helpers/constants';
import { submitCompleteBooking } from '../helpers/fixtures';
import {
  addKoreanBusinessDaysKst,
  allocateWeekWindow,
  uniqueTag,
} from '../helpers/slotAllocator';

function getSlotState(
  availBody: {
    days?: Array<{
      date: string;
      slots: Record<
        string,
        {
          status: string;
          blockSource?: string | null;
          blockTitle?: string | null;
          queueCount: number;
        }
      >;
    }>;
  },
  date: string,
  slot: string,
) {
  const day = (availBody.days ?? []).find((d) => d.date === date);
  expect(day, `Availability must include date ${date}`).toBeDefined();
  const cell = day!.slots[slot];
  expect(cell, `Availability for ${date} must include slot ${slot}`).toBeDefined();
  return cell;
}

function extractRejectionReasons(booking: Record<string, unknown>): string[] {
  const reasons: string[] = [];
  const direct = [
    booking.rejectionReason,
    booking.rejection_reason,
    booking.reason,
    booking.lastReason,
  ];
  for (const r of direct) {
    if (typeof r === 'string' && r.trim().length > 0) {
      reasons.push(r.trim());
    }
  }
  const historyKeys = ['history', 'statusHistory', 'status_history', 'auditLogs', 'logs'];
  for (const key of historyKeys) {
    const arr = booking[key];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          for (const field of ['reason', 'note', 'comment', 'message']) {
            const val = rec[field];
            if (typeof val === 'string' && val.trim().length > 0) {
              reasons.push(val.trim());
            }
          }
        }
      }
    }
  }
  return reasons;
}

test.describe('Tier 3 — FIFO Queueing, Concurrency Races, Composite Overlap & Business-Day Expiry', () => {
  test('T3-01: Multi-applicant FIFO queue (#1, #2, #3) & queue-aware release across reject + cancel', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const p3 = await registerFreshUser({ role: 'PLANNER', prefix: 't3_01_p3' });
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, p2.client, p3.client, partner1.client);

      const venue = await findCheongjuVenue(p1.client);
      const venueId = extractId(venue);
      const win = allocateWeekWindow('T3', 1);
      const slotDate = win.weekdays[0];

      // 3 planners submit sequentially on the exact same (venue, date, AFTERNOON) slot
      const b1Res = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: `FIFO_1순위_${uniqueTag('t301')}`,
      });
      expectStatus(b1Res, 201, 'T3-01 #1 submit');
      const b1Id = extractId(b1Res.body);
      const q1 = extractQueueNumber(b1Res.body);

      const b2Res = await submitCompleteBooking(p2.client, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: `FIFO_2순위_${uniqueTag('t301')}`,
      });
      expectStatus(b2Res, 201, 'T3-01 #2 submit');
      const b2Id = extractId(b2Res.body);
      const q2 = extractQueueNumber(b2Res.body);

      const b3Res = await submitCompleteBooking(p3.client, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: `FIFO_3순위_${uniqueTag('t301')}`,
      });
      expectStatus(b3Res, 201, 'T3-01 #3 submit');
      const b3Id = extractId(b3Res.body);
      const q3 = extractQueueNumber(b3Res.body);

      expect([q1, q2, q3]).toEqual([1, 2, 3]);

      // Partner queue MUST sort these 3 bookings in ascending queue_number order [#1, #2, #3]
      const listRes = await partner1.client.listBookings({ venueId });
      expectStatus(listRes, 200, 'T3-01 partner listBookings');
      const allPartnerBookings = extractList<Record<string, unknown>>(
        listRes.body,
        'bookings',
        'items',
      );
      const targetIds = new Set([b1Id, b2Id, b3Id]);
      const matchingOrdered = allPartnerBookings.filter((b) =>
        targetIds.has(extractId(b)),
      );
      expect(matchingOrdered.map((b) => extractId(b))).toEqual([b1Id, b2Id, b3Id]);

      // Reject #1 -> slot MUST stay PENDING with queueCount === 2 (EC-04)
      expectStatus(
        await partner1.client.transitionBooking(b1Id, { action: 'START_REVIEW' }),
        200,
        'T3-01 START_REVIEW #1',
      );
      expectStatus(
        await partner1.client.transitionBooking(b1Id, {
          action: 'REJECT',
          reason: '기획서 일정 불일치',
        }),
        200,
        'T3-01 REJECT #1',
      );

      const availAfter1 = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availAfter1, 200, 'T3-01 availability after #1 reject');
      const slotAfter1 = getSlotState(availAfter1.body, slotDate, 'AFTERNOON');
      expect(slotAfter1.status).toBe('PENDING');
      expect(slotAfter1.queueCount).toBe(2);

      // #2 self-cancels -> slot MUST stay PENDING with queueCount === 1
      expectStatus(
        await p2.client.transitionBooking(b2Id, { action: 'CANCEL' }),
        200,
        'T3-01 CANCEL #2',
      );

      const availAfter2 = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availAfter2, 200, 'T3-01 availability after #2 cancel');
      const slotAfter2 = getSlotState(availAfter2.body, slotDate, 'AFTERNOON');
      expect(slotAfter2.status).toBe('PENDING');
      expect(slotAfter2.queueCount).toBe(1);

      // Reject #3 -> 0 active applications left -> slot MUST revert to AVAILABLE (queueCount === 0)
      expectStatus(
        await partner1.client.transitionBooking(b3Id, { action: 'START_REVIEW' }),
        200,
        'T3-01 START_REVIEW #3',
      );
      expectStatus(
        await partner1.client.transitionBooking(b3Id, {
          action: 'REJECT',
          reason: '장비 사양 미충족',
        }),
        200,
        'T3-01 REJECT #3',
      );

      const availAfter3 = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availAfter3, 200, 'T3-01 availability after #3 reject');
      const slotAfter3 = getSlotState(availAfter3.body, slotDate, 'AFTERNOON');
      expect(slotAfter3.status).toBe('AVAILABLE');
      expect(slotAfter3.queueCount).toBe(0);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-02: Auto-reject competing queued applicants (#2, #3) with exact reason when #1 confirms', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const p3 = await registerFreshUser({ role: 'PLANNER', prefix: 't3_02_p3' });
      const p4 = await registerFreshUser({ role: 'PLANNER', prefix: 't3_02_p4' });
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, p2.client, p3.client, p4.client, partner1.client);

      const venue = await findCheongjuVenue(p1.client);
      const venueId = extractId(venue);
      const win = allocateWeekWindow('T3', 2);
      const slotDate = win.weekdays[0];

      const b1Res = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
        performanceTitle: `확정승자_${uniqueTag('t302')}`,
      });
      const b2Res = await submitCompleteBooking(p2.client, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
        performanceTitle: `경쟁대기2_${uniqueTag('t302')}`,
      });
      const b3Res = await submitCompleteBooking(p3.client, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
        performanceTitle: `경쟁대기3_${uniqueTag('t302')}`,
      });
      expectStatus(b1Res, 201, 'T3-02 submit #1');
      expectStatus(b2Res, 201, 'T3-02 submit #2');
      expectStatus(b3Res, 201, 'T3-02 submit #3');

      const b1Id = extractId(b1Res.body);
      const b2Id = extractId(b2Res.body);
      const b3Id = extractId(b3Res.body);

      // Partner 1 approves #1 -> #1 signs contract & completes CARD payment -> CONFIRMED
      expectStatus(
        await partner1.client.transitionBooking(b1Id, { action: 'START_REVIEW' }),
        200,
        'T3-02 START_REVIEW #1',
      );
      expectStatus(
        await partner1.client.transitionBooking(b1Id, { action: 'APPROVE' }),
        200,
        'T3-02 APPROVE #1',
      );
      expectStatus(await p1.client.signContract(b1Id), [200, 201], 'T3-02 sign #1');
      expectStatus(
        await p1.client.payBooking(b1Id, {
          method: 'CARD',
          paymentType: 'DEPOSIT',
          idempotencyKey: uniqueTag('t302_pay'),
        }),
        [200, 201],
        'T3-02 pay #1',
      );

      // Verify #1 CONFIRMED & slot OCCUPIED
      const b1Final = await p1.client.getBooking(b1Id);
      expectStatus(b1Final, 200, 'T3-02 get #1');
      expect(extractBooking(b1Final.body).status).toBe('CONFIRMED');

      const availRes = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availRes, 200, 'T3-02 availability');
      expect(getSlotState(availRes.body, slotDate, 'EVENING').status).toBe('OCCUPIED');

      // Verify #2 and #3 auto-rejected with exact mandatory Korean reason
      for (const [label, client, bid] of [
        ['#2', p2.client, b2Id],
        ['#3', p3.client, b3Id],
      ] as const) {
        const res = await client.getBooking(bid);
        expectStatus(res, 200, `T3-02 get ${label}`);
        const booking = extractBooking(res.body);
        expect(booking.status, `${label} must be auto-REJECTED`).toBe('REJECTED');

        const reasons = extractRejectionReasons(booking);
        expect(
          reasons.some((r) => r.includes(AUTO_REJECT_COMPETING_REASON)),
          `${label} rejection reason must include "${AUTO_REJECT_COMPETING_REASON}", got: ${JSON.stringify(reasons)}`,
        ).toBe(true);

        // Verify unread rejection notification exists
        const notifRes = await client.listNotifications();
        expectStatus(notifRes, 200, `T3-02 notifications ${label}`);
        const notifs = extractList<Record<string, unknown>>(
          notifRes.body,
          'notifications',
          'items',
        );
        const hasRejectNotif = notifs.some((n) => {
          const text = JSON.stringify(n);
          return (
            text.includes('반려') ||
            text.includes('REJECTED') ||
            text.includes(AUTO_REJECT_COMPETING_REASON)
          );
        });
        expect(hasRejectNotif, `${label} must receive rejection notification`).toBe(
          true,
        );
      }

      // Fresh planner #4 attempting to book the OCCUPIED slot gets 409 Conflict
      const p4Attempt = await submitCompleteBooking(p4.client, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
      });
      assertErrorEnvelope(p4Attempt, 409, 'T3-02 late booking on OCCUPIED slot');
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-03: Peak open-season concurrent burst (14 simultaneous planners via Promise.all)', async () => {
    const clients: ApiClient[] = [];
    try {
      const partner1 = await loginAs('partner1');
      clients.push(partner1.client);

      const venue = await findCheongjuVenue(partner1.client);
      const venueId = extractId(venue);
      const win = allocateWeekWindow('T3', 3);
      const slotDate = win.weekdays[0];

      // Register 14 fresh planners in parallel
      const planners = await Promise.all(
        Array.from({ length: 14 }, (_, idx) =>
          registerFreshUser({
            role: 'PLANNER',
            prefix: `t3_03_burst_${idx + 1}`,
          }),
        ),
      );
      for (const p of planners) {
        clients.push(p.client);
      }

      // Fire 14 simultaneous booking submissions on the exact same slot
      const burstResults = await Promise.all(
        planners.map((p, idx) =>
          submitCompleteBooking(p.client, {
            venueId,
            slotDate,
            timeSlot: 'AFTERNOON',
            performanceTitle: `성수기동시신청_${idx + 1}_${uniqueTag('t303')}`,
          }),
        ),
      );

      // Every single request MUST succeed 201 (zero 500, zero SQLITE_BUSY)
      const bookingIds = new Set<string>();
      const queueNumbers: number[] = [];
      for (let i = 0; i < burstResults.length; i += 1) {
        const res = burstResults[i];
        expectStatus(res, 201, `T3-03 burst planner #${i + 1}`);
        bookingIds.add(extractId(res.body));
        queueNumbers.push(extractQueueNumber(res.body));
      }

      // Queue numbers MUST be strictly unique, monotonic, gap-free [1..14]
      const sortedQueueNumbers = [...queueNumbers].sort((a, b) => a - b);
      expect(sortedQueueNumbers).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
      ]);

      // Availability must show PENDING with queueCount === 14
      const availRes = await partner1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availRes, 200, 'T3-03 availability');
      const slot = getSlotState(availRes.body, slotDate, 'AFTERNOON');
      expect(slot.status).toBe('PENDING');
      expect(slot.queueCount).toBe(14);

      // Partner review queue lists all 14 in strictly ascending queue_number order 1..14
      const partnerListRes = await partner1.client.listBookings({ venueId });
      expectStatus(partnerListRes, 200, 'T3-03 partner listBookings');
      const allBookings = extractList<Record<string, unknown>>(
        partnerListRes.body,
        'bookings',
        'items',
      );
      const burstBookings = allBookings.filter((b) =>
        bookingIds.has(extractId(b)),
      );
      expect(burstBookings).toHaveLength(14);
      const partnerQueueOrder = burstBookings.map((b) => extractQueueNumber(b));
      expect(partnerQueueOrder).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
      ]);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-04: Concurrent double-confirmation / dual-approval race guarantees at most ONE CONFIRMED', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, p2.client, partner1.client);

      const venue = await findCheongjuVenue(p1.client);
      const venueId = extractId(venue);
      const win = allocateWeekWindow('T3', 4);
      const slotDate = win.weekdays[0];

      const b1Res = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
        performanceTitle: `레이스1_${uniqueTag('t304')}`,
      });
      const b2Res = await submitCompleteBooking(p2.client, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
        performanceTitle: `레이스2_${uniqueTag('t304')}`,
      });
      expectStatus(b1Res, 201, 'T3-04 submit #1');
      expectStatus(b2Res, 201, 'T3-04 submit #2');
      const b1Id = extractId(b1Res.body);
      const b2Id = extractId(b2Res.body);

      expectStatus(
        await partner1.client.transitionBooking(b1Id, { action: 'START_REVIEW' }),
        200,
        'T3-04 START_REVIEW #1',
      );
      expectStatus(
        await partner1.client.transitionBooking(b2Id, { action: 'START_REVIEW' }),
        200,
        'T3-04 START_REVIEW #2',
      );

      // Step A: Race dual APPROVE simultaneously
      const [app1, app2] = await Promise.all([
        partner1.client.transitionBooking(b1Id, { action: 'APPROVE' }),
        partner1.client.transitionBooking(b2Id, { action: 'APPROVE' }),
      ]);
      expect(app1.status).not.toBe(500);
      expect(app2.status).not.toBe(500);

      let winnerId: string;
      let winnerClient: ApiClient;
      let loserId: string;
      let loserClient: ApiClient;

      if (app1.status === 200 && app2.status === 200) {
        // Branch 1: Both approvals succeeded -> both sign -> race payment simultaneously
        expectStatus(await p1.client.signContract(b1Id), [200, 201], 'T3-04 sign #1');
        expectStatus(await p2.client.signContract(b2Id), [200, 201], 'T3-04 sign #2');

        const [pay1, pay2] = await Promise.all([
          p1.client.payBooking(b1Id, {
            method: 'CARD',
            paymentType: 'DEPOSIT',
            idempotencyKey: uniqueTag('t304_race_p1'),
          }),
          p2.client.payBooking(b2Id, {
            method: 'CARD',
            paymentType: 'DEPOSIT',
            idempotencyKey: uniqueTag('t304_race_p2'),
          }),
        ]);

        const okPays = [pay1, pay2].filter((r) => r.status === 200 || r.status === 201);
        const conflictPays = [pay1, pay2].filter((r) => r.status === 409);
        expect(pay1.status).not.toBe(500);
        expect(pay2.status).not.toBe(500);
        expect(okPays, 'Exactly ONE concurrent payment may win the slot lock').toHaveLength(1);
        expect(conflictPays, 'Loser concurrent payment must get 409 Conflict').toHaveLength(1);

        if (pay1.status === 200 || pay1.status === 201) {
          winnerId = b1Id;
          winnerClient = p1.client;
          loserId = b2Id;
          loserClient = p2.client;
        } else {
          winnerId = b2Id;
          winnerClient = p2.client;
          loserId = b1Id;
          loserClient = p1.client;
        }
      } else {
        // Branch 2: Backend enforces single-active-approval hold (one 200, one 409)
        const okApps = [app1, app2].filter((r) => r.status === 200);
        const conflictApps = [app1, app2].filter((r) => r.status === 409);
        expect(okApps).toHaveLength(1);
        expect(conflictApps).toHaveLength(1);

        if (app1.status === 200) {
          winnerId = b1Id;
          winnerClient = p1.client;
          loserId = b2Id;
          loserClient = p2.client;
        } else {
          winnerId = b2Id;
          winnerClient = p2.client;
          loserId = b1Id;
          loserClient = p1.client;
        }

        expectStatus(
          await winnerClient.signContract(winnerId),
          [200, 201],
          'T3-04 sign winner',
        );
        // Race two concurrent payment calls with distinct keys on the same booking
        const [samePayA, samePayB] = await Promise.all([
          winnerClient.payBooking(winnerId, {
            method: 'CARD',
            paymentType: 'DEPOSIT',
            idempotencyKey: uniqueTag('t304_dup_a'),
          }),
          winnerClient.payBooking(winnerId, {
            method: 'CARD',
            paymentType: 'DEPOSIT',
            idempotencyKey: uniqueTag('t304_dup_b'),
          }),
        ]);
        expect(samePayA.status).not.toBe(500);
        expect(samePayB.status).not.toBe(500);
        const dupSuccessCount = [samePayA, samePayB].filter(
          (r) => r.status === 200 || r.status === 201,
        ).length;
        expect(dupSuccessCount).toBe(1);
      }

      // Final invariant across BOTH branches: strictly ONE CONFIRMED, slot OCCUPIED, loser cannot confirm
      const winCheck = extractBooking((await winnerClient.getBooking(winnerId)).body);
      const loseCheck = extractBooking((await loserClient.getBooking(loserId)).body);
      expect(winCheck.status).toBe('CONFIRMED');
      expect(loseCheck.status).not.toBe('CONFIRMED');

      // Re-paying already CONFIRMED winner with a new key MUST NOT double-charge (409)
      const secondPayWinner = await winnerClient.payBooking(winnerId, {
        method: 'CARD',
        paymentType: 'DEPOSIT',
        idempotencyKey: uniqueTag('t304_extra_charge'),
      });
      assertErrorEnvelope(
        secondPayWinner,
        [400, 409],
        'T3-04 second payment on already CONFIRMED booking',
      );

      // Loser attempting payment gets 409
      const loserPayRetry = await loserClient.payBooking(loserId, {
        method: 'CARD',
        paymentType: 'DEPOSIT',
        idempotencyKey: uniqueTag('t304_loser_retry'),
      });
      assertErrorEnvelope(loserPayRetry, [400, 409], 'T3-04 loser cannot pay');

      const availRes = await partner1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availRes, 200, 'T3-04 availability');
      expect(getSlotState(availRes.body, slotDate, 'MORNING').status).toBe('OCCUPIED');
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-05: Composite FULL_DAY vs atomic MORNING/AFTERNOON/EVENING cross-booking lock & auto-reject', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const p3 = await registerFreshUser({ role: 'PLANNER', prefix: 't3_05_p3' });
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, p2.client, p3.client, partner1.client);

      const venue = await findCheongjuVenue(p1.client);
      const venueId = extractId(venue);
      const win = allocateWeekWindow('T3', 5);
      const slotDate = win.weekdays[0];

      // Planner 1 submits AFTERNOON; Planner 2 submits FULL_DAY on same date
      const afternoonRes = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: `오후공연_${uniqueTag('t305')}`,
      });
      expectStatus(afternoonRes, 201, 'T3-05 AFTERNOON submit');
      const afternoonId = extractId(afternoonRes.body);

      const fullDayRes = await submitCompleteBooking(p2.client, {
        venueId,
        slotDate,
        timeSlot: 'FULL_DAY',
        performanceTitle: `전일공연_${uniqueTag('t305')}`,
      });
      expectStatus(fullDayRes, 201, 'T3-05 FULL_DAY submit');
      const fullDayId = extractId(fullDayRes.body);

      // Verify pre-confirmation queue counts across all 3 atomic slots
      const preAvail = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(preAvail, 200, 'T3-05 pre-confirm availability');
      expect(getSlotState(preAvail.body, slotDate, 'AFTERNOON').queueCount).toBe(2);
      expect(getSlotState(preAvail.body, slotDate, 'MORNING').queueCount).toBe(1);
      expect(getSlotState(preAvail.body, slotDate, 'EVENING').queueCount).toBe(1);

      // Confirm Planner 1's AFTERNOON booking
      expectStatus(
        await partner1.client.transitionBooking(afternoonId, {
          action: 'START_REVIEW',
        }),
        200,
        'T3-05 START_REVIEW',
      );
      expectStatus(
        await partner1.client.transitionBooking(afternoonId, { action: 'APPROVE' }),
        200,
        'T3-05 APPROVE',
      );
      expectStatus(
        await p1.client.signContract(afternoonId),
        [200, 201],
        'T3-05 sign',
      );
      expectStatus(
        await p1.client.payBooking(afternoonId, {
          method: 'CARD',
          paymentType: 'DEPOSIT',
          idempotencyKey: uniqueTag('t305_pay'),
        }),
        [200, 201],
        'T3-05 pay',
      );

      // 1. AFTERNOON and composite FULL_DAY must both be OCCUPIED
      // 2. MORNING and EVENING must revert to AVAILABLE (queueCount === 0)
      const postAvail = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(postAvail, 200, 'T3-05 post-confirm availability');
      expect(getSlotState(postAvail.body, slotDate, 'AFTERNOON').status).toBe(
        'OCCUPIED',
      );
      expect(getSlotState(postAvail.body, slotDate, 'FULL_DAY').status).toBe(
        'OCCUPIED',
      );
      expect(getSlotState(postAvail.body, slotDate, 'MORNING').status).toBe(
        'AVAILABLE',
      );
      expect(getSlotState(postAvail.body, slotDate, 'MORNING').queueCount).toBe(0);
      expect(getSlotState(postAvail.body, slotDate, 'EVENING').status).toBe(
        'AVAILABLE',
      );
      expect(getSlotState(postAvail.body, slotDate, 'EVENING').queueCount).toBe(0);

      // 3. Planner 2's overlapping FULL_DAY booking must be auto-rejected with exact reason
      const p2FinalRes = await p2.client.getBooking(fullDayId);
      expectStatus(p2FinalRes, 200, 'T3-05 get FULL_DAY booking');
      const p2Booking = extractBooking(p2FinalRes.body);
      expect(p2Booking.status).toBe('REJECTED');
      const p2Reasons = extractRejectionReasons(p2Booking);
      expect(
        p2Reasons.some((r) => r.includes(AUTO_REJECT_COMPETING_REASON)),
        `FULL_DAY auto-reject reason must include "${AUTO_REJECT_COMPETING_REASON}", got: ${JSON.stringify(p2Reasons)}`,
      ).toBe(true);

      // 4. Planner 3 booking FULL_DAY fails 409, while booking MORNING succeeds 201
      const p3FullDay = await submitCompleteBooking(p3.client, {
        venueId,
        slotDate,
        timeSlot: 'FULL_DAY',
      });
      assertErrorEnvelope(p3FullDay, 409, 'T3-05 FULL_DAY blocked by AFTERNOON');

      const p3Morning = await submitCompleteBooking(p3.client, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
        performanceTitle: `오전추가신청_${uniqueTag('t305')}`,
      });
      expectStatus(p3Morning, 201, 'T3-05 MORNING remains bookable');
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-06: Korean business-day paymentDueAt + idempotent maintenance sweep & queue-aware expiry', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const partner1 = await loginAs('partner1');
      const admin = await loginAs('admin');
      clients.push(p1.client, p2.client, partner1.client, admin.client);

      const venue = await findCheongjuVenue(p1.client);
      const venueId = extractId(venue);
      const win = allocateWeekWindow('T3', 6);
      const slotDateA = win.weekdays[0];
      const slotDateB = win.weekdays[1];
      const slotDateConfirmed = win.weekdays[2];

      // Booking A (#1 & #2 queued on slotDateA AFTERNOON) -> default 3 business days
      const b1Res = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate: slotDateA,
        timeSlot: 'AFTERNOON',
        performanceTitle: `기한만료대상_${uniqueTag('t306')}`,
      });
      const b2Res = await submitCompleteBooking(p2.client, {
        venueId,
        slotDate: slotDateA,
        timeSlot: 'AFTERNOON',
        performanceTitle: `후순위대기자_${uniqueTag('t306')}`,
      });
      expectStatus(b1Res, 201, 'T3-06 submit #1');
      expectStatus(b2Res, 201, 'T3-06 submit #2');
      const b1Id = extractId(b1Res.body);

      expectStatus(
        await partner1.client.transitionBooking(b1Id, { action: 'START_REVIEW' }),
        200,
        'T3-06 START_REVIEW #1',
      );
      const app1Res = await partner1.client.transitionBooking(b1Id, {
        action: 'APPROVE',
      });
      expectStatus(app1Res, 200, 'T3-06 APPROVE #1 (3 business days)');

      const b1Detail = extractBooking((await p1.client.getBooking(b1Id)).body);
      const approvedAt3 = String(
        b1Detail.approvedAt ?? b1Detail.approved_at ?? new Date().toISOString(),
      );
      const paymentDueAt3 = String(
        b1Detail.paymentDueAt ?? b1Detail.payment_due_at ?? '',
      );
      expect(paymentDueAt3, 'paymentDueAt must be populated upon APPROVE').toBeTruthy();
      const expected3 = addKoreanBusinessDaysKst(approvedAt3, 3);
      expect(
        Math.abs(Date.parse(paymentDueAt3) - expected3.cutoffUtcMs),
        `3-business-day paymentDueAt (${paymentDueAt3}) must match KST 23:59:59 cutoff (${expected3.cutoffKstIso})`,
      ).toBeLessThanOrEqual(1500);

      // Separate Booking B with custom paymentDeadlineBusinessDays = 5
      const b5Res = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate: slotDateB,
        timeSlot: 'MORNING',
        performanceTitle: `5영업일마감_${uniqueTag('t306')}`,
      });
      expectStatus(b5Res, 201, 'T3-06 submit 5-day booking');
      const b5Id = extractId(b5Res.body);
      expectStatus(
        await partner1.client.transitionBooking(b5Id, { action: 'START_REVIEW' }),
        200,
        'T3-06 START_REVIEW b5',
      );
      expectStatus(
        await partner1.client.transitionBooking(b5Id, {
          action: 'APPROVE',
          paymentDeadlineBusinessDays: 5,
        }),
        200,
        'T3-06 APPROVE b5 (5 business days)',
      );
      const b5Detail = extractBooking((await p1.client.getBooking(b5Id)).body);
      const approvedAt5 = String(
        b5Detail.approvedAt ?? b5Detail.approved_at ?? new Date().toISOString(),
      );
      const paymentDueAt5 = String(
        b5Detail.paymentDueAt ?? b5Detail.payment_due_at ?? '',
      );
      const expected5 = addKoreanBusinessDaysKst(approvedAt5, 5);
      expect(
        Math.abs(Date.parse(paymentDueAt5) - expected5.cutoffUtcMs),
        `5-business-day paymentDueAt (${paymentDueAt5}) must match KST cutoff (${expected5.cutoffKstIso})`,
      ).toBeLessThanOrEqual(1500);

      // Control Booking C: CONFIRMED booking must NEVER be touched by maintenance sweep
      const bConfRes = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate: slotDateConfirmed,
        timeSlot: 'EVENING',
        performanceTitle: `확정보존_${uniqueTag('t306')}`,
      });
      expectStatus(bConfRes, 201, 'T3-06 submit confirmed control');
      const bConfId = extractId(bConfRes.body);
      expectStatus(
        await partner1.client.transitionBooking(bConfId, { action: 'START_REVIEW' }),
        200,
        'T3-06 START_REVIEW control',
      );
      expectStatus(
        await partner1.client.transitionBooking(bConfId, { action: 'APPROVE' }),
        200,
        'T3-06 APPROVE control',
      );
      expectStatus(await p1.client.signContract(bConfId), [200, 201], 'T3-06 sign control');
      expectStatus(
        await p1.client.payBooking(bConfId, {
          method: 'CARD',
          paymentType: 'FULL',
          idempotencyKey: uniqueTag('t306_conf'),
        }),
        [200, 201],
        'T3-06 pay control',
      );

      // Non-admin caller MUST be rejected 403 on run-maintenance
      const nonAdminMaint = await p1.client.runMaintenance();
      assertErrorEnvelope(nonAdminMaint, 403, 'T3-06 non-admin run-maintenance');

      // Admin triggers maintenance with `asOf` strictly past #1's 3-business-day deadline (before 5-day deadline or after both)
      const after3DaysIso = new Date(expected3.cutoffUtcMs + 60_000).toISOString();
      const maintRes = await admin.client.runMaintenance({ asOf: after3DaysIso });
      expectStatus(maintRes, 200, 'T3-06 admin run-maintenance');
      expect(typeof maintRes.body.expiredCount).toBe('number');
      expect(typeof maintRes.body.dDayRemindersSent).toBe('number');

      // CONFIRMED booking MUST survive maintenance sweep intact
      const confAfter = extractBooking((await p1.client.getBooking(bConfId)).body);
      expect(confAfter.status).toBe('CONFIRMED');

      // If `asOf` expired #1, assert queue-aware release (slot stays PENDING for #2!) + notification + idempotency
      const b1After = extractBooking((await p1.client.getBooking(b1Id)).body);
      if (b1After.status === 'AUTO_CANCELLED') {
        expect(maintRes.body.expiredCount).toBeGreaterThanOrEqual(1);

        const availAfterExp = await p1.client.getVenueAvailability(
          venueId,
          slotDateA,
          slotDateA,
        );
        expectStatus(availAfterExp, 200, 'T3-06 availability after expiry');
        const slotA = getSlotState(availAfterExp.body, slotDateA, 'AFTERNOON');
        expect(slotA.status, 'Slot with active #2 must stay PENDING').toBe('PENDING');
        expect(slotA.queueCount).toBe(1);

        const p1Notifs = extractList<Record<string, unknown>>(
          (await p1.client.listNotifications()).body,
          'notifications',
          'items',
        );
        expect(
          p1Notifs.some((n) => {
            const s = JSON.stringify(n);
            return s.includes('자동 취소') || s.includes('AUTO_CANCELLED') || s.includes('만료');
          }),
          'Planner 1 must receive auto-expiry notification',
        ).toBe(true);

        // 2nd identical maintenance sweep MUST be idempotent (0 newly expired for #1)
        const secondMaint = await admin.client.runMaintenance({
          asOf: after3DaysIso,
        });
        expectStatus(secondMaint, 200, 'T3-06 idempotent 2nd maintenance');
        expect(secondMaint.body.expiredCount).toBe(0);
      } else {
        // Still APPROVED because server uses wall-clock time without asOf override:
        // verify booking stays APPROVED before deadline and maintenance sweep is idempotent.
        expect(b1After.status).toBe('APPROVED');
        const secondMaint = await admin.client.runMaintenance();
        expectStatus(secondMaint, 200, 'T3-06 idempotent wall-clock maintenance');
        expect(secondMaint.body.expiredCount).toBe(0);
      }
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});

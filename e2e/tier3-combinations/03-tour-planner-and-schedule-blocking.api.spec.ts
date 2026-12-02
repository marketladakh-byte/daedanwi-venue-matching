import { expect, test } from '@playwright/test';
import {
  ApiClient,
  assertErrorEnvelope,
  createApprovedTestVenue,
  driveBookingToConfirmed,
  expectStatus,
  extractId,
  extractList,
  extractVenue,
  findCheongjuVenue,
  findVenueByRegion,
  findVenuesByPartner,
  loginAs,
} from '../helpers/api';
import { submitCompleteBooking } from '../helpers/fixtures';
import {
  allocateCurrentMonthOpenDay,
  allocateWeekWindow,
  uniqueTag,
} from '../helpers/slotAllocator';

function findPinAvailableDays(
  mapBody: { pins?: Array<Record<string, unknown>> },
  venueId: string,
): number {
  const pin = (mapBody.pins ?? []).find((p) => extractId(p) === venueId);
  expect(pin, `Map pins must contain venue ${venueId}`).toBeDefined();
  const count = pin!.monthlyAvailableDays ?? pin!.monthly_available_days;
  expect(typeof count).toBe('number');
  return count as number;
}

test.describe('Tier 3 — Tour Planner Conflicts/Stale Alerts & Partner Schedule Blocking / Policy Toggles', () => {
  test('T3-12: Tour Planner multi-region comparison (CAPITAL + CHUNGCHEONG + YEONGNAM), date overlap conflict & resolution', async () => {
    const clients: ApiClient[] = [];
    let createdPlanId: string | null = null;
    try {
      const p1 = await loginAs('planner1');
      clients.push(p1.client);

      const capitalVenue = await findVenueByRegion(p1.client, 'CAPITAL');
      const chungcheongVenue = await findVenueByRegion(p1.client, 'CHUNGCHEONG');
      const yeongnamVenue = await findVenueByRegion(p1.client, 'YEONGNAM');

      const capitalId = extractId(capitalVenue);
      const chungcheongId = extractId(chungcheongVenue);
      const yeongnamId = extractId(yeongnamVenue);

      const win = allocateWeekWindow('T3', 12);
      const day0 = win.weekdays[0];
      const day1 = win.weekdays[1];
      const day2 = win.weekdays[2];

      const planRes = await p1.client.createTourPlan({
        title: `3권역전국투어_${uniqueTag('t312')}`,
        description: '수도권-충청권-영남권 비교 투어',
      });
      expectStatus(planRes, [200, 201], 'T3-12 createTourPlan');
      const planId = extractId(planRes.body);
      createdPlanId = planId;

      // Stop 1 (CAPITAL, day0) & Stop 2 (CHUNGCHEONG, SAME day0 -> intentional overlap!), Stop 3 (YEONGNAM, day2)
      const s1Res = await p1.client.addTourStop(planId, {
        venueId: capitalId,
        slotDate: day0,
        timeSlot: 'EVENING',
      });
      const s2Res = await p1.client.addTourStop(planId, {
        venueId: chungcheongId,
        slotDate: day0,
        timeSlot: 'EVENING',
      });
      const s3Res = await p1.client.addTourStop(planId, {
        venueId: yeongnamId,
        slotDate: day2,
        timeSlot: 'EVENING',
      });
      expectStatus(s1Res, [200, 201], 'T3-12 add stop 1');
      expectStatus(s2Res, [200, 201], 'T3-12 add stop 2');
      expectStatus(s3Res, [200, 201], 'T3-12 add stop 3');
      const stop2Id = extractId(s2Res.body);

      // Compare #1: MUST detect date overlap conflict across CAPITAL & CHUNGCHEONG and positive estimated cost
      const cmp1 = await p1.client.compareTourPlan(planId);
      expectStatus(cmp1, 200, 'T3-12 compare #1');
      expect(cmp1.body.venues.length).toBe(3);
      expect(cmp1.body.conflicts.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(cmp1.body.conflicts)).toContain(day0);
      expect(cmp1.body.estimatedTotalKrw).toBeGreaterThan(0);

      // Resolve overlap: remove conflicting Stop 2 and re-add on day1
      expectStatus(
        await p1.client.removeTourStop(planId, stop2Id),
        [200, 204],
        'T3-12 remove stop 2',
      );
      expectStatus(
        await p1.client.addTourStop(planId, {
          venueId: chungcheongId,
          slotDate: day1,
          timeSlot: 'EVENING',
        }),
        [200, 201],
        'T3-12 re-add stop 2 on day1',
      );

      // Compare #2: ZERO conflicts, 3 sequential stops, positive estimated total
      const cmp2 = await p1.client.compareTourPlan(planId);
      expectStatus(cmp2, 200, 'T3-12 compare #2');
      expect(cmp2.body.conflicts).toHaveLength(0);
      expect(cmp2.body.stops).toHaveLength(3);
      expect(cmp2.body.estimatedTotalKrw).toBeGreaterThan(0);
    } finally {
      if (createdPlanId && clients[0]) {
        await clients[0].deleteTourPlan(createdPlanId).catch(() => undefined);
      }
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-13: Tour Planner live stale-slot alert after competing confirmation + Tour-to-Booking handoff', async () => {
    const clients: ApiClient[] = [];
    let createdPlanId: string | null = null;
    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const partner1 = await loginAs('partner1');
      const partner2 = await loginAs('partner2');
      clients.push(p1.client, p2.client, partner1.client, partner2.client);

      const p1Venues = await findVenuesByPartner(partner1.client);
      const p2Venues = await findVenuesByPartner(partner2.client);
      expect(p1Venues.length).toBeGreaterThan(0);
      expect(p2Venues.length).toBeGreaterThan(0);

      const venueAId = extractId(p1Venues[0]);
      const venueBId = extractId(p2Venues[0]);

      const win = allocateWeekWindow('T3', 13);
      const day0 = win.weekdays[0];
      const day1 = win.weekdays[1];
      const day2 = win.weekdays[2];

      const planRes = await p1.client.createTourPlan({
        title: `선점감지투어_${uniqueTag('t313')}`,
      });
      expectStatus(planRes, [200, 201], 'T3-13 createTourPlan');
      const planId = extractId(planRes.body);
      createdPlanId = planId;

      expectStatus(
        await p1.client.addTourStop(planId, {
          venueId: venueAId,
          slotDate: day0,
          timeSlot: 'AFTERNOON',
        }),
        [200, 201],
        'T3-13 add stop 1',
      );
      const stop2Res = await p1.client.addTourStop(planId, {
        venueId: venueBId,
        slotDate: day1,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(stop2Res, [200, 201], 'T3-13 add stop 2');
      const stop2Id = extractId(stop2Res.body);

      const beforeCmp = await p1.client.compareTourPlan(planId);
      expectStatus(beforeCmp, 200, 'T3-13 initial compare');
      expect(beforeCmp.body.unavailableStops).toHaveLength(0);

      // Competing Planner 2 confirms Venue B on day1 AFTERNOON -> OCCUPIED
      await driveBookingToConfirmed({
        plannerClient: p2.client,
        partnerClient: partner2.client,
        venueId: venueBId,
        slotDate: day1,
        timeSlot: 'AFTERNOON',
        performanceTitle: `타사선점공연_${uniqueTag('t313')}`,
      });

      // Compare MUST immediately populate unavailableStops with Stop 2
      const staleCmp = await p1.client.compareTourPlan(planId);
      expectStatus(staleCmp, 200, 'T3-13 stale compare');
      expect(staleCmp.body.unavailableStops.length).toBeGreaterThanOrEqual(1);
      const staleText = JSON.stringify(staleCmp.body.unavailableStops);
      expect(staleText).toContain(day1);

      // Replace stale Stop 2 with open day2 -> clears unavailableStops to []
      expectStatus(
        await p1.client.removeTourStop(planId, stop2Id),
        [200, 204],
        'T3-13 remove stale stop 2',
      );
      expectStatus(
        await p1.client.addTourStop(planId, {
          venueId: venueBId,
          slotDate: day2,
          timeSlot: 'AFTERNOON',
        }),
        [200, 201],
        'T3-13 add replacement stop 2',
      );
      const cleanCmp = await p1.client.compareTourPlan(planId);
      expectStatus(cleanCmp, 200, 'T3-13 clean compare');
      expect(cleanCmp.body.unavailableStops).toHaveLength(0);

      // Tour-to-Booking handoff for Stop 1 referencing tourPlanId
      const handoffRes = await submitCompleteBooking(p1.client, {
        venueId: venueAId,
        slotDate: day0,
        timeSlot: 'AFTERNOON',
        tourPlanId: planId,
        performanceTitle: `투어연계대관_${uniqueTag('t313')}`,
      });
      expectStatus(handoffRes, 201, 'T3-13 tour-to-booking handoff');
      const createdBookingId = extractId(handoffRes.body);
      const bDetail = await p1.client.getBooking(createdBookingId);
      expectStatus(bDetail, 200, 'T3-13 get handoff booking');
      expect(JSON.stringify(bDetail.body)).toContain(planId);
    } finally {
      if (createdPlanId && clients[0]) {
        await clients[0].deleteTourPlan(createdPlanId).catch(() => undefined);
      }
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-14: Partner HOUSE_EVENT & MAINTENANCE blocking -> immediate Map monthlyAvailableDays & Availability cache invalidation', async () => {
    const clients: ApiClient[] = [];
    let partnerClientRef: ApiClient | null = null;
    let targetVenueId: string | null = null;
    let targetDate: string | null = null;
    try {
      const p1 = await loginAs('planner1');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, partner1.client);
      partnerClientRef = partner1.client;

      const cheongju = await findCheongjuVenue(p1.client);
      const venueId = extractId(cheongju);
      targetVenueId = venueId;

      // Pick a current-month open day (preferredOffset: 0) where all 3 core slots are AVAILABLE
      const { month, date } = await allocateCurrentMonthOpenDay(
        p1.client,
        venueId,
        { preferredOffset: 0, requireAllCoreSlotsOpen: true },
      );
      targetDate = date;

      // Record baseline monthlyAvailableDays (warms map cache)
      const mapBefore = await p1.client.getVenuesMap({ month });
      expectStatus(mapBefore, 200, 'T3-14 map baseline');
      const baselineDays = findPinAvailableDays(mapBefore.body, venueId);
      expect(baselineDays).toBeGreaterThanOrEqual(1);

      // Partner blocks all 3 core slots on date D: MORNING + AFTERNOON (HOUSE_EVENT), EVENING (MAINTENANCE)
      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date,
          timeSlot: 'MORNING',
          blockType: 'HOUSE_EVENT',
          title: '청주 시립교향악단 정기연주회',
        }),
        200,
        'T3-14 block MORNING HOUSE_EVENT',
      );
      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date,
          timeSlot: 'AFTERNOON',
          blockType: 'HOUSE_EVENT',
          title: '청주 시립교향악단 정기연주회',
        }),
        200,
        'T3-14 block AFTERNOON HOUSE_EVENT',
      );
      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date,
          timeSlot: 'EVENING',
          blockType: 'MAINTENANCE',
          title: '무대 조명 점검',
        }),
        200,
        'T3-14 block EVENING MAINTENANCE',
      );

      // Immediately verify Map cache invalidated: monthlyAvailableDays === N - 1
      const mapBlocked = await p1.client.getVenuesMap({ month });
      expectStatus(mapBlocked, 200, 'T3-14 map after block');
      expect(findPinAvailableDays(mapBlocked.body, venueId)).toBe(
        baselineDays - 1,
      );

      // Verify Availability details reflect HOUSE_EVENT + title and MAINTENANCE
      const availBlocked = await p1.client.getVenueAvailability(
        venueId,
        date,
        date,
      );
      expectStatus(availBlocked, 200, 'T3-14 availability after block');
      const day = (availBlocked.body.days ?? []).find((d) => d.date === date);
      expect(day?.slots.MORNING.status).toBe('OCCUPIED');
      expect(day?.slots.MORNING.blockSource).toBe('HOUSE_EVENT');
      expect(String(day?.slots.MORNING.blockTitle ?? '')).toContain(
        '청주 시립교향악단',
      );
      expect(day?.slots.AFTERNOON.status).toBe('OCCUPIED');
      expect(day?.slots.AFTERNOON.blockSource).toBe('HOUSE_EVENT');
      expect(day?.slots.EVENING.status).toBe('OCCUPIED');
      expect(day?.slots.EVENING.blockSource).toBe('MAINTENANCE');

      // Planner booking on blocked MORNING slot rejected 409
      const blockedAttempt = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate: date,
        timeSlot: 'MORNING',
      });
      assertErrorEnvelope(
        blockedAttempt,
        409,
        'T3-14 booking on HOUSE_EVENT blocked slot',
      );

      // Re-open all 3 slots -> monthlyAvailableDays immediately restores to N
      for (const slot of ['MORNING', 'AFTERNOON', 'EVENING'] as const) {
        expectStatus(
          await partner1.client.updateVenueSchedule(venueId, {
            date,
            timeSlot: slot,
            blockType: 'OPEN',
          }),
          200,
          `T3-14 reopen ${slot}`,
        );
      }

      const mapRestored = await p1.client.getVenuesMap({ month });
      expectStatus(mapRestored, 200, 'T3-14 map after reopen');
      expect(findPinAvailableDays(mapRestored.body, venueId)).toBe(baselineDays);

      const availRestored = await p1.client.getVenueAvailability(
        venueId,
        date,
        date,
      );
      expectStatus(availRestored, 200, 'T3-14 availability after reopen');
      const restoredDay = (availRestored.body.days ?? []).find(
        (d) => d.date === date,
      );
      expect(restoredDay?.slots.MORNING.status).toBe('AVAILABLE');
      expect(restoredDay?.slots.AFTERNOON.status).toBe('AVAILABLE');
      expect(restoredDay?.slots.EVENING.status).toBe('AVAILABLE');
      targetDate = null; // already restored cleanly
    } finally {
      if (partnerClientRef && targetVenueId && targetDate) {
        for (const slot of ['MORNING', 'AFTERNOON', 'EVENING'] as const) {
          await partnerClientRef
            .updateVenueSchedule(targetVenueId, {
              date: targetDate,
              timeSlot: slot,
              blockType: 'OPEN',
            })
            .catch(() => undefined);
        }
      }
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-15: Partner schedule blocking guards: 409 on CONFIRMED booking + guard/warning on PENDING application', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, p2.client, partner1.client);

      const venue = await findCheongjuVenue(p1.client);
      const venueId = extractId(venue);
      const win = allocateWeekWindow('T3', 15);
      const slotDate = win.weekdays[0];

      // (a) Confirm Planner 1 booking on MORNING
      await driveBookingToConfirmed({
        plannerClient: p1.client,
        partnerClient: partner1.client,
        venueId,
        slotDate,
        timeSlot: 'MORNING',
        performanceTitle: `확정보호공연_${uniqueTag('t315')}`,
      });

      const blockConfirmed = await partner1.client.updateVenueSchedule(venueId, {
        date: slotDate,
        timeSlot: 'MORNING',
        blockType: 'HOUSE_EVENT',
        title: '확정슬롯덮어쓰기시도',
      });
      assertErrorEnvelope(
        blockConfirmed,
        409,
        'T3-15 blocking CONFIRMED slot must return 409',
      );

      // Verify MORNING remains CONFIRMED_BOOKING (not overwritten by HOUSE_EVENT)
      const availAfterA = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availAfterA, 200, 'T3-15 availability check A');
      const morningSlot = (availAfterA.body.days ?? []).find(
        (d) => d.date === slotDate,
      )?.slots.MORNING;
      expect(morningSlot?.status).toBe('OCCUPIED');
      expect(morningSlot?.blockSource).not.toBe('HOUSE_EVENT');

      // (b) Planner 2 submits PENDING (SUBMITTED) booking on EVENING
      const pendingRes = await submitCompleteBooking(p2.client, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
        performanceTitle: `대기보호공연_${uniqueTag('t315')}`,
      });
      expectStatus(pendingRes, 201, 'T3-15 submit PENDING EVENING');
      const pendingBookingId = extractId(pendingRes.body);

      const blockPending = await partner1.client.updateVenueSchedule(venueId, {
        date: slotDate,
        timeSlot: 'EVENING',
        blockType: 'HOUSE_EVENT',
        title: '대기슬롯자체기획시도',
      });

      // Must either reject 409 OR return 200 with explicit pending warning/count without silently deleting application
      expect([200, 409]).toContain(blockPending.status);
      if (blockPending.status === 200) {
        const bodyStr = JSON.stringify(blockPending.body);
        expect(
          /warning|pending|대기|queue/i.test(bodyStr),
          `Blocking a PENDING slot with 200 must surface explicit warning/pending count, got: ${bodyStr}`,
        ).toBe(true);
      }

      // Planner 2's booking record MUST still exist (never silently erased!)
      const p2Check = await p2.client.getBooking(pendingBookingId);
      expectStatus(p2Check, 200, 'T3-15 pending booking not silently erased');
      expect(extractList([p2Check.body]).length).toBe(1);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-16: Partner toggles venue allowLateNightWork restriction <-> Planner LATE_NIGHT_SETUP booking enforcement', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const partner1 = await loginAs('partner1');
      const admin = await loginAs('admin');
      clients.push(p1.client, partner1.client, admin.client);

      // Use a fresh approved test venue so we never disturb shared seeded venue flags
      const { venueId, venue } = await createApprovedTestVenue(
        partner1.client,
        admin.client,
        {
          nameKo: `심야토글공연장_${uniqueTag('t316')}`,
          restrictions: {
            allowLateNightWork: false,
            noiseRestriction: '22시 이후 작업 금지',
            allowFirePyro: false,
            allowConfetti: false,
            allowFoodBeverage: false,
            rentalPolicyText: '심야 대관 불가',
            paymentDeadlineBusinessDays: 3,
          },
        },
      );

      const win = allocateWeekWindow('T3', 16);
      const slotDate = win.weekdays[0];

      // Step 1: With allowLateNightWork = false -> availability reports false & booking fails 422
      const availOff = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availOff, 200, 'T3-16 availability with lateNight=false');
      expect(availOff.body.allowLateNightWork).toBe(false);

      const rejectedLateNight = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'LATE_NIGHT_SETUP',
        performanceTitle: `심야거부테스트_${uniqueTag('t316')}`,
      });
      assertErrorEnvelope(
        rejectedLateNight,
        [400, 422],
        'T3-16 LATE_NIGHT_SETUP rejected when allowLateNightWork=false',
      );

      // Step 2: Partner updates venue setting allowLateNightWork = true
      const currentRestrictions = (venue.restrictions ?? {}) as Record<
        string,
        unknown
      >;
      const updateRes = await partner1.client.updatePartnerVenue(venueId, {
        ...venue,
        allowLateNightWork: true,
        restrictions: {
          ...currentRestrictions,
          allowLateNightWork: true,
        },
      });
      expectStatus(updateRes, 200, 'T3-16 enable allowLateNightWork');

      const updatedVenue = extractVenue((await p1.client.getVenue(venueId)).body);
      const updatedRestrictions = (updatedVenue.restrictions ?? {}) as Record<
        string,
        unknown
      >;
      expect(
        Boolean(
          updatedVenue.allowLateNightWork ??
            updatedVenue.allow_late_night_work ??
            updatedRestrictions.allowLateNightWork,
        ),
      ).toBe(true);

      // Availability now reports allowLateNightWork = true & LATE_NIGHT_SETUP booking succeeds 201
      const availOn = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availOn, 200, 'T3-16 availability with lateNight=true');
      expect(availOn.body.allowLateNightWork).toBe(true);

      const allowedLateNight = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'LATE_NIGHT_SETUP',
        performanceTitle: `심야허용테스트_${uniqueTag('t316')}`,
      });
      expectStatus(
        allowedLateNight,
        201,
        'T3-16 LATE_NIGHT_SETUP allowed after toggle',
      );
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});

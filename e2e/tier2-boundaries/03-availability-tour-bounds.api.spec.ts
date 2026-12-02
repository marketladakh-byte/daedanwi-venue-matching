import { expect, test } from '@playwright/test';
import {
  assertErrorEnvelope,
  createAnonymousClient,
  expectStatus,
  extractId,
  extractList,
  findCheongjuVenue,
  findVenueByRegion,
  loginAs,
} from '../helpers/api';
import { allocateDate, uniqueTag } from '../helpers/slotAllocator';

test.describe('Tier 2 Boundaries — Availability Matrix & Tour Planner (F-07, F-08)', () => {
  test('T2-F07-01: GET /api/venues/:id/availability rejects inverted from > to range', async () => {
    const anon = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(anon);
      const venueId = extractId(cheongju);

      const res = await anon.getVenueAvailability(venueId, '2028-02-20', '2028-02-10');
      assertErrorEnvelope(res, [400, 422], 'T2-F07-01 inverted availability range');
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F07-02: GET /api/venues/:id/availability rejects malformed date string and invalid calendar date (Feb 30)', async () => {
    const anon = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(anon);
      const venueId = extractId(cheongju);

      const res = await anon.getVenueAvailability(venueId, '2028/02/01', '2028-02-30');
      assertErrorEnvelope(res, [400, 422], 'T2-F07-02 malformed/invalid calendar date');
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F07-03: GET /api/venues/:id/availability rejects excessive multi-year span (>366 days)', async () => {
    const anon = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(anon);
      const venueId = extractId(cheongju);

      const res = await anon.getVenueAvailability(venueId, '2028-01-01', '2030-12-31');
      assertErrorEnvelope(res, [400, 422], 'T2-F07-03 excessive date span');
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F07-04: GET /api/venues/nonexistent-venue/availability returns 404', async () => {
    const anon = await createAnonymousClient();
    try {
      const res = await anon.getVenueAvailability(
        'nonexistent-venue-999999',
        '2028-01-10',
        '2028-01-12',
      );
      assertErrorEnvelope(res, 404, 'T2-F07-04 missing venue availability');
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F07-05: EC-08 blocking atomic AFTERNOON marks FULL_DAY OCCUPIED while MORNING and EVENING remain AVAILABLE', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const anon = await createAnonymousClient();
    const slotDate = allocateDate('T2', 3, 'WEEKDAY');
    let venueId = '';

    try {
      const cheongju = await findCheongjuVenue(anon);
      venueId = extractId(cheongju);

      const blockRes = await partner1.updateVenueSchedule(venueId, {
        date: slotDate,
        timeSlot: 'AFTERNOON',
        blockType: 'HOUSE_EVENT',
        title: '오후 자체 기획 리허설',
      });
      expectStatus(blockRes, 200, 'T2-F07-05 block AFTERNOON');

      const availRes = await anon.getVenueAvailability(venueId, slotDate, slotDate);
      expectStatus(availRes, 200, 'T2-F07-05 get availability');
      const day = availRes.body.days.find((d) => d.date === slotDate);
      expect(day).toBeDefined();

      expect(day!.slots.AFTERNOON.status).toBe('OCCUPIED');
      expect(day!.slots.FULL_DAY.status).toBe('OCCUPIED');
      expect(day!.slots.MORNING.status).toBe('AVAILABLE');
      expect(day!.slots.EVENING.status).toBe('AVAILABLE');
    } finally {
      if (venueId) {
        await partner1.updateVenueSchedule(venueId, {
          date: slotDate,
          timeSlot: 'AFTERNOON',
          blockType: 'OPEN',
        });
      }
      await partner1.dispose();
      await anon.dispose();
    }
  });

  test('T2-F08-01: EC-14 Tour Planner /compare detects same-date overlapping stops across CAPITAL and YEONGNAM', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const conflictDate = allocateDate('T2', 4, 'WEEKDAY');
    let planId: string | null = null;

    try {
      const capitalVenue = await findVenueByRegion(planner1, 'CAPITAL');
      const yeongnamVenue = await findVenueByRegion(planner1, 'YEONGNAM');

      const createRes = await planner1.createTourPlan({
        title: `충돌검출투어_${uniqueTag('t2f0801')}`,
        description: '동일 일자 수도권/영남권 충돌 테스트',
      });
      expectStatus(createRes, [200, 201], 'T2-F08-01 create tour plan');
      planId = extractId(createRes.body);

      const s1 = await planner1.addTourStop(planId, {
        venueId: extractId(capitalVenue),
        slotDate: conflictDate,
        timeSlot: 'EVENING',
        notes: '수도권 야간',
      });
      expectStatus(s1, [200, 201], 'T2-F08-01 add stop 1');

      const s2 = await planner1.addTourStop(planId, {
        venueId: extractId(yeongnamVenue),
        slotDate: conflictDate,
        timeSlot: 'EVENING',
        notes: '영남권 야간',
      });
      expectStatus(s2, [200, 201], 'T2-F08-01 add stop 2');

      const compareRes = await planner1.compareTourPlan(planId);
      expectStatus(compareRes, 200, 'T2-F08-01 compare tour plan');
      expect(Array.isArray(compareRes.body.conflicts)).toBe(true);
      expect(compareRes.body.conflicts.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(compareRes.body.conflicts)).toContain(conflictDate);
    } finally {
      if (planId) {
        await planner1.deleteTourPlan(planId);
      }
      await planner1.dispose();
    }
  });

  test('T2-F08-02: EC-13 Tour Planner /compare flags stale stop in unavailableStops after slot turns OCCUPIED', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const staleDate = allocateDate('T2', 5, 'WEEKDAY');
    let planId: string | null = null;
    let cheongjuId = '';

    try {
      const cheongju = await findCheongjuVenue(planner1);
      cheongjuId = extractId(cheongju);

      const createRes = await planner1.createTourPlan({
        title: `스테일감지투어_${uniqueTag('t2f0802')}`,
      });
      expectStatus(createRes, [200, 201], 'T2-F08-02 create tour plan');
      planId = extractId(createRes.body);

      const stopRes = await planner1.addTourStop(planId, {
        venueId: cheongjuId,
        slotDate: staleDate,
        timeSlot: 'AFTERNOON',
        notes: '가용 상태 추가',
      });
      expectStatus(stopRes, [200, 201], 'T2-F08-02 add available stop');

      const blockRes = await partner1.updateVenueSchedule(cheongjuId, {
        date: staleDate,
        timeSlot: 'AFTERNOON',
        blockType: 'HOUSE_EVENT',
        title: '긴급 자체 공연 편성',
      });
      expectStatus(blockRes, 200, 'T2-F08-02 partner blocks slot');

      const compareRes = await planner1.compareTourPlan(planId);
      expectStatus(compareRes, 200, 'T2-F08-02 compare after block');
      expect(Array.isArray(compareRes.body.unavailableStops)).toBe(true);
      expect(compareRes.body.unavailableStops.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(compareRes.body.unavailableStops)).toContain(staleDate);
    } finally {
      if (cheongjuId) {
        await partner1.updateVenueSchedule(cheongjuId, {
          date: staleDate,
          timeSlot: 'AFTERNOON',
          blockType: 'OPEN',
        });
      }
      if (planId) {
        await planner1.deleteTourPlan(planId);
      }
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F08-03: adding duplicate (venueId, slotDate, timeSlot) stop rejects or deduplicates cleanly', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const dupDate = allocateDate('T2', 6, 'WEEKDAY');
    let planId: string | null = null;

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const cheongjuId = extractId(cheongju);

      const createRes = await planner1.createTourPlan({
        title: `중복스톱테스트_${uniqueTag('t2f0803')}`,
      });
      expectStatus(createRes, [200, 201], 'T2-F08-03 create plan');
      planId = extractId(createRes.body);

      const firstRes = await planner1.addTourStop(planId, {
        venueId: cheongjuId,
        slotDate: dupDate,
        timeSlot: 'MORNING',
      });
      expectStatus(firstRes, [200, 201], 'T2-F08-03 first stop');

      const secondRes = await planner1.addTourStop(planId, {
        venueId: cheongjuId,
        slotDate: dupDate,
        timeSlot: 'MORNING',
      });

      if ([400, 409, 422].includes(secondRes.status)) {
        assertErrorEnvelope(secondRes, [400, 409, 422], 'T2-F08-03 duplicate stop error');
      } else {
        expectStatus(secondRes, [200, 201], 'T2-F08-03 deduplicated stop');
        const getRes = await planner1.getTourPlan(planId);
        expectStatus(getRes, 200, 'T2-F08-03 get plan');
        const stops = extractList(getRes.body, 'stops');
        const matching = stops.filter(
          (s) =>
            String(s.venueId ?? s.venue_id) === cheongjuId &&
            String(s.slotDate ?? s.slot_date) === dupDate &&
            String(s.timeSlot ?? s.time_slot) === 'MORNING',
        );
        expect(matching.length).toBeLessThanOrEqual(1);
      }
    } finally {
      if (planId) {
        await planner1.deleteTourPlan(planId);
      }
      await planner1.dispose();
    }
  });

  test('T2-F08-04: Tour Planner rejects empty title and invalid stop payload', async () => {
    const { client: planner1 } = await loginAs('planner1');
    let planId: string | null = null;

    try {
      const emptyTitleRes = await planner1.createTourPlan({ title: '' });
      assertErrorEnvelope(emptyTitleRes, [400, 422], 'T2-F08-04 empty tour plan title');

      const validRes = await planner1.createTourPlan({
        title: `유효스톱검증_${uniqueTag('t2f0804')}`,
      });
      expectStatus(validRes, [200, 201], 'T2-F08-04 create valid plan');
      planId = extractId(validRes.body);

      const badStopRes = await planner1.addTourStop(planId, {
        venueId: 'nonexistent-venue-bad',
        slotDate: 'not-a-date',
        timeSlot: 'INVALID_SLOT',
      });
      assertErrorEnvelope(badStopRes, [400, 404, 422], 'T2-F08-04 invalid stop payload');
    } finally {
      if (planId) {
        await planner1.deleteTourPlan(planId);
      }
      await planner1.dispose();
    }
  });

  test('T2-F08-05: EC-18 cross-tenant planner2 receives 403 on all 5 tour plan operations owned by planner1', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const slotDate = allocateDate('T2', 7, 'WEEKDAY');
    let planId: string | null = null;

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const cheongjuId = extractId(cheongju);

      const createRes = await planner1.createTourPlan({
        title: `비공개투어플랜_${uniqueTag('t2f0805')}`,
      });
      expectStatus(createRes, [200, 201], 'T2-F08-05 create planner1 tour plan');
      planId = extractId(createRes.body);

      const getRes = await planner2.getTourPlan(planId);
      assertErrorEnvelope(getRes, 403, 'T2-F08-05 IDOR GET tour plan');

      const patchRes = await planner2.updateTourPlan(planId, { title: 'Hacked' });
      assertErrorEnvelope(patchRes, 403, 'T2-F08-05 IDOR PATCH tour plan');

      const addStopRes = await planner2.addTourStop(planId, {
        venueId: cheongjuId,
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      assertErrorEnvelope(addStopRes, 403, 'T2-F08-05 IDOR POST tour stop');

      const compareRes = await planner2.compareTourPlan(planId);
      assertErrorEnvelope(compareRes, 403, 'T2-F08-05 IDOR GET compare');

      const delRes = await planner2.deleteTourPlan(planId);
      assertErrorEnvelope(delRes, 403, 'T2-F08-05 IDOR DELETE tour plan');
    } finally {
      if (planId) {
        await planner1.deleteTourPlan(planId);
      }
      await planner1.dispose();
      await planner2.dispose();
    }
  });
});

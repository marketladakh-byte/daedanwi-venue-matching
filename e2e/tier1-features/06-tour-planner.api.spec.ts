import { expect, test } from '@playwright/test';
import {
  expectStatus,
  extractId,
  extractList,
  extractVenue,
  findCheongjuVenue,
  findVenueByRegion,
  loginAs,
} from '../helpers/api';
import { allocateDate, uniqueTag } from '../helpers/slotAllocator';

function getWeekdayRate(venue: Record<string, unknown>, slot: string): number {
  const rates = (venue.baseRates ?? venue.base_rates ?? []) as Array<
    Record<string, unknown>
  >;
  const match = rates.find(
    (r) =>
      String(r.dayType ?? r.day_type ?? '') === 'WEEKDAY' &&
      String(r.timeSlot ?? r.time_slot ?? '') === slot,
  );
  return Number(match?.priceKrw ?? match?.price_krw ?? 0);
}

test.describe('Tier 1 — F-08 Multi-Region Tour Planner Template', () => {
  test('T1-F08-01: Create, list, fetch, and PATCH-update a tour plan persistently', async () => {
    const planner = await loginAs('planner1');
    let planId: string | null = null;
    try {
      const title = `전국투어계획_${uniqueTag('t1-f08-01')}`;
      const createRes = await planner.client.createTourPlan({
        title,
        description: '초기 수도권-충청-영남 투어 초안',
      });
      expectStatus(createRes, [200, 201], 'T1-F08-01:createTourPlan');
      planId = extractId(createRes.body);

      const listRes = await planner.client.listTourPlans();
      expectStatus(listRes, 200, 'T1-F08-01:listTourPlans');
      const plans = extractList(listRes.body, 'plans', 'tourPlans', 'items');
      expect(plans.some((p) => extractId(p) === planId)).toBe(true);

      const getRes = await planner.client.getTourPlan(planId);
      expectStatus(getRes, 200, 'T1-F08-01:getTourPlan');
      const plan = (getRes.body.plan ?? getRes.body) as Record<string, unknown>;
      expect(plan.title).toBe(title);

      const updatedTitle = `${title}_수정완료`;
      const updatedDesc = '최종 확정된 3개 권역 투어 일정';
      const patchRes = await planner.client.updateTourPlan(planId, {
        title: updatedTitle,
        description: updatedDesc,
      });
      expectStatus(patchRes, 200, 'T1-F08-01:updateTourPlan');

      const verifyRes = await planner.client.getTourPlan(planId);
      expectStatus(verifyRes, 200, 'T1-F08-01:verifyUpdated');
      const updatedPlan = (verifyRes.body.plan ?? verifyRes.body) as Record<
        string,
        unknown
      >;
      expect(updatedPlan.title).toBe(updatedTitle);
      expect(updatedPlan.description).toBe(updatedDesc);
    } finally {
      if (planId) {
        await planner.client.deleteTourPlan(planId).catch(() => undefined);
      }
      await planner.client.dispose();
    }
  });

  test('T1-F08-02: Adding 3 sequential stops across CAPITAL, CHUNGCHEONG, and YEONGNAM persists exact stop fields', async () => {
    const planner = await loginAs('planner1');
    let planId: string | null = null;
    try {
      const capVenue = await findVenueByRegion(planner.client, 'CAPITAL');
      const chungVenue = await findCheongjuVenue(planner.client);
      const yeongVenue = await findVenueByRegion(planner.client, 'YEONGNAM');

      const createRes = await planner.client.createTourPlan({
        title: `3권역투어_${uniqueTag('t1-f08-02')}`,
      });
      expectStatus(createRes, [200, 201], 'T1-F08-02:create');
      planId = extractId(createRes.body);

      const stopSpecs = [
        {
          venueId: extractId(capVenue),
          slotDate: allocateDate('T1', 4, 'WEEKDAY'),
          timeSlot: 'EVENING' as const,
          notes: '수도권 개막 공연',
        },
        {
          venueId: extractId(chungVenue),
          slotDate: allocateDate('T1', 5, 'WEEKDAY'),
          timeSlot: 'AFTERNOON' as const,
          notes: '충청권 청주 공연',
        },
        {
          venueId: extractId(yeongVenue),
          slotDate: allocateDate('T1', 6, 'WEEKDAY'),
          timeSlot: 'EVENING' as const,
          notes: '영남권 피날레',
        },
      ];

      for (const spec of stopSpecs) {
        const addRes = await planner.client.addTourStop(planId, spec);
        expectStatus(addRes, [200, 201], `T1-F08-02:addStop(${spec.slotDate})`);
      }

      const getRes = await planner.client.getTourPlan(planId);
      expectStatus(getRes, 200, 'T1-F08-02:getPlan');
      const planBody = (getRes.body.plan ?? getRes.body) as Record<string, unknown>;
      const stops = extractList(
        planBody.stops ? planBody : getRes.body,
        'stops',
      );
      expect(stops.length).toBe(3);

      for (const spec of stopSpecs) {
        const match = stops.find(
          (s) =>
            String(s.venueId ?? s.venue_id) === spec.venueId &&
            String(s.slotDate ?? s.slot_date) === spec.slotDate &&
            String(s.timeSlot ?? s.time_slot) === spec.timeSlot,
        );
        expect(match, `Missing stop for ${spec.slotDate}`).toBeDefined();
        expect(String(match?.notes ?? '')).toBe(spec.notes);
      }
    } finally {
      if (planId) {
        await planner.client.deleteTourPlan(planId).catch(() => undefined);
      }
      await planner.client.dispose();
    }
  });

  test('T1-F08-03: GET /api/tour-plans/:id/compare returns 3 venues, 0 conflicts, 0 unavailableStops, and exact estimatedTotalKrw', async () => {
    const planner = await loginAs('planner1');
    let planId: string | null = null;
    try {
      const cap = await findVenueByRegion(planner.client, 'CAPITAL');
      const chung = await findCheongjuVenue(planner.client);
      const yeong = await findVenueByRegion(planner.client, 'YEONGNAM');

      const [capDet, chungDet, yeongDet] = await Promise.all([
        planner.client.getVenue(extractId(cap)),
        planner.client.getVenue(extractId(chung)),
        planner.client.getVenue(extractId(yeong)),
      ]);
      const expectedSum =
        getWeekdayRate(extractVenue(capDet.body), 'EVENING') +
        getWeekdayRate(extractVenue(chungDet.body), 'AFTERNOON') +
        getWeekdayRate(extractVenue(yeongDet.body), 'EVENING');
      expect(expectedSum).toBeGreaterThan(0);

      const createRes = await planner.client.createTourPlan({
        title: `비교투어_${uniqueTag('t1-f08-03')}`,
      });
      expectStatus(createRes, [200, 201], 'T1-F08-03:create');
      planId = extractId(createRes.body);

      expectStatus(
        await planner.client.addTourStop(planId, {
          venueId: extractId(cap),
          slotDate: allocateDate('T1', 7, 'WEEKDAY'),
          timeSlot: 'EVENING',
        }),
        [200, 201],
        'T1-F08-03:stop1',
      );
      expectStatus(
        await planner.client.addTourStop(planId, {
          venueId: extractId(chung),
          slotDate: allocateDate('T1', 8, 'WEEKDAY'),
          timeSlot: 'AFTERNOON',
        }),
        [200, 201],
        'T1-F08-03:stop2',
      );
      expectStatus(
        await planner.client.addTourStop(planId, {
          venueId: extractId(yeong),
          slotDate: allocateDate('T1', 9, 'WEEKDAY'),
          timeSlot: 'EVENING',
        }),
        [200, 201],
        'T1-F08-03:stop3',
      );

      const cmpRes = await planner.client.compareTourPlan(planId);
      expectStatus(cmpRes, 200, 'T1-F08-03:compare');

      expect(cmpRes.body.plan).toBeDefined();
      expect(cmpRes.body.venues.length).toBe(3);
      expect(cmpRes.body.stops.length).toBe(3);
      expect(cmpRes.body.dates.length).toBeGreaterThanOrEqual(3);
      expect(cmpRes.body.grid).toBeDefined();
      expect(cmpRes.body.conflicts.length).toBe(0);
      expect(cmpRes.body.unavailableStops.length).toBe(0);
      expect(Number(cmpRes.body.estimatedTotalKrw)).toBe(expectedSum);
    } finally {
      if (planId) {
        await planner.client.deleteTourPlan(planId).catch(() => undefined);
      }
      await planner.client.dispose();
    }
  });

  test('T1-F08-04: Removing 1 of 3 tour stops reduces compare stops to 2 and lowers estimatedTotalKrw by removed rate', async () => {
    const planner = await loginAs('planner1');
    let planId: string | null = null;
    try {
      const cap = await findVenueByRegion(planner.client, 'CAPITAL');
      const chung = await findCheongjuVenue(planner.client);
      const yeong = await findVenueByRegion(planner.client, 'YEONGNAM');

      const yeongDetail = await planner.client.getVenue(extractId(yeong));
      const removedRate = getWeekdayRate(
        extractVenue(yeongDetail.body),
        'EVENING',
      );
      expect(removedRate).toBeGreaterThan(0);

      const createRes = await planner.client.createTourPlan({
        title: `스탑삭제_${uniqueTag('t1-f08-04')}`,
      });
      expectStatus(createRes, [200, 201], 'T1-F08-04:create');
      planId = extractId(createRes.body);

      expectStatus(
        await planner.client.addTourStop(planId, {
          venueId: extractId(cap),
          slotDate: allocateDate('T1', 10, 'WEEKDAY'),
          timeSlot: 'MORNING',
        }),
        [200, 201],
        'T1-F08-04:stop1',
      );
      expectStatus(
        await planner.client.addTourStop(planId, {
          venueId: extractId(chung),
          slotDate: allocateDate('T1', 11, 'WEEKDAY'),
          timeSlot: 'AFTERNOON',
        }),
        [200, 201],
        'T1-F08-04:stop2',
      );
      const stop3Res = await planner.client.addTourStop(planId, {
        venueId: extractId(yeong),
        slotDate: allocateDate('T1', 12, 'WEEKDAY'),
        timeSlot: 'EVENING',
      });
      expectStatus(stop3Res, [200, 201], 'T1-F08-04:stop3');
      const stop3Id = extractId(stop3Res.body);

      const beforeCmp = await planner.client.compareTourPlan(planId);
      expectStatus(beforeCmp, 200, 'T1-F08-04:beforeCompare');
      const beforeTotal = Number(beforeCmp.body.estimatedTotalKrw);

      const delRes = await planner.client.removeTourStop(planId, stop3Id);
      expectStatus(delRes, 200, 'T1-F08-04:removeStop');

      const afterCmp = await planner.client.compareTourPlan(planId);
      expectStatus(afterCmp, 200, 'T1-F08-04:afterCompare');
      expect(afterCmp.body.stops.length).toBe(2);
      expect(Number(afterCmp.body.estimatedTotalKrw)).toBe(
        beforeTotal - removedRate,
      );
    } finally {
      if (planId) {
        await planner.client.deleteTourPlan(planId).catch(() => undefined);
      }
      await planner.client.dispose();
    }
  });

  test('T1-F08-05: Deleting a tour plan returns 200, removes it from list, and causes GET /:id to return 404', async () => {
    const planner = await loginAs('planner1');
    try {
      const createRes = await planner.client.createTourPlan({
        title: `삭제테스트_${uniqueTag('t1-f08-05')}`,
      });
      expectStatus(createRes, [200, 201], 'T1-F08-05:create');
      const planId = extractId(createRes.body);

      const delRes = await planner.client.deleteTourPlan(planId);
      expectStatus(delRes, 200, 'T1-F08-05:delete');

      const getRes = await planner.client.getTourPlan(planId);
      expectStatus(getRes, 404, 'T1-F08-05:getDeleted');

      const listRes = await planner.client.listTourPlans();
      expectStatus(listRes, 200, 'T1-F08-05:list');
      const plans = extractList(listRes.body, 'plans', 'tourPlans', 'items');
      expect(plans.some((p) => extractId(p) === planId)).toBe(false);
    } finally {
      await planner.client.dispose();
    }
  });
});

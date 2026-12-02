import { expect, test } from '@playwright/test';
import {
  ApiClient,
  driveBookingToConfirmed,
  expectStatus,
  extractId,
  findVenueByRegion,
  findVenuesByPartner,
  loginAs,
} from '../helpers/api';
import { TEST_IDS } from '../helpers/constants';
import { allocateWeekWindow, uniqueTag } from '../helpers/slotAllocator';
import {
  assertNoPageHorizontalOverflow,
  loginViaDemoButton,
  navigateTo,
} from '../helpers/ui';

test.describe('Tier 4 Workload T4-04 (AC-04) — Multi-Region 3-City Tour Planner, Conflicts & Stale-Slot Alerts', () => {
  test('T4-04: 3-region Tour Plan comparison grid, date-overlap conflict banner resolution & live stale-slot alert', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    let createdPlanId: string | null = null;
    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const partner2 = await loginAs('partner2');
      clients.push(p1.client, p2.client, partner2.client);

      // Resolve 3 distinct macro-region venues: CAPITAL (A), CHUNGCHEONG (B), and Partner 2's YEONGNAM (C)
      const venueA = await findVenueByRegion(p1.client, 'CAPITAL');
      const venueB = await findVenueByRegion(p1.client, 'CHUNGCHEONG');
      const p2Venues = await findVenuesByPartner(partner2.client);
      const venueC =
        p2Venues.find(
          (v) => String(v.regionCode ?? v.region_code) === 'YEONGNAM',
        ) ?? p2Venues[0];
      expect(venueC, 'Partner 2 must own at least one venue').toBeDefined();

      const venueAId = extractId(venueA);
      const venueBId = extractId(venueB);
      const venueCId = extractId(venueC);
      const venueAName = String(venueA.nameKo ?? venueA.name_ko ?? '');
      const venueBName = String(venueB.nameKo ?? venueB.name_ko ?? '');
      const venueCName = String(venueC.nameKo ?? venueC.name_ko ?? '');

      const win = allocateWeekWindow('T4', 4);
      const day0 = win.weekdays[0];
      const day1 = win.weekdays[1];
      const day2 = win.weekdays[2];
      const planTitle = `전국 3대 권역 가을 투어_${uniqueTag('t404')}`;

      // Create Tour Plan with intentional conflict (Venue A & Venue B both on day0) + Venue C on day2
      const planRes = await p1.client.createTourPlan({
        title: planTitle,
        description: '수도권·충청권·영남권 3도시 투어 일정 비교',
      });
      expectStatus(planRes, [200, 201], 'T4-04 createTourPlan');
      const planId = extractId(planRes.body);
      createdPlanId = planId;

      expectStatus(
        await p1.client.addTourStop(planId, {
          venueId: venueAId,
          slotDate: day0,
          timeSlot: 'EVENING',
        }),
        [200, 201],
        'T4-04 stop A day0',
      );
      const stopBRes = await p1.client.addTourStop(planId, {
        venueId: venueBId,
        slotDate: day0,
        timeSlot: 'EVENING',
      });
      expectStatus(stopBRes, [200, 201], 'T4-04 stop B conflicting day0');
      const stopBId = extractId(stopBRes.body);

      expectStatus(
        await p1.client.addTourStop(planId, {
          venueId: venueCId,
          slotDate: day2,
          timeSlot: 'EVENING',
        }),
        [200, 201],
        'T4-04 stop C day2',
      );

      // Planner 1 opens Tour Planner UI and selects the created plan
      await loginViaDemoButton(page, 'planner1');
      await navigateTo(page, 'tour-planner');
      await expect(page.getByTestId(TEST_IDS.tourPlanList)).toBeVisible();

      const planItem = page.getByText(planTitle).first();
      await expect(planItem).toBeVisible();
      await planItem.click();

      // Assert comparison grid renders all 3 venues and conflict banner flags overlapping day0
      const grid = page.getByTestId(TEST_IDS.tourComparisonGrid);
      await expect(grid).toBeVisible();
      await expect(grid).toContainText(venueAName);
      await expect(grid).toContainText(venueBName);
      await expect(grid).toContainText(venueCName);
      await expect(page.getByTestId(TEST_IDS.tourConflictBanner)).toBeVisible();

      // Resolve overlap by shifting Venue B from day0 -> day1
      expectStatus(
        await p1.client.removeTourStop(planId, stopBId),
        [200, 204],
        'T4-04 remove conflicting stop B',
      );
      expectStatus(
        await p1.client.addTourStop(planId, {
          venueId: venueBId,
          slotDate: day1,
          timeSlot: 'EVENING',
        }),
        [200, 201],
        'T4-04 re-add stop B on day1',
      );

      await page.reload();
      await page.getByText(planTitle).first().click();
      await expect(page.getByTestId(TEST_IDS.tourComparisonGrid)).toBeVisible();
      await expect(page.getByTestId(TEST_IDS.tourConflictBanner)).toHaveCount(0);

      // Competing Planner 2 confirms Venue C on day2 EVENING -> becomes OCCUPIED
      await driveBookingToConfirmed({
        plannerClient: p2.client,
        partnerClient: partner2.client,
        venueId: venueCId,
        slotDate: day2,
        timeSlot: 'EVENING',
        performanceTitle: `경쟁투어선점_${uniqueTag('t404')}`,
      });

      // Reload Tour Planner UI -> tour-stale-alert MUST appear highlighting Venue C stop as unavailable
      await page.reload();
      await page.getByText(planTitle).first().click();
      const staleAlert = page.getByTestId(TEST_IDS.tourStaleAlert);
      await expect(staleAlert).toBeVisible();

      // Cross-check API compare endpoint matches UI exactly
      const apiCompare = await p1.client.compareTourPlan(planId);
      expectStatus(apiCompare, 200, 'T4-04 final API compare');
      expect(apiCompare.body.conflicts).toHaveLength(0);
      expect(apiCompare.body.unavailableStops.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(apiCompare.body.unavailableStops)).toContain(day2);
      await assertNoPageHorizontalOverflow(page);
    } finally {
      if (createdPlanId && clients[0]) {
        await clients[0].deleteTourPlan(createdPlanId).catch(() => undefined);
      }
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});

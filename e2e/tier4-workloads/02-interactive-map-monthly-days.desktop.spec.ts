import { expect, test } from '@playwright/test';
import {
  ApiClient,
  driveBookingToConfirmed,
  expectStatus,
  extractId,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { REGION_CODES, TEST_IDS } from '../helpers/constants';
import {
  allocateCurrentMonthOpenDay,
  uniqueTag,
} from '../helpers/slotAllocator';
import {
  assertNoPageHorizontalOverflow,
  selectMapRegion,
} from '../helpers/ui';

test.describe('Tier 4 Workload T4-02 (AC-02) — Interactive Korea Map & Live Monthly Available Days', () => {
  test('T4-02: Interactive 5-region Korea map drilldown & live 당월 대관 가능 일수 decrement after FULL_DAY confirmation', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      const p1 = await loginAs('planner1');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, partner1.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const cheongjuId = extractId(cheongju);

      // Pick open day in current month (preferredOffset: 4 — disjoint from T3-14 offset 0 & T3-19 offset 2)
      const { month, date } = await allocateCurrentMonthOpenDay(
        p1.client,
        cheongjuId,
        { preferredOffset: 4, requireAllCoreSlotsOpen: true },
      );

      // 1. Open Explore page & assert korea-region-map + all 5 clickable macro-regions are visible
      await page.goto('/explore');
      await expect(page.getByTestId(TEST_IDS.koreaRegionMap)).toBeVisible();
      for (const code of REGION_CODES) {
        await expect(page.getByTestId(TEST_IDS.mapRegion(code))).toBeVisible();
      }

      // 2. Click CHUNGCHEONG on map & compare map-pin count with API ground truth
      const mapBeforeRes = await p1.client.getVenuesMap({
        region: 'CHUNGCHEONG',
        month,
      });
      expectStatus(mapBeforeRes, 200, 'T4-02 map baseline');
      const pinBeforeData = (mapBeforeRes.body.pins ?? []).find(
        (p) => extractId(p) === cheongjuId,
      );
      expect(pinBeforeData).toBeDefined();
      const baselineDays = Number(
        pinBeforeData!.monthlyAvailableDays ??
          pinBeforeData!.monthly_available_days,
      );
      expect(baselineDays).toBeGreaterThanOrEqual(1);

      await selectMapRegion(page, 'CHUNGCHEONG');
      const pinEl = page.getByTestId(TEST_IDS.mapPin(cheongjuId));
      await expect(pinEl).toBeVisible();
      await expect(pinEl).toContainText(String(baselineDays));

      // 3. Confirm a FULL_DAY booking on date D via Planner 1 + Partner 1
      await driveBookingToConfirmed({
        plannerClient: p1.client,
        partnerClient: partner1.client,
        venueId: cheongjuId,
        slotDate: date,
        timeSlot: 'FULL_DAY',
        method: 'CARD',
        paymentType: 'DEPOSIT',
        performanceTitle: `지도차감검증공연_${uniqueTag('t402')}`,
      });

      // 4. Reload Explore page, re-select CHUNGCHEONG, and verify 당월 대관 가능 일수 decremented by exactly 1
      const mapAfterRes = await p1.client.getVenuesMap({
        region: 'CHUNGCHEONG',
        month,
      });
      expectStatus(mapAfterRes, 200, 'T4-02 map after FULL_DAY');
      const pinAfterData = (mapAfterRes.body.pins ?? []).find(
        (p) => extractId(p) === cheongjuId,
      );
      expect(pinAfterData).toBeDefined();
      const updatedDays = Number(
        pinAfterData!.monthlyAvailableDays ??
          pinAfterData!.monthly_available_days,
      );
      expect(updatedDays).toBe(baselineDays - 1);

      await page.reload();
      await selectMapRegion(page, 'CHUNGCHEONG');
      await expect(pinEl).toBeVisible();
      await expect(pinEl).toContainText(String(baselineDays - 1));
      await assertNoPageHorizontalOverflow(page);
      expect(pageErrors).toEqual([]);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});

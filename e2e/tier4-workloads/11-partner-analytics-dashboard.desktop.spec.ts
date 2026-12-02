import { expect, test } from '@playwright/test';
import {
  ApiClient,
  createApprovedTestVenue,
  driveBookingToConfirmed,
  expectStatus,
  extractId,
  extractList,
  extractVenue,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { allocateWeekWindow, uniqueTag } from '../helpers/slotAllocator';
import {
  assertNoPageHorizontalOverflow,
  loginViaDemoButton,
  navigateTo,
} from '../helpers/ui';

test.describe('Tier 4 Workload T4-11 (AC-12) — Partner Analytics Dashboard (Occupancy, Anonymized Peer Views & Revenue)', () => {
  test('T4-11: Live occupancy %, anonymized peer views, revenue split UI rendering & EC-16 zero-data safety', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      const p1 = await loginAs('planner1');
      const partner1 = await loginAs('partner1');
      const admin = await loginAs('admin');
      clients.push(p1.client, partner1.client, admin.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const venueId = extractId(cheongju);
      const venueDetail = extractVenue(
        (await p1.client.getVenue(venueId)).body,
      );
      const ancFees = (venueDetail.ancillaryFees ??
        venueDetail.ancillary_fees ??
        []) as Array<Record<string, unknown>>;
      const ancillaryItems =
        ancFees.length > 0
          ? [{ feeId: extractId(ancFees[0]), quantity: 1 }]
          : undefined;

      // Capture names of other approved Chungcheong peer venues to assert zero competitor name leakage
      const peersRes = await p1.client.getVenues({
        region: 'CHUNGCHEONG',
        limit: 50,
      });
      expectStatus(peersRes, 200, 'T4-11 peer venue list');
      const peerNames = extractList<Record<string, unknown>>(
        peersRes.body,
        'items',
      )
        .filter((v) => extractId(v) !== venueId)
        .map((v) => String(v.nameKo ?? v.name_ko ?? ''))
        .filter((n) => n.length > 0);

      // Isolated 7-day window (21 core slots)
      const win = allocateWeekWindow('T4', 11);

      // 1. Trigger 4 detail views, 1 confirmed external booking (with ancillary), and 1 HOUSE_EVENT
      for (let i = 0; i < 4; i += 1) {
        expectStatus(
          await p1.client.getVenue(venueId),
          200,
          `T4-11 detail view #${i + 1}`,
        );
      }

      await driveBookingToConfirmed({
        plannerClient: p1.client,
        partnerClient: partner1.client,
        venueId,
        slotDate: win.weekdays[0],
        timeSlot: 'AFTERNOON',
        method: 'CARD',
        paymentType: 'FULL',
        ancillaryItems,
        performanceTitle: `파트너대시보드검증_${uniqueTag('t411')}`,
      });

      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date: win.weekdays[1],
          timeSlot: 'EVENING',
          blockType: 'HOUSE_EVENT',
          title: '자체정기음악회_T4_11',
        }),
        200,
        'T4-11 block HOUSE_EVENT',
      );

      // 2. Capture exact API analytics KPIs
      const analyticsRes = await partner1.client.getPartnerAnalytics({
        venueId,
        from: win.startDate,
        to: win.endDate,
      });
      expectStatus(analyticsRes, 200, 'T4-11 partner analytics');
      const { occupancy, peerViews, revenue } = analyticsRes.body;

      expect(occupancy.totalSlots).toBe(21);
      expect(occupancy.occupiedSlots).toBeGreaterThanOrEqual(2);
      expect(Number.isFinite(occupancy.totalPct)).toBe(true);
      expect(occupancy.externalRentalPct).toBeGreaterThan(0);
      expect(occupancy.houseEventPct).toBeGreaterThan(0);

      expect(revenue.baseFeeKrw).toBeGreaterThan(0);
      expect(revenue.vatKrw).toBeGreaterThan(0);
      expect(revenue.baseFeeKrw + revenue.ancillaryFeeKrw + revenue.vatKrw).toBe(
        revenue.totalKrw,
      );

      // Peer views must never leak competitor names
      const peerJson = JSON.stringify(peerViews);
      for (const peerName of peerNames) {
        expect(peerJson).not.toContain(peerName);
      }

      // 3. Partner 1 opens browser Partner Portal analytics section & verifies clean rendering
      await loginViaDemoButton(page, 'partner1');
      await navigateTo(page, 'partner');

      const analyticsTab = page
        .getByRole('tab', { name: /통계|대시보드|정산|분석/i })
        .or(page.getByRole('button', { name: /통계|대시보드|정산|분석/i }))
        .first();
      if (await analyticsTab.isVisible().catch(() => false)) {
        await analyticsTab.click();
      }

      await expect(page.getByText(/가동률|점유율|조회수|매출|정산/).first()).toBeVisible();
      const bodyText = await page.locator('body').innerText();
      expect(bodyText, 'Dashboard must never display NaN').not.toMatch(/\bNaN\b/);
      expect(bodyText, 'Dashboard must never display Infinity').not.toMatch(
        /\bInfinity\b/,
      );
      for (const peerName of peerNames) {
        // Peer chart must not label competitor venues directly
        expect(peerJson).not.toContain(peerName);
      }
      await assertNoPageHorizontalOverflow(page);

      // 4. EC-16 zero-data / safe zero-denominator verification on a fresh approved venue
      const { venueId: freshVenueId } = await createApprovedTestVenue(
        partner1.client,
        admin.client,
        {
          nameKo: `무실적안전검증홀_${uniqueTag('t411')}`,
          regionCode: 'GANGWON_JEJU',
          sido: '강원특별자치도',
          sigungu: '춘천시',
        },
      );
      const zeroAnalytics = await partner1.client.getPartnerAnalytics({
        venueId: freshVenueId,
        from: '2029-12-01',
        to: '2029-12-07',
      });
      expectStatus(zeroAnalytics, 200, 'T4-11 zero-data partner analytics');
      expect(zeroAnalytics.body.occupancy.totalPct).toBe(0);
      expect(zeroAnalytics.body.occupancy.externalRentalPct).toBe(0);
      expect(zeroAnalytics.body.occupancy.houseEventPct).toBe(0);
      expect(zeroAnalytics.body.revenue.totalKrw).toBe(0);

      expect(pageErrors).toEqual([]);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});

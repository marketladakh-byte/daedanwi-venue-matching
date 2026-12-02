import { expect, test } from '@playwright/test';
import {
  ApiClient,
  createAnonymousClient,
  expectStatus,
  extractId,
  extractList,
  extractVenue,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import {
  CHEONGJU_VENUE_NAME,
  REGION_CODES,
  SEAT_TIERS,
  TEST_IDS,
} from '../helpers/constants';
import { assertNoPageHorizontalOverflow } from '../helpers/ui';

function sumDailyViews(rows: Array<Record<string, unknown>>): number {
  return rows.reduce((sum, row) => {
    const n = Number(row.views ?? row.viewCount ?? row.count ?? 0);
    return sum + (Number.isFinite(n) ? n : 0);
  }, 0);
}

test.describe('Tier 4 Workload T4-01 (AC-01) — Nationwide Discovery & Appendix 1 Venue Specs', () => {
  test('T4-01: Nationwide 5-region multi-condition filter -> Cheongju Arts Center Appendix 1 details & view counter increment', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      const anon = await createAnonymousClient();
      const partner1 = await loginAs('partner1');
      clients.push(anon, partner1.client);

      // 1. Verify all 5 macro-regions & nationwide seeded venues spanning all 5 regions and 3 seat tiers
      const regionsRes = await anon.getRegions();
      expectStatus(regionsRes, 200, 'T4-01 getRegions');
      const regionCodesFound = new Set(
        (regionsRes.body.regions ?? []).map((r) => String(r.code ?? '')),
      );
      for (const code of REGION_CODES) {
        expect(regionCodesFound.has(code), `Region ${code} must be seeded`).toBe(
          true,
        );
      }

      const allVenuesRes = await anon.getVenues({ limit: 100 });
      expectStatus(allVenuesRes, 200, 'T4-01 getVenues nationwide');
      const allVenues = extractList<Record<string, unknown>>(
        allVenuesRes.body,
        'items',
      );
      expect(allVenues.length).toBeGreaterThanOrEqual(5);

      const seededRegions = new Set(
        allVenues.map((v) => String(v.regionCode ?? v.region_code ?? '')),
      );
      for (const code of REGION_CODES) {
        expect(
          seededRegions.has(code),
          `Seeded venues must cover macro-region ${code}`,
        ).toBe(true);
      }
      const seededTiers = new Set(
        allVenues.map((v) => String(v.seatTier ?? v.seat_tier ?? '')),
      );
      for (const tier of SEAT_TIERS) {
        expect(
          seededTiers.has(tier),
          `Seeded venues must cover seat tier ${tier}`,
        ).toBe(true);
      }

      const cheongju = await findCheongjuVenue(anon);
      const cheongjuId = extractId(cheongju);

      // 2. Record baseline view count for Cheongju Arts Center via Partner 1 analytics
      const baselineAnalytics = await partner1.client.getPartnerAnalytics({
        venueId: cheongjuId,
      });
      expectStatus(baselineAnalytics, 200, 'T4-01 baseline partner analytics');
      const baselineViews = sumDailyViews(
        baselineAnalytics.body.peerViews.venueDaily,
      );

      // 3. Open Explore page in Desktop browser & apply combined filters:
      //    region=CHUNGCHEONG, sigungu=청주시, seatTier=LARGE
      await page.goto('/explore');
      await assertNoPageHorizontalOverflow(page);

      const regionFilter = page.getByTestId(TEST_IDS.filterRegion);
      await expect(regionFilter).toBeVisible();
      const regionTag = await regionFilter.evaluate((el) =>
        el.tagName.toLowerCase(),
      );
      if (regionTag === 'select') {
        await regionFilter.selectOption('CHUNGCHEONG');
      } else {
        await regionFilter.click();
        await page
          .getByRole('option', { name: /충청/i })
          .or(page.getByText(/충청권/))
          .first()
          .click();
      }

      const sigunguFilter = page.getByTestId(TEST_IDS.filterSigungu);
      await expect(sigunguFilter).toBeVisible();
      const sigunguTag = await sigunguFilter.evaluate((el) =>
        el.tagName.toLowerCase(),
      );
      if (sigunguTag === 'select') {
        const optionMatch = sigunguFilter.locator('option', { hasText: '청주' }).first();
        if ((await optionMatch.count()) > 0) {
          const val = await optionMatch.getAttribute('value');
          if (val !== null) {
            await sigunguFilter.selectOption(val);
          }
        }
      } else {
        await sigunguFilter.fill('청주시');
      }

      const seatFilter = page.getByTestId(TEST_IDS.filterSeatTier);
      await expect(seatFilter).toBeVisible();
      const seatTag = await seatFilter.evaluate((el) =>
        el.tagName.toLowerCase(),
      );
      if (seatTag === 'select') {
        await seatFilter.selectOption('LARGE');
      } else {
        await seatFilter.click();
        await page
          .getByRole('button', { name: /대극장|LARGE/i })
          .or(page.getByText(/대극장/))
          .first()
          .click();
      }

      // 4. Verify Cheongju Arts Center card is visible & matches filtered set
      const cheongjuCard = page.getByTestId(TEST_IDS.venueCard(cheongjuId));
      await expect(cheongjuCard).toBeVisible();
      await expect(cheongjuCard).toContainText(CHEONGJU_VENUE_NAME);

      // Verify filtered API matches zero mismatched venues
      const filteredApiRes = await anon.getVenues({
        region: 'CHUNGCHEONG',
        sigungu: '청주시',
        seatTier: 'LARGE',
      });
      expectStatus(filteredApiRes, 200, 'T4-01 filtered API venues');
      const filteredItems = extractList<Record<string, unknown>>(
        filteredApiRes.body,
        'items',
      );
      expect(filteredItems.length).toBeGreaterThanOrEqual(1);
      for (const item of filteredItems) {
        expect(String(item.regionCode ?? item.region_code)).toBe('CHUNGCHEONG');
        expect(String(item.seatTier ?? item.seat_tier)).toBe('LARGE');
      }

      // 5. Click card -> Venue Detail page displays full Appendix 1 fields
      await cheongjuCard.click();
      await expect(page.getByText(CHEONGJU_VENUE_NAME).first()).toBeVisible();
      await expect(page.getByText(/1,493|1493/).first()).toBeVisible();
      await expect(page.getByText(/980/).first()).toBeVisible();
      await expect(page.getByText(/513/).first()).toBeVisible();
      await expect(page.getByText(/16/).first()).toBeVisible();
      await expect(page.getByText(/18/).first()).toBeVisible();
      await expect(page.getByText(/22/).first()).toBeVisible();
      await expect(
        page.getByText(/단가|대관료|평일|주말|부대시설/i).first(),
      ).toBeVisible();
      await expect(
        page.getByText(/장비|음향|조명|무대/i).first(),
      ).toBeVisible();
      await assertNoPageHorizontalOverflow(page);

      // 6. Equipment PDF check (if registered on seeded venue, must stream valid %PDF-)
      const detailRes = await anon.getVenue(cheongjuId);
      expectStatus(detailRes, 200, 'T4-01 getVenue detail');
      const venueObj = extractVenue(detailRes.body);
      const pdfRes = await anon.getVenueEquipmentPdf(cheongjuId);
      if (venueObj.equipmentPdfPath || venueObj.equipment_pdf_path || pdfRes.status === 200) {
        expectStatus(pdfRes, 200, 'T4-01 equipment PDF');
        expect(pdfRes.buffer?.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      } else {
        expect(pdfRes.status).toBe(404);
      }

      // 7. Re-query Partner 1 analytics -> venueDaily view count incremented by >= 1
      const afterAnalytics = await partner1.client.getPartnerAnalytics({
        venueId: cheongjuId,
      });
      expectStatus(afterAnalytics, 200, 'T4-01 post-view partner analytics');
      const afterViews = sumDailyViews(afterAnalytics.body.peerViews.venueDaily);
      expect(afterViews).toBeGreaterThanOrEqual(baselineViews + 1);
      expect(pageErrors).toEqual([]);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});

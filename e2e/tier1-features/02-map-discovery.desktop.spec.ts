import { expect, test } from '@playwright/test';
import {
  createAnonymousClient,
  expectStatus,
  extractId,
  findCheongjuVenue,
  findVenueByRegion,
} from '../helpers/api';
import {
  CHEONGJU_VENUE_NAME,
  CORE_ATOMIC_SLOTS,
  REGION_CODES,
  TEST_IDS,
} from '../helpers/constants';
import { selectMapRegion } from '../helpers/ui';

test.describe('Tier 1 — F-03 Interactive Korea Map & Monthly Available Days Pins', () => {
  test('T1-F03-01: GET /api/venues/map returns 5 regionSummary entries and valid Korean coordinate pins', async () => {
    const client = await createAnonymousClient();
    try {
      const res = await client.getVenuesMap();
      expectStatus(res, 200, 'T1-F03-01:getVenuesMap');

      expect(String(res.body.month ?? '')).toMatch(/^\d{4}-\d{2}$/);
      const regionSummary = res.body.regionSummary ?? [];
      const pins = res.body.pins ?? [];

      expect(regionSummary.length).toBe(5);
      const summaryCodes = new Set(regionSummary.map((r) => String(r.code ?? '')));
      let sumCounts = 0;
      for (const code of REGION_CODES) {
        expect(summaryCodes.has(code), `regionSummary missing ${code}`).toBe(true);
        const entry = regionSummary.find((r) => String(r.code ?? '') === code)!;
        const venueCount = Number(entry.venueCount ?? entry.venue_count ?? 0);
        const totalAvail = Number(
          entry.totalAvailableDays ?? entry.total_available_days ?? 0,
        );
        expect(venueCount).toBeGreaterThan(0);
        expect(totalAvail).toBeGreaterThanOrEqual(0);
        sumCounts += venueCount;
      }

      expect(pins.length).toBe(sumCounts);

      for (const pin of pins) {
        const lat = Number(pin.lat ?? pin.latitude);
        const lng = Number(pin.lng ?? pin.longitude);
        const monthlyDays = Number(
          pin.monthlyAvailableDays ?? pin.monthly_available_days,
        );
        const minBaseFee = Number(pin.minBaseFeeKrw ?? pin.min_base_fee_krw);

        expect(lat).toBeGreaterThanOrEqual(33);
        expect(lat).toBeLessThanOrEqual(39);
        expect(lng).toBeGreaterThanOrEqual(124);
        expect(lng).toBeLessThanOrEqual(132);
        expect(monthlyDays).toBeGreaterThanOrEqual(0);
        expect(minBaseFee).toBeGreaterThan(0);
      }
    } finally {
      await client.dispose();
    }
  });

  test('T1-F03-02: Map pin monthlyAvailableDays for 청주예술의전당 strictly matches /availability AVAILABLE core-slot days (A-03)', async () => {
    const client = await createAnonymousClient();
    try {
      const targetMonth = '2027-09';
      const cheongju = await findCheongjuVenue(client);
      const cheongjuId = extractId(cheongju);

      const mapRes = await client.getVenuesMap({
        region: 'CHUNGCHEONG',
        month: targetMonth,
      });
      expectStatus(mapRes, 200, 'T1-F03-02:getVenuesMap');

      const pins = mapRes.body.pins ?? [];
      expect(pins.length).toBeGreaterThanOrEqual(1);
      for (const p of pins) {
        expect(String(p.regionCode ?? p.region_code)).toBe('CHUNGCHEONG');
      }

      const cheongjuPin = pins.find((p) => String(p.id) === cheongjuId);
      expect(cheongjuPin).toBeDefined();
      const reportedDays = Number(
        cheongjuPin?.monthlyAvailableDays ?? cheongjuPin?.monthly_available_days,
      );

      const availRes = await client.getVenueAvailability(
        cheongjuId,
        `${targetMonth}-01`,
        `${targetMonth}-30`,
      );
      expectStatus(availRes, 200, 'T1-F03-02:availability');

      const days = availRes.body.days ?? [];
      expect(days.length).toBe(30);
      const computedAvailableDays = days.filter((day) =>
        CORE_ATOMIC_SLOTS.some((slot) => day.slots?.[slot]?.status === 'AVAILABLE'),
      ).length;

      expect(reportedDays).toBe(computedAvailableDays);
    } finally {
      await client.dispose();
    }
  });

  test('T1-F03-03: Bounding-box query around Seoul returns only pins inside bbox and excludes southern regions', async () => {
    const client = await createAnonymousClient();
    try {
      const bbox = { neLat: 37.75, neLng: 127.3, swLat: 37.4, swLng: 126.7 };
      const res = await client.getVenuesMap(bbox);
      expectStatus(res, 200, 'T1-F03-03:bboxMap');

      const pins = res.body.pins ?? [];
      expect(pins.length).toBeGreaterThanOrEqual(1);

      for (const pin of pins) {
        const lat = Number(pin.lat ?? pin.latitude);
        const lng = Number(pin.lng ?? pin.longitude);
        expect(lat).toBeGreaterThanOrEqual(bbox.swLat);
        expect(lat).toBeLessThanOrEqual(bbox.neLat);
        expect(lng).toBeGreaterThanOrEqual(bbox.swLng);
        expect(lng).toBeLessThanOrEqual(bbox.neLng);
        expect(['YEONGNAM', 'HONAM', 'GANGWON_JEJU']).not.toContain(
          String(pin.regionCode ?? pin.region_code ?? ''),
        );
      }
    } finally {
      await client.dispose();
    }
  });

  test('T1-F03-04: Desktop Explore map renders all 5 macro-regions and clicking CHUNGCHEONG filters venue cards', async ({
    page,
  }) => {
    const client = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(client);
      const cheongjuId = extractId(cheongju);
      const yeongnamVenue = await findVenueByRegion(client, 'YEONGNAM');
      const yeongnamId = extractId(yeongnamVenue);

      await page.goto('/');
      await expect(page.getByTestId(TEST_IDS.koreaRegionMap)).toBeVisible();
      for (const code of REGION_CODES) {
        await expect(page.getByTestId(TEST_IDS.mapRegion(code))).toBeVisible();
      }

      await selectMapRegion(page, 'CHUNGCHEONG');

      await expect(page.getByTestId(TEST_IDS.venueCard(cheongjuId))).toBeVisible();
      await expect(page.getByTestId(TEST_IDS.venueCard(yeongnamId))).toHaveCount(0);
    } finally {
      await client.dispose();
    }
  });

  test('T1-F03-05: Clicking 청주예술의전당 map pin displays venue preview with monthlyAvailableDays matching API', async ({
    page,
  }) => {
    const client = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(client);
      const cheongjuId = extractId(cheongju);

      const mapRes = await client.getVenuesMap({ region: 'CHUNGCHEONG' });
      expectStatus(mapRes, 200, 'T1-F03-05:apiMap');
      const pinData = (mapRes.body.pins ?? []).find(
        (p) => String(p.id) === cheongjuId,
      );
      expect(pinData).toBeDefined();
      const expectedDays = Number(
        pinData?.monthlyAvailableDays ?? pinData?.monthly_available_days,
      );

      await page.goto('/');
      await selectMapRegion(page, 'CHUNGCHEONG');

      const pinEl = page.getByTestId(TEST_IDS.mapPin(cheongjuId));
      await expect(pinEl).toBeVisible();
      await pinEl.click();

      const bodyText = await page.locator('body').innerText();
      expect(bodyText).toContain('청주예술의전당');
      expect(bodyText).toContain(String(expectedDays));
      expect(CHEONGJU_VENUE_NAME).toContain('청주예술의전당');
    } finally {
      await client.dispose();
    }
  });
});

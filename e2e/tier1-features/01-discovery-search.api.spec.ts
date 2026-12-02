import { expect, test } from '@playwright/test';
import {
  createAnonymousClient,
  expectStatus,
  extractId,
  extractList,
} from '../helpers/api';
import {
  CHEONGJU_VENUE_NAME,
  CORE_ATOMIC_SLOTS,
  REGION_CODES,
  REGION_NAMES_KO,
} from '../helpers/constants';
import { allocateWeekWindow } from '../helpers/slotAllocator';

function getVenueRegion(v: Record<string, unknown>): string {
  return String(v.regionCode ?? v.region_code ?? '');
}

function getVenueTotalSeats(v: Record<string, unknown>): number {
  return Number(v.totalSeats ?? v.total_seats ?? 0);
}

function getVenueSeatTier(v: Record<string, unknown>): string {
  return String(v.seatTier ?? v.seat_tier ?? '');
}

function getVenueNameKo(v: Record<string, unknown>): string {
  return String(v.nameKo ?? v.name_ko ?? '');
}

function getVenueApprovalStatus(v: Record<string, unknown>): string {
  return String(v.approvalStatus ?? v.approval_status ?? 'APPROVED');
}

test.describe('Tier 1 — F-01 Macro-Region Filter & F-02 Multi-Condition Search', () => {
  test('T1-F01-01: GET /api/regions returns all 5 macro-regions with Korean names and all 17 Korean sido entries', async () => {
    const client = await createAnonymousClient();
    try {
      const res = await client.getRegions();
      expectStatus(res, 200, 'T1-F01-01:getRegions');

      const regions = extractList(res.body, 'regions');
      expect(regions.length).toBeGreaterThanOrEqual(5);

      const byCode = new Map<string, Record<string, unknown>>();
      for (const r of regions) {
        const code = String(r.code ?? '');
        byCode.set(code, r);
      }

      const sidoSet = new Set<string>();
      for (const code of REGION_CODES) {
        const region = byCode.get(code);
        expect(region, `Missing macro-region ${code}`).toBeDefined();
        const nameKo = String(region?.nameKo ?? region?.name_ko ?? '');
        expect(nameKo).toBe(REGION_NAMES_KO[code]);

        const subRegions = (region?.subRegions ?? region?.sub_regions ?? []) as Array<
          Record<string, unknown> | string
        >;
        expect(Array.isArray(subRegions)).toBe(true);
        expect(subRegions.length).toBeGreaterThan(0);

        for (const sub of subRegions) {
          if (typeof sub === 'string') {
            sidoSet.add(sub);
          } else if (sub && typeof sub === 'object') {
            const sido = String(sub.sido ?? sub.nameKo ?? sub.name_ko ?? sub.name ?? '');
            if (sido) sidoSet.add(sido);
          }
        }
      }

      expect(sidoSet.size).toBeGreaterThanOrEqual(17);
    } finally {
      await client.dispose();
    }
  });

  test('T1-F01-02: GET /api/venues?region=CAPITAL returns only approved CAPITAL venues', async () => {
    const client = await createAnonymousClient();
    try {
      const res = await client.getVenues({ region: 'CAPITAL', limit: 100 });
      expectStatus(res, 200, 'T1-F01-02:getVenues(CAPITAL)');

      const items = extractList(res.body, 'items');
      const total = Number(res.body.total ?? items.length);
      expect(items.length).toBeGreaterThanOrEqual(1);
      expect(total).toBeGreaterThanOrEqual(items.length);

      for (const venue of items) {
        expect(getVenueRegion(venue)).toBe('CAPITAL');
        expect(getVenueApprovalStatus(venue)).toBe('APPROVED');
      }
    } finally {
      await client.dispose();
    }
  });

  test('T1-F01-03: GET /api/venues?region=CHUNGCHEONG includes 청주예술의전당 대공연장 and only CHUNGCHEONG venues', async () => {
    const client = await createAnonymousClient();
    try {
      const res = await client.getVenues({ region: 'CHUNGCHEONG', limit: 100 });
      expectStatus(res, 200, 'T1-F01-03:getVenues(CHUNGCHEONG)');

      const items = extractList(res.body, 'items');
      expect(items.length).toBeGreaterThanOrEqual(1);

      const names = items.map(getVenueNameKo);
      expect(names.some((n) => n.includes(CHEONGJU_VENUE_NAME))).toBe(true);

      for (const venue of items) {
        expect(getVenueRegion(venue)).toBe('CHUNGCHEONG');
      }
    } finally {
      await client.dispose();
    }
  });

  test('T1-F01-04: HONAM, YEONGNAM, and GANGWON_JEJU filters return non-empty, strictly disjoint venue sets', async () => {
    const client = await createAnonymousClient();
    try {
      const zones = ['HONAM', 'YEONGNAM', 'GANGWON_JEJU'] as const;
      const idSets: Record<string, Set<string>> = {};

      for (const zone of zones) {
        const res = await client.getVenues({ region: zone, limit: 100 });
        expectStatus(res, 200, `T1-F01-04:getVenues(${zone})`);
        const items = extractList(res.body, 'items');
        expect(items.length).toBeGreaterThanOrEqual(1);

        const ids = new Set<string>();
        for (const venue of items) {
          expect(getVenueRegion(venue)).toBe(zone);
          ids.add(extractId(venue));
        }
        idSets[zone] = ids;
      }

      for (let i = 0; i < zones.length; i += 1) {
        for (let j = i + 1; j < zones.length; j += 1) {
          const setA = idSets[zones[i]];
          const setB = idSets[zones[j]];
          for (const id of setA) {
            expect(
              setB.has(id),
              `Venue ${id} leaked across ${zones[i]} and ${zones[j]}`,
            ).toBe(false);
          }
        }
      }
    } finally {
      await client.dispose();
    }
  });

  test('T1-F01-05: Sum of venue totals across all 5 macro-regions equals unfiltered total (>= 15 seeded venues)', async () => {
    const client = await createAnonymousClient();
    try {
      const allRes = await client.getVenues({ limit: 100 });
      expectStatus(allRes, 200, 'T1-F01-05:all');
      const allTotal = Number(allRes.body.total ?? extractList(allRes.body, 'items').length);
      expect(allTotal).toBeGreaterThanOrEqual(15);

      let regionSum = 0;
      for (const zone of REGION_CODES) {
        const zRes = await client.getVenues({ region: zone, limit: 100 });
        expectStatus(zRes, 200, `T1-F01-05:${zone}`);
        const zTotal = Number(zRes.body.total ?? extractList(zRes.body, 'items').length);
        expect(zTotal).toBeGreaterThanOrEqual(1);
        regionSum += zTotal;
      }

      expect(regionSum).toBe(allTotal);
    } finally {
      await client.dispose();
    }
  });

  test('T1-F02-01: Combined filter region=CHUNGCHEONG&sigungu=청주시&seatTier=LARGE matches 청주예술의전당 대공연장', async () => {
    const client = await createAnonymousClient();
    try {
      const res = await client.getVenues({
        region: 'CHUNGCHEONG',
        sigungu: '청주시',
        seatTier: 'LARGE',
        limit: 50,
      });
      expectStatus(res, 200, 'T1-F02-01:combinedFilter');

      const items = extractList(res.body, 'items');
      expect(items.length).toBeGreaterThanOrEqual(1);
      expect(items.some((v) => getVenueNameKo(v).includes(CHEONGJU_VENUE_NAME))).toBe(
        true,
      );

      for (const venue of items) {
        expect(getVenueRegion(venue)).toBe('CHUNGCHEONG');
        const subText = `${venue.sigungu ?? ''} ${venue.subRegion ?? ''} ${venue.roadAddress ?? ''}`;
        expect(subText).toContain('청주');
        expect(getVenueSeatTier(venue)).toBe('LARGE');
        expect(getVenueTotalSeats(venue)).toBeGreaterThanOrEqual(1000);
      }
    } finally {
      await client.dispose();
    }
  });

  test('T1-F02-02: Seat tier filters SMALL (<300), MEDIUM (300-999), LARGE (>=1000), and multi-select SMALL,LARGE', async () => {
    const client = await createAnonymousClient();
    try {
      const smallRes = await client.getVenues({ seatTier: 'SMALL', limit: 100 });
      expectStatus(smallRes, 200, 'T1-F02-02:SMALL');
      const smallItems = extractList(smallRes.body, 'items');
      const smallTotal = Number(smallRes.body.total ?? smallItems.length);
      for (const v of smallItems) {
        expect(getVenueSeatTier(v)).toBe('SMALL');
        expect(getVenueTotalSeats(v)).toBeLessThan(300);
      }

      const medRes = await client.getVenues({ seatTier: 'MEDIUM', limit: 100 });
      expectStatus(medRes, 200, 'T1-F02-02:MEDIUM');
      const medItems = extractList(medRes.body, 'items');
      for (const v of medItems) {
        expect(getVenueSeatTier(v)).toBe('MEDIUM');
        expect(getVenueTotalSeats(v)).toBeGreaterThanOrEqual(300);
        expect(getVenueTotalSeats(v)).toBeLessThanOrEqual(999);
      }

      const largeRes = await client.getVenues({ seatTier: 'LARGE', limit: 100 });
      expectStatus(largeRes, 200, 'T1-F02-02:LARGE');
      const largeItems = extractList(largeRes.body, 'items');
      const largeTotal = Number(largeRes.body.total ?? largeItems.length);
      expect(largeItems.length).toBeGreaterThanOrEqual(1);
      for (const v of largeItems) {
        expect(getVenueSeatTier(v)).toBe('LARGE');
        expect(getVenueTotalSeats(v)).toBeGreaterThanOrEqual(1000);
      }

      const multiRes = await client.getVenues({
        seatTier: 'SMALL,LARGE',
        limit: 100,
      });
      expectStatus(multiRes, 200, 'T1-F02-02:SMALL,LARGE');
      const multiItems = extractList(multiRes.body, 'items');
      const multiTotal = Number(multiRes.body.total ?? multiItems.length);
      expect(multiTotal).toBe(smallTotal + largeTotal);
      for (const v of multiItems) {
        expect(['SMALL', 'LARGE']).toContain(getVenueSeatTier(v));
        expect(getVenueSeatTier(v)).not.toBe('MEDIUM');
      }
    } finally {
      await client.dispose();
    }
  });

  test('T1-F02-03: Filtering by sido AND venueType enforces logical AND across both dimensions', async () => {
    const client = await createAnonymousClient();
    try {
      const seedRes = await client.getVenues({ region: 'CAPITAL', limit: 50 });
      expectStatus(seedRes, 200, 'T1-F02-03:discoverSeed');
      const seedItems = extractList(seedRes.body, 'items');
      const target =
        seedItems.find(
          (v) =>
            String(v.sido ?? '').includes('서울') &&
            Boolean(v.venueType ?? v.venue_type),
        ) ?? seedItems[0];
      expect(target).toBeDefined();

      const sido = String(target.sido ?? '서울특별시');
      const venueType = String(target.venueType ?? target.venue_type ?? '');
      expect(venueType.length).toBeGreaterThan(0);

      const res = await client.getVenues({ sido, venueType, limit: 100 });
      expectStatus(res, 200, 'T1-F02-03:filtered');
      const items = extractList(res.body, 'items');
      expect(items.length).toBeGreaterThanOrEqual(1);

      for (const v of items) {
        const vSido = String(v.sido ?? v.subRegion ?? v.roadAddress ?? '');
        expect(vSido).toContain(sido.slice(0, 2));
        expect(String(v.venueType ?? v.venue_type ?? '')).toBe(venueType);
      }
    } finally {
      await client.dispose();
    }
  });

  test('T1-F02-04: Keyword search q=청주예술의전당 returns matching venue(s) containing keyword token', async () => {
    const client = await createAnonymousClient();
    try {
      const res = await client.getVenues({ q: '청주예술의전당', limit: 50 });
      expectStatus(res, 200, 'T1-F02-04:keyword');
      const items = extractList(res.body, 'items');
      expect(items.length).toBeGreaterThanOrEqual(1);
      expect(items.some((v) => getVenueNameKo(v).includes(CHEONGJU_VENUE_NAME))).toBe(
        true,
      );

      for (const v of items) {
        const haystack = [
          v.nameKo,
          v.name_ko,
          v.nameEn,
          v.name_en,
          v.roadAddress,
          v.road_address,
          v.sido,
          v.sigungu,
          v.subRegion,
        ]
          .filter(Boolean)
          .join(' ');
        expect(haystack).toContain('청주');
      }
    } finally {
      await client.dispose();
    }
  });

  test('T1-F02-05: Date range filter dateFrom..dateTo returns venues with >= 1 AVAILABLE core slot in that window', async () => {
    const client = await createAnonymousClient();
    try {
      const win = allocateWeekWindow('T1', 0);
      const dateFrom = win.dates[0];
      const dateTo = win.dates[2];

      const res = await client.getVenues({ dateFrom, dateTo, limit: 20 });
      expectStatus(res, 200, 'T1-F02-05:dateRange');
      const items = extractList(res.body, 'items');
      expect(items.length).toBeGreaterThanOrEqual(1);

      const firstId = extractId(items[0]);
      const availRes = await client.getVenueAvailability(firstId, dateFrom, dateTo);
      expectStatus(availRes, 200, 'T1-F02-05:availability');

      const days = availRes.body.days ?? [];
      expect(days.length).toBe(3);

      const hasAvailableCoreSlot = days.some((day) =>
        CORE_ATOMIC_SLOTS.some((slot) => day.slots?.[slot]?.status === 'AVAILABLE'),
      );
      expect(hasAvailableCoreSlot).toBe(true);
    } finally {
      await client.dispose();
    }
  });

  test('T1-F02-06: Pagination page=1&limit=5 and page=2&limit=5 return disjoint slices with identical total', async () => {
    const client = await createAnonymousClient();
    try {
      const p1 = await client.getVenues({ page: 1, limit: 5 });
      expectStatus(p1, 200, 'T1-F02-06:page1');
      const items1 = extractList(p1.body, 'items');
      expect(items1.length).toBe(5);
      expect(Number(p1.body.page)).toBe(1);
      expect(Number(p1.body.limit)).toBe(5);

      const p2 = await client.getVenues({ page: 2, limit: 5 });
      expectStatus(p2, 200, 'T1-F02-06:page2');
      const items2 = extractList(p2.body, 'items');
      expect(items2.length).toBeGreaterThanOrEqual(1);
      expect(Number(p2.body.page)).toBe(2);
      expect(Number(p2.body.limit)).toBe(5);
      expect(Number(p2.body.total)).toBe(Number(p1.body.total));

      const ids1 = new Set(items1.map(extractId));
      for (const item of items2) {
        expect(ids1.has(extractId(item))).toBe(false);
      }
    } finally {
      await client.dispose();
    }
  });
});

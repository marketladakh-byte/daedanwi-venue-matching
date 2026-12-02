import { expect, test } from '@playwright/test';
import {
  assertErrorEnvelope,
  createAnonymousClient,
  createApprovedTestVenue,
  expectStatus,
  extractId,
  extractList,
  loginAs,
} from '../helpers/api';
import { buildAppendix1VenuePayload } from '../helpers/fixtures';
import { allocateWeekWindow, uniqueTag } from '../helpers/slotAllocator';

test.describe('Tier 2 Boundaries — Discovery, Search & Interactive Map (F-01, F-02, F-03)', () => {
  test('T2-F01-01: GET /api/venues rejects invalid macro-region code with 400/422 error envelope', async () => {
    const anon = await createAnonymousClient();
    try {
      const res = await anon.getVenues({ region: 'INVALID_ZONE' });
      const err = assertErrorEnvelope(res, [400, 422], 'T2-F01-01 invalid region');
      expect(err.error.message || err.error.code).toBeTruthy();
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F01-02: GET /api/venues rejects SQL injection payload in region filter cleanly', async () => {
    const anon = await createAnonymousClient();
    try {
      const res = await anon.getVenues({ region: "CAPITAL' OR '1'='1" });
      assertErrorEnvelope(res, [400, 422], 'T2-F01-02 SQLi region filter');
      expect(res.rawText).not.toMatch(/SQLITE_ERROR|syntax error/i);
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F01-03: GET /api/venues handles empty and lowercase region query safely without 500', async () => {
    const anon = await createAnonymousClient();
    try {
      const emptyRes = await anon.getVenues({ region: '' });
      expect([200, 400, 422]).toContain(emptyRes.status);
      if (emptyRes.status === 200) {
        const items = extractList(emptyRes.body, 'items');
        expect(Array.isArray(items)).toBe(true);
      } else {
        assertErrorEnvelope(emptyRes, [400, 422], 'T2-F01-03 empty region');
      }

      const lowerRes = await anon.getVenues({ region: 'capital' });
      expect([200, 400, 422]).toContain(lowerRes.status);
      if (lowerRes.status === 200) {
        const items = extractList(lowerRes.body, 'items');
        for (const item of items) {
          expect(String(item.regionCode ?? item.region_code)).toBe('CAPITAL');
        }
      } else {
        assertErrorEnvelope(lowerRes, [400, 422], 'T2-F01-03 lowercase region');
      }
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F01-04: GET /api/venues returns empty list for a valid custom macro-region with 0 venues', async () => {
    const { client: admin } = await loginAs('admin');
    const anon = await createAnonymousClient();
    const zoneCode = `EMPTY_ZONE_${Date.now().toString(36).toUpperCase()}`;
    let regionId: string | null = null;
    try {
      const createRes = await admin.createAdminRegion({
        code: zoneCode,
        nameKo: `테스트빈권역_${zoneCode}`,
        nameEn: `Empty Zone ${zoneCode}`,
        displayOrder: 99,
      });
      expectStatus(createRes, [200, 201], 'T2-F01-04 create empty region');
      regionId = extractId(createRes.body);

      const searchRes = await anon.getVenues({ region: zoneCode });
      expectStatus(searchRes, 200, 'T2-F01-04 search empty region');
      const items = extractList(searchRes.body, 'items');
      expect(items).toHaveLength(0);
      expect(Number(searchRes.body.total ?? 0)).toBe(0);
    } finally {
      if (regionId) {
        await admin.deleteAdminRegion(regionId);
      }
      await admin.dispose();
      await anon.dispose();
    }
  });

  test('T2-F01-05: EC-19 unapproved PENDING partner venue is excluded from public macro-region search', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const anon = await createAnonymousClient();
    try {
      const uniqueName = `미승인수도권홀_${uniqueTag('t2f0105')}`;
      const createRes = await partner1.createPartnerVenue(
        buildAppendix1VenuePayload({
          nameKo: uniqueName,
          regionCode: 'CAPITAL',
          sido: '서울특별시',
          sigungu: '강남구',
          roadAddress: '서울특별시 강남구 테헤란로 123',
          latitude: 37.5012,
          longitude: 127.0396,
        }),
      );
      expectStatus(createRes, [200, 201], 'T2-F01-05 create pending venue');
      const pendingVenueId = extractId(createRes.body);

      const searchRes = await anon.getVenues({ region: 'CAPITAL', limit: 100 });
      expectStatus(searchRes, 200, 'T2-F01-05 public CAPITAL search');
      const items = extractList(searchRes.body, 'items');
      const ids = items.map((v) => extractId(v));
      expect(ids).not.toContain(pendingVenueId);

      const qRes = await anon.getVenues({ q: uniqueName });
      expectStatus(qRes, 200, 'T2-F01-05 public keyword search');
      expect(extractList(qRes.body, 'items')).toHaveLength(0);
    } finally {
      await partner1.dispose();
      await anon.dispose();
    }
  });

  test('T2-F02-01: GET /api/venues rejects invalid seatTier enum with 400/422 error envelope', async () => {
    const anon = await createAnonymousClient();
    try {
      const res = await anon.getVenues({ seatTier: 'MEGA_STADIUM' });
      const err = assertErrorEnvelope(res, [400, 422], 'T2-F02-01 invalid seatTier');
      expect(err.error.message || err.error.code).toBeTruthy();
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F02-02: GET /api/venues rejects invalid venueType enum with 400/422 error envelope', async () => {
    const anon = await createAnonymousClient();
    try {
      const res = await anon.getVenues({ venueType: 'NON_EXISTENT_TYPE' });
      const err = assertErrorEnvelope(res, [400, 422], 'T2-F02-02 invalid venueType');
      expect(err.error.message || err.error.code).toBeTruthy();
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F02-03: GET /api/venues rejects inverted dateFrom > dateTo availability filter', async () => {
    const anon = await createAnonymousClient();
    const win = allocateWeekWindow('T2', 0);
    try {
      const res = await anon.getVenues({
        dateFrom: win.endDate,
        dateTo: win.startDate,
      });
      assertErrorEnvelope(res, [400, 422], 'T2-F02-03 inverted dateFrom/dateTo');
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F02-04: A-02 exact seat tier cutoffs (299=SMALL, 300/999=MEDIUM, 1000=LARGE) partition search results', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: admin } = await loginAs('admin');
    const anon = await createAnonymousClient();
    const createdIds: string[] = [];
    const tag = uniqueTag('t2f0204');

    try {
      const specs = [
        { seats: 299, breakdown: { '1F': 299 }, expectedTier: 'SMALL' },
        { seats: 300, breakdown: { '1F': 300 }, expectedTier: 'MEDIUM' },
        { seats: 999, breakdown: { '1F': 600, '2F': 399 }, expectedTier: 'MEDIUM' },
        { seats: 1000, breakdown: { '1F': 600, '2F': 400 }, expectedTier: 'LARGE' },
      ] as const;

      const idsBySeats = new Map<number, string>();
      for (const spec of specs) {
        const created = await createApprovedTestVenue(partner1, admin, {
          nameKo: `좌석경계_${tag}_${spec.seats}`,
          totalSeats: spec.seats,
          seatFloorBreakdown: spec.breakdown,
        });
        createdIds.push(created.venueId);
        idsBySeats.set(spec.seats, created.venueId);
      }

      const [smallRes, mediumRes, largeRes] = await Promise.all([
        anon.getVenues({ q: `좌석경계_${tag}`, seatTier: 'SMALL', limit: 50 }),
        anon.getVenues({ q: `좌석경계_${tag}`, seatTier: 'MEDIUM', limit: 50 }),
        anon.getVenues({ q: `좌석경계_${tag}`, seatTier: 'LARGE', limit: 50 }),
      ]);

      expectStatus(smallRes, 200, 'T2-F02-04 SMALL query');
      expectStatus(mediumRes, 200, 'T2-F02-04 MEDIUM query');
      expectStatus(largeRes, 200, 'T2-F02-04 LARGE query');

      const smallIds = extractList(smallRes.body, 'items').map((v) => extractId(v));
      const mediumIds = extractList(mediumRes.body, 'items').map((v) => extractId(v));
      const largeIds = extractList(largeRes.body, 'items').map((v) => extractId(v));

      const id299 = idsBySeats.get(299)!;
      const id300 = idsBySeats.get(300)!;
      const id999 = idsBySeats.get(999)!;
      const id1000 = idsBySeats.get(1000)!;

      expect(smallIds).toContain(id299);
      expect(smallIds).not.toContain(id300);
      expect(smallIds).not.toContain(id999);
      expect(smallIds).not.toContain(id1000);

      expect(mediumIds).toContain(id300);
      expect(mediumIds).toContain(id999);
      expect(mediumIds).not.toContain(id299);
      expect(mediumIds).not.toContain(id1000);

      expect(largeIds).toContain(id1000);
      expect(largeIds).not.toContain(id299);
      expect(largeIds).not.toContain(id300);
      expect(largeIds).not.toContain(id999);
    } finally {
      for (const vid of createdIds) {
        await admin.approveVenue(vid, {
          status: 'SUSPENDED',
          reason: 'T2-F02-04 cleanup',
        });
      }
      await partner1.dispose();
      await admin.dispose();
      await anon.dispose();
    }
  });

  test('T2-F02-05: GET /api/venues guards invalid page/limit bounds and returns empty set for unmatched Korean keyword', async () => {
    const anon = await createAnonymousClient();
    try {
      const badPageRes = await anon.getVenues({ page: 0, limit: -5 });
      expect([200, 400, 422]).toContain(badPageRes.status);
      if (badPageRes.status === 200) {
        expect(Number(badPageRes.body.page ?? 1)).toBeGreaterThanOrEqual(1);
        expect(Number(badPageRes.body.limit ?? 1)).toBeGreaterThanOrEqual(1);
      } else {
        assertErrorEnvelope(badPageRes, [400, 422], 'T2-F02-05 invalid page/limit');
      }

      const emptyQRes = await anon.getVenues({
        q: '존재하지않는공연장XYZ999',
      });
      expectStatus(emptyQRes, 200, 'T2-F02-05 unmatched keyword');
      expect(extractList(emptyQRes.body, 'items')).toHaveLength(0);
      expect(Number(emptyQRes.body.total ?? 0)).toBe(0);
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F03-01: GET /api/venues/map rejects invalid month formats (2028-13 and invalid)', async () => {
    const anon = await createAnonymousClient();
    try {
      const badMonth1 = await anon.getVenuesMap({ month: '2028-13' });
      assertErrorEnvelope(badMonth1, [400, 422], 'T2-F03-01 month=2028-13');

      const badMonth2 = await anon.getVenuesMap({ month: 'invalid' });
      assertErrorEnvelope(badMonth2, [400, 422], 'T2-F03-01 month=invalid');
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F03-02: GET /api/venues/map returns zero pins for out-of-Korea bounding box', async () => {
    const anon = await createAnonymousClient();
    try {
      const res = await anon.getVenuesMap({
        neLat: 10,
        neLng: 10,
        swLat: 0,
        swLng: 0,
      });
      expectStatus(res, 200, 'T2-F03-02 out-of-Korea bbox');
      const pins = extractList(res.body, 'pins');
      expect(pins).toHaveLength(0);
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F03-03: GET /api/venues/map handles inverted bounding box (swLat > neLat) safely', async () => {
    const anon = await createAnonymousClient();
    try {
      const res = await anon.getVenuesMap({
        neLat: 35,
        neLng: 127,
        swLat: 38,
        swLng: 129,
      });
      expect([200, 400, 422]).toContain(res.status);
      if (res.status === 200) {
        const pins = extractList(res.body, 'pins');
        expect(pins).toHaveLength(0);
      } else {
        assertErrorEnvelope(res, [400, 422], 'T2-F03-03 inverted bbox');
      }
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F03-04: GET /api/venues/map rejects unknown region and invalid seatTier enums', async () => {
    const anon = await createAnonymousClient();
    try {
      const badRegion = await anon.getVenuesMap({ region: 'UNKNOWN' });
      assertErrorEnvelope(badRegion, [400, 422], 'T2-F03-04 unknown map region');

      const badSeatTier = await anon.getVenuesMap({ seatTier: 'HUGE' });
      assertErrorEnvelope(badSeatTier, [400, 422], 'T2-F03-04 invalid map seatTier');
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F03-05: EC-19 unapproved PENDING venue is excluded from map pins and regionSummary counts', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const anon = await createAnonymousClient();
    try {
      const beforeRes = await anon.getVenuesMap({ region: 'CHUNGCHEONG' });
      expectStatus(beforeRes, 200, 'T2-F03-05 baseline map');
      const beforeSummary = extractList(beforeRes.body, 'regionSummary').find(
        (r) => String(r.code ?? r.regionCode) === 'CHUNGCHEONG',
      );
      const beforeCount = Number(
        beforeSummary?.venueCount ?? beforeSummary?.venue_count ?? 0,
      );

      const createRes = await partner1.createPartnerVenue(
        buildAppendix1VenuePayload({
          nameKo: `미승인지도핀_${uniqueTag('t2f0305')}`,
          regionCode: 'CHUNGCHEONG',
        }),
      );
      expectStatus(createRes, [200, 201], 'T2-F03-05 create pending venue');
      const pendingId = extractId(createRes.body);

      const afterRes = await anon.getVenuesMap({ region: 'CHUNGCHEONG' });
      expectStatus(afterRes, 200, 'T2-F03-05 post-create map');
      const afterPins = extractList(afterRes.body, 'pins');
      const pinIds = afterPins.map((p) => extractId(p));
      expect(pinIds).not.toContain(pendingId);

      const afterSummary = extractList(afterRes.body, 'regionSummary').find(
        (r) => String(r.code ?? r.regionCode) === 'CHUNGCHEONG',
      );
      const afterCount = Number(
        afterSummary?.venueCount ?? afterSummary?.venue_count ?? 0,
      );
      expect(afterCount).toBe(beforeCount);
    } finally {
      await partner1.dispose();
      await anon.dispose();
    }
  });
});

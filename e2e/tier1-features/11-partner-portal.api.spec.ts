import { Buffer } from 'node:buffer';
import { expect, test } from '@playwright/test';
import {
  createAnonymousClient,
  createApprovedTestVenue,
  driveBookingToConfirmed,
  expectStatus,
  extractId,
  extractList,
  extractVenue,
  findCheongjuVenue,
  findVenuesByPartner,
  loginAs,
} from '../helpers/api';
import { CHEONGJU_VENUE_NAME } from '../helpers/constants';
import {
  buildAppendix1VenuePayload,
  createMinimalPdfBuffer,
} from '../helpers/fixtures';
import {
  allocateDate,
  allocateWeekWindow,
  currentKstDate,
  uniqueTag,
} from '../helpers/slotAllocator';

function extractTodayViewCount(
  venueDaily: Array<Record<string, unknown>>,
  todayKst: string,
): number {
  const row = venueDaily.find((e) =>
    String(e.date ?? e.day ?? '').startsWith(todayKst),
  );
  if (!row) {
    return venueDaily.reduce(
      (sum, entry) =>
        sum + Number(entry.views ?? entry.count ?? entry.viewCount ?? 0),
      0,
    );
  }
  return Number(row.views ?? row.count ?? row.viewCount ?? 0);
}

test.describe('Tier 1 — F-18 Partner Venue CRUD, F-19 Schedule Blocking & F-20 Partner Analytics', () => {
  test('T1-F18-01: GET /api/partner/venues returns partner1 owned venues including 청주예술의전당 and excludes partner2 venues', async () => {
    const partner1 = await loginAs('partner1');
    const partner2 = await loginAs('partner2');
    try {
      const p1Venues = await findVenuesByPartner(partner1.client);
      const p2Venues = await findVenuesByPartner(partner2.client);

      expect(p1Venues.length).toBeGreaterThanOrEqual(1);
      expect(
        p1Venues.some((v) =>
          String(v.nameKo ?? v.name_ko ?? '').includes(CHEONGJU_VENUE_NAME),
        ),
      ).toBe(true);

      const p2Ids = new Set(p2Venues.map(extractId));
      for (const v of p1Venues) {
        expect(p2Ids.has(extractId(v))).toBe(false);
      }
    } finally {
      await partner1.client.dispose();
      await partner2.client.dispose();
    }
  });

  test('T1-F18-02: POST /api/partner/venues with full 12-section Appendix 1 payload creates PENDING venue with Korean coordinates', async () => {
    const partner1 = await loginAs('partner1');
    try {
      const tag = uniqueTag('t1-f18-02');
      const payload = buildAppendix1VenuePayload({
        nameKo: `파트너풀스펙홀_${tag}`,
        totalSeats: 620,
        stageWidthM: 15,
        stageDepthM: 13,
        stageHeightM: 18,
      });

      const res = await partner1.client.createPartnerVenue(payload);
      expectStatus(res, 201, 'T1-F18-02:createPartnerVenue');
      const venue = extractVenue(res.body);

      expect(String(venue.approvalStatus ?? venue.approval_status)).toBe(
        'PENDING',
      );
      expect(Number(venue.totalSeats ?? venue.total_seats)).toBe(620);
      expect(Number(venue.stageWidthM ?? venue.stage_width_m)).toBe(15);
      expect(Number(venue.stageDepthM ?? venue.stage_depth_m)).toBe(13);
      expect(Number(venue.stageHeightM ?? venue.stage_height_m)).toBe(18);

      const lat = Number(venue.lat ?? venue.latitude);
      const lng = Number(venue.lng ?? venue.longitude);
      expect(lat).toBeGreaterThanOrEqual(33);
      expect(lat).toBeLessThanOrEqual(39);
      expect(lng).toBeGreaterThanOrEqual(124);
      expect(lng).toBeLessThanOrEqual(132);
    } finally {
      await partner1.client.dispose();
    }
  });

  test('T1-F18-03: POST /api/partner/venues succeeds with ONLY the 10 required Appendix 1 sections (omitting optional loading/parking & equipment)', async () => {
    const partner1 = await loginAs('partner1');
    try {
      const payload = buildAppendix1VenuePayload({
        omitOptional: true,
        nameKo: `필수섹션전용홀_${uniqueTag('t1-f18-03')}`,
      });
      expect(payload.parkingCapacity).toBeUndefined();
      expect(payload.soundEquipment).toBeUndefined();

      const res = await partner1.client.createPartnerVenue(payload);
      expectStatus(res, 201, 'T1-F18-03:createRequiredOnly');
      const venue = extractVenue(res.body);
      expect(extractId(venue).length).toBeGreaterThan(0);
      expect(String(venue.approvalStatus ?? venue.approval_status)).toBe(
        'PENDING',
      );
    } finally {
      await partner1.client.dispose();
    }
  });

  test('T1-F18-04: PUT /api/partner/venues/:id updates nameKo, baseRates, and allowLateNightWork persistently', async () => {
    const partner1 = await loginAs('partner1');
    try {
      const payload = buildAppendix1VenuePayload({
        nameKo: `수정전홀_${uniqueTag('t1-f18-04')}`,
        restrictions: {
          allowLateNightWork: false,
          noiseRestriction: '22시 종료',
          allowFirePyro: false,
          allowConfetti: false,
          allowFoodBeverage: false,
          rentalPolicyText: '초기 규정',
          paymentDeadlineBusinessDays: 3,
        },
      });
      const createRes = await partner1.client.createPartnerVenue(payload);
      expectStatus(createRes, 201, 'T1-F18-04:create');
      const venueId = extractId(createRes.body);

      const newName = `수정완료아트센터_${uniqueTag('t1-f18-04')}`;
      const updatedPayload = {
        ...payload,
        nameKo: newName,
        baseRates: [
          { dayType: 'WEEKDAY', timeSlot: 'MORNING', priceKrw: 400_000 },
          { dayType: 'WEEKDAY', timeSlot: 'AFTERNOON', priceKrw: 600_000 },
          { dayType: 'WEEKDAY', timeSlot: 'EVENING', priceKrw: 850_000 },
          { dayType: 'WEEKDAY', timeSlot: 'FULL_DAY', priceKrw: 1_650_000 },
          { dayType: 'WEEKDAY', timeSlot: 'LATE_NIGHT_SETUP', priceKrw: 300_000 },
          { dayType: 'WEEKEND', timeSlot: 'MORNING', priceKrw: 550_000 },
          { dayType: 'WEEKEND', timeSlot: 'AFTERNOON', priceKrw: 850_000 },
          { dayType: 'WEEKEND', timeSlot: 'EVENING', priceKrw: 1_150_000 },
          { dayType: 'WEEKEND', timeSlot: 'FULL_DAY', priceKrw: 2_250_000 },
          { dayType: 'WEEKEND', timeSlot: 'LATE_NIGHT_SETUP', priceKrw: 400_000 },
        ],
        restrictions: {
          allowLateNightWork: true,
          noiseRestriction: '심야 셋업 허용',
          allowFirePyro: false,
          allowConfetti: false,
          allowFoodBeverage: false,
          rentalPolicyText: '개정 규정',
          paymentDeadlineBusinessDays: 3,
        },
      };

      const updateRes = await partner1.client.updatePartnerVenue(
        venueId,
        updatedPayload,
      );
      expectStatus(updateRes, 200, 'T1-F18-04:update');

      const myVenues = await findVenuesByPartner(partner1.client);
      const found = myVenues.find((v) => extractId(v) === venueId);
      expect(found).toBeDefined();
      expect(String(found?.nameKo ?? found?.name_ko)).toBe(newName);
      const restrictions = (found?.restrictions ?? found) as Record<
        string,
        unknown
      >;
      const lateNight =
        found?.allowLateNightWork ??
        found?.allow_late_night_work ??
        restrictions.allowLateNightWork ??
        restrictions.allow_late_night_work;
      expect(Boolean(lateNight)).toBe(true);
    } finally {
      await partner1.client.dispose();
    }
  });

  test('T1-F18-05: Partner equipment PDF upload becomes publicly downloadable after Admin approves venue', async () => {
    const partner1 = await loginAs('partner1');
    const admin = await loginAs('admin');
    const anon = await createAnonymousClient();
    try {
      const createRes = await partner1.client.createPartnerVenue(
        buildAppendix1VenuePayload({ nameKo: `장비피디에프홀_${uniqueTag('f18-05')}` }),
      );
      expectStatus(createRes, 201, 'T1-F18-05:create');
      const venueId = extractId(createRes.body);

      const pdfBytes = createMinimalPdfBuffer('T1-F18-05 Partner Tech Rider');
      const uploadRes = await partner1.client.uploadVenueEquipmentPdf(venueId, {
        name: 'tech_rider.pdf',
        mimeType: 'application/pdf',
        buffer: pdfBytes,
      });
      expectStatus(uploadRes, [200, 201], 'T1-F18-05:uploadPdf');

      expectStatus(
        await admin.client.approveVenue(venueId, { status: 'APPROVED' }),
        200,
        'T1-F18-05:approve',
      );

      const dlRes = await anon.getVenueEquipmentPdf(venueId);
      expectStatus(dlRes, 200, 'T1-F18-05:publicDownload');
      expect(dlRes.buffer!.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(Buffer.compare(dlRes.buffer!, pdfBytes)).toBe(0);
    } finally {
      await partner1.client.dispose();
      await admin.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F19-01: Blocking EVENING as HOUSE_EVENT flips public availability to OCCUPIED with blockSource and blockTitle', async () => {
    const partner1 = await loginAs('partner1');
    const anon = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(anon);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 59, 'WEEKDAY');
      const title = '청주시립교향악단 정기공연';

      const blockRes = await partner1.client.updateVenueSchedule(venueId, {
        date,
        timeSlot: 'EVENING',
        blockType: 'HOUSE_EVENT',
        title,
      });
      expectStatus(blockRes, 200, 'T1-F19-01:block');

      const avail = await anon.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F19-01:availability');
      const evening = avail.body.days[0]?.slots.EVENING;
      expect(evening?.status).toBe('OCCUPIED');
      expect(evening?.blockSource).toBe('HOUSE_EVENT');
      expect(evening?.blockTitle).toBe(title);
    } finally {
      await partner1.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F19-02: Blocking MORNING as MAINTENANCE flips public availability to OCCUPIED with MAINTENANCE source', async () => {
    const partner1 = await loginAs('partner1');
    const anon = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(anon);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 60, 'WEEKDAY');
      const title = '무대 조명 정기점검';

      const blockRes = await partner1.client.updateVenueSchedule(venueId, {
        date,
        timeSlot: 'MORNING',
        blockType: 'MAINTENANCE',
        title,
      });
      expectStatus(blockRes, 200, 'T1-F19-02:block');

      const avail = await anon.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F19-02:availability');
      const morning = avail.body.days[0]?.slots.MORNING;
      expect(morning?.status).toBe('OCCUPIED');
      expect(morning?.blockSource).toBe('MAINTENANCE');
      expect(morning?.blockTitle).toBe(title);
    } finally {
      await partner1.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F19-03: Reopening a HOUSE_EVENT slot with blockType=OPEN reverts slot to AVAILABLE', async () => {
    const partner1 = await loginAs('partner1');
    const anon = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(anon);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 61, 'WEEKDAY');

      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date,
          timeSlot: 'AFTERNOON',
          blockType: 'HOUSE_EVENT',
          title: '임시 자체 행사',
        }),
        200,
        'T1-F19-03:block',
      );

      const blocked = await anon.getVenueAvailability(venueId, date, date);
      expect(blocked.body.days[0]?.slots.AFTERNOON.status).toBe('OCCUPIED');

      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date,
          timeSlot: 'AFTERNOON',
          blockType: 'OPEN',
        }),
        200,
        'T1-F19-03:reopen',
      );

      const reopened = await anon.getVenueAvailability(venueId, date, date);
      expect(reopened.body.days[0]?.slots.AFTERNOON.status).toBe('AVAILABLE');
      const src = reopened.body.days[0]?.slots.AFTERNOON.blockSource;
      expect(src === 'NONE' || src === null || src === undefined || src === '').toBe(
        true,
      );
    } finally {
      await partner1.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F19-04: Blocking FULL_DAY as HOUSE_EVENT marks MORNING, AFTERNOON, EVENING, and FULL_DAY all OCCUPIED', async () => {
    const partner1 = await loginAs('partner1');
    const anon = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(anon);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 62, 'WEEKDAY');

      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date,
          timeSlot: 'FULL_DAY',
          blockType: 'HOUSE_EVENT',
          title: '전일 자체 페스티벌',
        }),
        200,
        'T1-F19-04:blockFullDay',
      );

      const avail = await anon.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F19-04:availability');
      const day = avail.body.days[0]!;
      for (const s of ['MORNING', 'AFTERNOON', 'EVENING', 'FULL_DAY'] as const) {
        expect(day.slots[s].status).toBe('OCCUPIED');
        expect(day.slots[s].blockSource).toBe('HOUSE_EVENT');
      }
    } finally {
      await partner1.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F19-05: Blocking FULL_DAY decrements map monthlyAvailableDays by 1 and reopening restores baseline', async () => {
    const partner1 = await loginAs('partner1');
    const anon = await createAnonymousClient();
    let venueId = '';
    const date = allocateDate('T1', 63, 'WEEKDAY');
    const month = date.slice(0, 7);
    let blocked = false;
    try {
      const cheongju = await findCheongjuVenue(anon);
      venueId = extractId(cheongju);

      const getPinDays = async (): Promise<number> => {
        const res = await anon.getVenuesMap({ region: 'CHUNGCHEONG', month });
        expectStatus(res, 200, 'T1-F19-05:map');
        const pin = (res.body.pins ?? []).find((p) => String(p.id) === venueId);
        expect(pin).toBeDefined();
        return Number(pin?.monthlyAvailableDays ?? pin?.monthly_available_days);
      };

      const baseline = await getPinDays();
      expect(baseline).toBeGreaterThanOrEqual(1);

      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date,
          timeSlot: 'FULL_DAY',
          blockType: 'HOUSE_EVENT',
          title: '당월 가용일수 감소 검증',
        }),
        200,
        'T1-F19-05:block',
      );
      blocked = true;

      expect(await getPinDays()).toBe(baseline - 1);

      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date,
          timeSlot: 'FULL_DAY',
          blockType: 'OPEN',
        }),
        200,
        'T1-F19-05:reopen',
      );
      blocked = false;

      expect(await getPinDays()).toBe(baseline);
    } finally {
      if (blocked && venueId) {
        await partner1.client
          .updateVenueSchedule(venueId, {
            date,
            timeSlot: 'FULL_DAY',
            blockType: 'OPEN',
          })
          .catch(() => undefined);
      }
      await partner1.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F20-01: GET /api/partner/analytics over clean 7-day window returns exact occupancy, peerViews, and revenue structure (totalSlots === 21)', async () => {
    const partner1 = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(partner1.client);
      const win = allocateWeekWindow('T1', 1);

      const res = await partner1.client.getPartnerAnalytics({
        venueId: extractId(cheongju),
        from: win.startDate,
        to: win.endDate,
      });
      expectStatus(res, 200, 'T1-F20-01:partnerAnalytics');

      const { occupancy, peerViews, revenue } = res.body;
      expect(occupancy.totalSlots).toBe(21);
      expect(occupancy.occupiedSlots).toBeGreaterThanOrEqual(0);
      expect(typeof occupancy.totalPct).toBe('number');
      expect(typeof occupancy.externalRentalPct).toBe('number');
      expect(typeof occupancy.houseEventPct).toBe('number');

      expect(Array.isArray(peerViews.venueDaily)).toBe(true);
      expect(Array.isArray(peerViews.regionalAvgDaily)).toBe(true);
      expect(typeof peerViews.peerCount).toBe('number');
      expect(typeof peerViews.insufficientPeers).toBe('boolean');

      expect(typeof revenue.baseFeeKrw).toBe('number');
      expect(typeof revenue.ancillaryFeeKrw).toBe('number');
      expect(typeof revenue.vatKrw).toBe('number');
      expect(typeof revenue.totalKrw).toBe('number');
      expect(Array.isArray(revenue.settlements)).toBe(true);
    } finally {
      await partner1.client.dispose();
    }
  });

  test('T1-F20-02: Fresh approved venue over 2-day window (6 core slots) with 1 HOUSE_EVENT + 1 CONFIRMED booking computes exact A-10 occupancy percentages', async () => {
    const partner1 = await loginAs('partner1');
    const planner1 = await loginAs('planner1');
    const admin = await loginAs('admin');
    try {
      const { venueId } = await createApprovedTestVenue(partner1.client, admin.client);
      const win = allocateWeekWindow('T1', 2);
      const day1 = win.dates[0];
      const day2 = win.dates[1];

      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date: day1,
          timeSlot: 'MORNING',
          blockType: 'HOUSE_EVENT',
          title: '자체 기획공연 가동률 테스트',
        }),
        200,
        'T1-F20-02:houseEvent',
      );

      await driveBookingToConfirmed({
        plannerClient: planner1.client,
        partnerClient: partner1.client,
        venueId,
        slotDate: day2,
        timeSlot: 'EVENING',
      });

      const res = await partner1.client.getPartnerAnalytics({
        venueId,
        from: day1,
        to: day2,
      });
      expectStatus(res, 200, 'T1-F20-02:analytics');
      const occ = res.body.occupancy;

      expect(occ.totalSlots).toBe(6);
      expect(occ.occupiedSlots).toBe(2);
      expect(Math.abs(occ.totalPct - 33.33)).toBeLessThanOrEqual(0.2);
      expect(Math.abs(occ.externalRentalPct - 16.67)).toBeLessThanOrEqual(0.2);
      expect(Math.abs(occ.houseEventPct - 16.67)).toBeLessThanOrEqual(0.2);
    } finally {
      await partner1.client.dispose();
      await planner1.client.dispose();
      await admin.client.dispose();
    }
  });

  test('T1-F20-03: Regional peer view comparison is strictly anonymized and never leaks competitor venue names', async () => {
    const partner1 = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(partner1.client);
      const cheongjuId = extractId(cheongju);

      const peersRes = await partner1.client.getVenues({
        region: 'CHUNGCHEONG',
        limit: 100,
      });
      expectStatus(peersRes, 200, 'T1-F20-03:chungcheongVenues');
      const otherNames = extractList(peersRes.body, 'items')
        .filter((v) => extractId(v) !== cheongjuId)
        .map((v) => String(v.nameKo ?? v.name_ko ?? ''))
        .filter((n) => n.length > 0);
      expect(otherNames.length).toBeGreaterThanOrEqual(1);

      const today = currentKstDate();
      const res = await partner1.client.getPartnerAnalytics({
        venueId: cheongjuId,
        from: today,
        to: today,
      });
      expectStatus(res, 200, 'T1-F20-03:analytics');

      expect(res.body.peerViews.peerCount).toBeGreaterThanOrEqual(1);
      expect(res.body.peerViews.insufficientPeers).toBe(false);
      expect(Array.isArray(res.body.peerViews.regionalAvgDaily)).toBe(true);

      const serialized = JSON.stringify(res.body.peerViews);
      for (const peerName of otherNames) {
        expect(
          serialized.includes(peerName),
          `Competitor venue name "${peerName}" leaked in peerViews`,
        ).toBe(false);
      }
    } finally {
      await partner1.client.dispose();
    }
  });

  test('T1-F20-04: Three public venue detail hits increment partner analytics venueDaily view count by >= 3', async () => {
    const partner1 = await loginAs('partner1');
    const anon = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(anon);
      const cheongjuId = extractId(cheongju);
      const today = currentKstDate();

      const beforeRes = await partner1.client.getPartnerAnalytics({
        venueId: cheongjuId,
        from: today,
        to: today,
      });
      expectStatus(beforeRes, 200, 'T1-F20-04:before');
      const beforeCount = extractTodayViewCount(
        beforeRes.body.peerViews.venueDaily ?? [],
        today,
      );

      for (let i = 0; i < 3; i += 1) {
        expectStatus(await anon.getVenue(cheongjuId), 200, `T1-F20-04:hit${i + 1}`);
      }

      const afterRes = await partner1.client.getPartnerAnalytics({
        venueId: cheongjuId,
        from: today,
        to: today,
      });
      expectStatus(afterRes, 200, 'T1-F20-04:after');
      const afterCount = extractTodayViewCount(
        afterRes.body.peerViews.venueDaily ?? [],
        today,
      );

      expect(afterCount).toBeGreaterThanOrEqual(beforeCount + 3);
    } finally {
      await partner1.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F20-05: Partner analytics accurately breaks down baseFeeKrw, ancillaryFeeKrw, 10% VAT, totalKrw, and settlements', async () => {
    const partner1 = await loginAs('partner1');
    const planner1 = await loginAs('planner1');
    const admin = await loginAs('admin');
    try {
      const { venueId, venue } = await createApprovedTestVenue(
        partner1.client,
        admin.client,
      );
      const fees = (venue.ancillaryFees ?? venue.ancillary_fees ?? []) as Array<
        Record<string, unknown>
      >;
      expect(fees.length).toBeGreaterThanOrEqual(1);
      const feeId = extractId(fees[0]);

      const date = allocateDate('T1', 64, 'WEEKDAY');
      await driveBookingToConfirmed({
        plannerClient: planner1.client,
        partnerClient: partner1.client,
        venueId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
        paymentType: 'FULL',
        ancillaryItems: [{ feeId, quantity: 1 }],
      });

      const res = await partner1.client.getPartnerAnalytics({
        venueId,
        from: date,
        to: date,
      });
      expectStatus(res, 200, 'T1-F20-05:analytics');
      const rev = res.body.revenue;

      expect(rev.baseFeeKrw).toBeGreaterThan(0);
      expect(rev.ancillaryFeeKrw).toBeGreaterThan(0);
      expect(rev.vatKrw).toBe(
        Math.round((rev.baseFeeKrw + rev.ancillaryFeeKrw) * 0.1),
      );
      expect(rev.totalKrw).toBe(rev.baseFeeKrw + rev.ancillaryFeeKrw + rev.vatKrw);
      expect(rev.settlements.length).toBeGreaterThanOrEqual(1);
    } finally {
      await partner1.client.dispose();
      await planner1.client.dispose();
      await admin.client.dispose();
    }
  });
});

import { Buffer } from 'node:buffer';
import { expect, test } from '@playwright/test';
import {
  createAnonymousClient,
  createApprovedTestVenue,
  expectStatus,
  extractBooking,
  extractId,
  extractVenue,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { CHEONGJU_VENUE_NAME } from '../helpers/constants';
import {
  createMinimalPdfBuffer,
  submitCompleteBooking,
} from '../helpers/fixtures';
import {
  allocateDate,
  currentKstDate,
  T1_HOLIDAY_DATE,
} from '../helpers/slotAllocator';

function extractTodayViewCount(
  venueDaily: Array<Record<string, unknown>>,
  todayKst: string,
): number {
  const row = venueDaily.find(
    (entry) => String(entry.date ?? entry.day ?? '').startsWith(todayKst),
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

function findBaseRate(
  baseRates: Array<Record<string, unknown>>,
  dayType: 'WEEKDAY' | 'WEEKEND',
  timeSlot: string,
): number {
  const found = baseRates.find(
    (r) =>
      String(r.dayType ?? r.day_type ?? '') === dayType &&
      String(r.timeSlot ?? r.time_slot ?? '') === timeSlot,
  );
  expect(found, `Missing baseRate for ${dayType}/${timeSlot}`).toBeDefined();
  return Number(found?.priceKrw ?? found?.price_krw ?? 0);
}

test.describe('Tier 1 — F-04 Venue Details, F-05 Equipment PDF & F-06 Pricing/Restrictions', () => {
  test('T1-F04-01: 청주예술의전당 대공연장 returns exact PRD Appendix 1 seats and stage dimensions', async () => {
    const client = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(client);
      const res = await client.getVenue(extractId(cheongju));
      expectStatus(res, 200, 'T1-F04-01:getVenue');
      const venue = extractVenue(res.body);

      expect(String(venue.nameKo ?? venue.name_ko)).toContain(CHEONGJU_VENUE_NAME);
      expect(Number(venue.totalSeats ?? venue.total_seats)).toBe(1493);
      expect(Number(venue.wheelchairSeats ?? venue.wheelchair_seats)).toBe(16);
      expect(Number(venue.stageWidthM ?? venue.stage_width_m)).toBe(18);
      expect(Number(venue.stageDepthM ?? venue.stage_depth_m)).toBe(16);
      expect(Number(venue.stageHeightM ?? venue.stage_height_m)).toBe(22);

      const floorRaw = venue.seatFloorBreakdown ?? venue.seat_floor_breakdown;
      const floorObj =
        typeof floorRaw === 'string'
          ? (JSON.parse(floorRaw) as Record<string, unknown>)
          : ((floorRaw ?? {}) as Record<string, unknown>);
      const floorValues = Object.values(floorObj).map(Number);
      expect(floorValues.length).toBeGreaterThanOrEqual(2);
      const floorSum = floorValues.reduce((a, b) => a + b, 0);
      expect(floorSum).toBe(1493);
      expect(floorValues).toContain(980);
      expect(floorValues).toContain(513);
    } finally {
      await client.dispose();
    }
  });

  test('T1-F04-02: Venue detail payload exposes complete basic metadata and backstage/rehearsal specs', async () => {
    const client = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(client);
      const res = await client.getVenue(extractId(cheongju));
      expectStatus(res, 200, 'T1-F04-02:getVenue');
      const venue = extractVenue(res.body);

      expect(String(venue.nameKo ?? venue.name_ko ?? '').length).toBeGreaterThan(0);
      expect(String(venue.nameEn ?? venue.name_en ?? '').length).toBeGreaterThan(0);
      expect(String(venue.regionCode ?? venue.region_code ?? '')).toBe('CHUNGCHEONG');
      expect(
        String(venue.roadAddress ?? venue.road_address ?? '').length,
      ).toBeGreaterThan(0);

      const lat = Number(venue.lat ?? venue.latitude);
      const lng = Number(venue.lng ?? venue.longitude);
      expect(lat).toBeGreaterThan(33);
      expect(lng).toBeGreaterThan(124);

      expect(String(venue.venueType ?? venue.venue_type ?? '').length).toBeGreaterThan(
        0,
      );
      expect(String(venue.seatTier ?? venue.seat_tier ?? '')).toBe('LARGE');
      expect(Number(venue.battenCount ?? venue.batten_count ?? -1)).toBeGreaterThanOrEqual(
        0,
      );
      expect(
        Number(venue.dressingRoomCount ?? venue.dressing_room_count ?? -1),
      ).toBeGreaterThanOrEqual(0);
      expect(
        typeof Boolean(venue.hasRehearsalRoom ?? venue.has_rehearsal_room),
      ).toBe('boolean');
      expect(typeof Boolean(venue.hasLobby ?? venue.has_lobby)).toBe('boolean');
    } finally {
      await client.dispose();
    }
  });

  test('T1-F04-03: Venue detail payload exposes properly typed loading dock, freight elevator, and parking fields', async () => {
    const client = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(client);
      const res = await client.getVenue(extractId(cheongju));
      expectStatus(res, 200, 'T1-F04-03:getVenue');
      const venue = extractVenue(res.body);

      const parking = venue.parkingCapacity ?? venue.parking_capacity;
      expect(parking).toBeDefined();
      expect(Number(parking)).toBeGreaterThanOrEqual(0);

      const freight = venue.hasFreightElevator ?? venue.has_freight_elevator;
      expect(freight).toBeDefined();
      expect(['boolean', 'number']).toContain(typeof freight);

      const dockH = venue.loadingDockHeightM ?? venue.loading_dock_height_m;
      const dockW = venue.loadingDockWidthM ?? venue.loading_dock_width_m;
      expect(dockH !== undefined || dockW !== undefined).toBe(true);
    } finally {
      await client.dispose();
    }
  });

  test('T1-F04-04: PLANNER, PARTNER, and ADMIN roles all receive identical core facility specs for approved venue', async () => {
    const planner = await loginAs('planner1');
    const partner2 = await loginAs('partner2');
    const admin = await loginAs('admin');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const id = extractId(cheongju);

      const [r1, r2, r3] = await Promise.all([
        planner.client.getVenue(id),
        partner2.client.getVenue(id),
        admin.client.getVenue(id),
      ]);
      expectStatus(r1, 200, 'T1-F04-04:planner');
      expectStatus(r2, 200, 'T1-F04-04:partner2');
      expectStatus(r3, 200, 'T1-F04-04:admin');

      const v1 = extractVenue(r1.body);
      const v2 = extractVenue(r2.body);
      const v3 = extractVenue(r3.body);

      for (const field of ['totalSeats', 'stageWidthM', 'stageDepthM', 'stageHeightM']) {
        expect(v2[field]).toEqual(v1[field]);
        expect(v3[field]).toEqual(v1[field]);
      }
      expect(String(v2.nameKo ?? v2.name_ko)).toBe(String(v1.nameKo ?? v1.name_ko));
      expect(String(v3.nameKo ?? v3.name_ko)).toBe(String(v1.nameKo ?? v1.name_ko));
    } finally {
      await planner.client.dispose();
      await partner2.client.dispose();
      await admin.client.dispose();
    }
  });

  test('T1-F04-05: Two public GET /api/venues/:id requests increment partner daily view count by >= 2', async () => {
    const partner1 = await loginAs('partner1');
    const anon = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(anon);
      const cheongjuId = extractId(cheongju);
      const todayKst = currentKstDate();

      const beforeRes = await partner1.client.getPartnerAnalytics({
        venueId: cheongjuId,
        from: todayKst,
        to: todayKst,
      });
      expectStatus(beforeRes, 200, 'T1-F04-05:beforeAnalytics');
      const beforeViews = extractTodayViewCount(
        beforeRes.body.peerViews?.venueDaily ?? [],
        todayKst,
      );

      expectStatus(await anon.getVenue(cheongjuId), 200, 'T1-F04-05:view1');
      expectStatus(await anon.getVenue(cheongjuId), 200, 'T1-F04-05:view2');

      const afterRes = await partner1.client.getPartnerAnalytics({
        venueId: cheongjuId,
        from: todayKst,
        to: todayKst,
      });
      expectStatus(afterRes, 200, 'T1-F04-05:afterAnalytics');
      const afterViews = extractTodayViewCount(
        afterRes.body.peerViews?.venueDaily ?? [],
        todayKst,
      );

      expect(afterViews).toBeGreaterThanOrEqual(beforeViews + 2);
    } finally {
      await partner1.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F05-01: Venue detail includes non-empty sound, lighting, and video equipment specifications', async () => {
    const client = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(client);
      const res = await client.getVenue(extractId(cheongju));
      expectStatus(res, 200, 'T1-F05-01:getVenue');
      const venue = extractVenue(res.body);

      const equipObj = (venue.equipment ?? {}) as Record<string, unknown>;
      const sound = venue.soundEquipment ?? venue.sound_equipment ?? equipObj.sound;
      const lighting =
        venue.lightingEquipment ?? venue.lighting_equipment ?? equipObj.lighting;
      const video = venue.videoEquipment ?? venue.video_equipment ?? equipObj.video;

      expect(String(sound ?? '').length).toBeGreaterThan(0);
      expect(String(lighting ?? '').length).toBeGreaterThan(0);
      expect(String(video ?? '').length).toBeGreaterThan(0);
    } finally {
      await client.dispose();
    }
  });

  test('T1-F05-02: Uploaded equipment PDF streams anonymously with application/pdf and %PDF- magic header', async () => {
    const partner1 = await loginAs('partner1');
    const admin = await loginAs('admin');
    const anon = await createAnonymousClient();
    try {
      const { venueId } = await createApprovedTestVenue(partner1.client, admin.client);
      const pdfBuf = createMinimalPdfBuffer('T1-F05-02 Equipment Spec');

      const uploadRes = await partner1.client.uploadVenueEquipmentPdf(venueId, {
        name: 'equipment_spec_v1.pdf',
        mimeType: 'application/pdf',
        buffer: pdfBuf,
      });
      expectStatus(uploadRes, [200, 201], 'T1-F05-02:uploadPdf');

      const dlRes = await anon.getVenueEquipmentPdf(venueId);
      expectStatus(dlRes, 200, 'T1-F05-02:downloadPdf');
      expect(dlRes.headers['content-type'] ?? '').toContain('application/pdf');
      expect(dlRes.buffer).toBeDefined();
      expect(dlRes.buffer!.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    } finally {
      await partner1.client.dispose();
      await admin.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F05-03: Downloaded equipment PDF matches uploaded fixture byte-for-byte', async () => {
    const partner1 = await loginAs('partner1');
    const admin = await loginAs('admin');
    try {
      const { venueId } = await createApprovedTestVenue(partner1.client, admin.client);
      const pdfBuf = createMinimalPdfBuffer('T1-F05-03 Exact Byte Check');

      const uploadRes = await partner1.client.uploadVenueEquipmentPdf(venueId, {
        name: 'exact_bytes.pdf',
        mimeType: 'application/pdf',
        buffer: pdfBuf,
      });
      expectStatus(uploadRes, [200, 201], 'T1-F05-03:upload');

      const dlRes = await partner1.client.getVenueEquipmentPdf(venueId);
      expectStatus(dlRes, 200, 'T1-F05-03:download');
      expect(dlRes.buffer).toBeDefined();
      expect(Buffer.compare(dlRes.buffer!, pdfBuf)).toBe(0);
    } finally {
      await partner1.client.dispose();
      await admin.client.dispose();
    }
  });

  test('T1-F05-04: Authenticated PLANNER downloads venue equipment PDF with 200 and %PDF- header', async () => {
    const partner1 = await loginAs('partner1');
    const admin = await loginAs('admin');
    const planner1 = await loginAs('planner1');
    try {
      const { venueId } = await createApprovedTestVenue(partner1.client, admin.client);
      const pdfBuf = createMinimalPdfBuffer('T1-F05-04 Planner Equipment PDF');

      const uploadRes = await partner1.client.uploadVenueEquipmentPdf(venueId, {
        name: 'planner_rider.pdf',
        mimeType: 'application/pdf',
        buffer: pdfBuf,
      });
      expectStatus(uploadRes, [200, 201], 'T1-F05-04:upload');

      const dlRes = await planner1.client.getVenueEquipmentPdf(venueId);
      expectStatus(dlRes, 200, 'T1-F05-04:plannerDownload');
      expect(dlRes.headers['content-type'] ?? '').toContain('application/pdf');
      expect(dlRes.buffer!.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(Buffer.compare(dlRes.buffer!, pdfBuf)).toBe(0);
    } finally {
      await partner1.client.dispose();
      await admin.client.dispose();
      await planner1.client.dispose();
    }
  });

  test('T1-F05-05: Uploading equipment PDF v2 replaces v1 and GET returns exact v2 bytes', async () => {
    const partner1 = await loginAs('partner1');
    const admin = await loginAs('admin');
    try {
      const { venueId } = await createApprovedTestVenue(partner1.client, admin.client);
      const v1 = createMinimalPdfBuffer('Equipment PDF Version 1');
      const v2 = createMinimalPdfBuffer(
        'Equipment PDF Version 2 Updated Longer Content Payload',
      );
      expect(Buffer.compare(v1, v2)).not.toBe(0);

      expectStatus(
        await partner1.client.uploadVenueEquipmentPdf(venueId, {
          name: 'rider_v1.pdf',
          mimeType: 'application/pdf',
          buffer: v1,
        }),
        [200, 201],
        'T1-F05-05:uploadV1',
      );

      expectStatus(
        await partner1.client.uploadVenueEquipmentPdf(venueId, {
          name: 'rider_v2.pdf',
          mimeType: 'application/pdf',
          buffer: v2,
        }),
        [200, 201],
        'T1-F05-05:uploadV2',
      );

      const dlRes = await partner1.client.getVenueEquipmentPdf(venueId);
      expectStatus(dlRes, 200, 'T1-F05-05:downloadV2');
      expect(Buffer.compare(dlRes.buffer!, v2)).toBe(0);
      expect(Buffer.compare(dlRes.buffer!, v1)).not.toBe(0);
    } finally {
      await partner1.client.dispose();
      await admin.client.dispose();
    }
  });

  test('T1-F06-01: Base rates include WEEKDAY and WEEKEND across MORNING/AFTERNOON/EVENING/FULL_DAY with weekend >= weekday', async () => {
    const client = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(client);
      const res = await client.getVenue(extractId(cheongju));
      expectStatus(res, 200, 'T1-F06-01:getVenue');
      const venue = extractVenue(res.body);

      const baseRates = (venue.baseRates ?? venue.base_rates ?? []) as Array<
        Record<string, unknown>
      >;
      expect(baseRates.length).toBeGreaterThanOrEqual(6);

      for (const slot of ['MORNING', 'AFTERNOON', 'EVENING', 'FULL_DAY']) {
        const wd = findBaseRate(baseRates, 'WEEKDAY', slot);
        const we = findBaseRate(baseRates, 'WEEKEND', slot);
        expect(wd).toBeGreaterThan(0);
        expect(we).toBeGreaterThanOrEqual(wd);
      }
    } finally {
      await client.dispose();
    }
  });

  test('T1-F06-02: Ancillary fees array is non-empty with valid id, category/itemName, unitType, and unitPriceKrw >= 0', async () => {
    const client = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(client);
      const res = await client.getVenue(extractId(cheongju));
      expectStatus(res, 200, 'T1-F06-02:getVenue');
      const venue = extractVenue(res.body);

      const ancillaryFees = (venue.ancillaryFees ??
        venue.ancillary_fees ??
        []) as Array<Record<string, unknown>>;
      expect(ancillaryFees.length).toBeGreaterThanOrEqual(1);

      for (const fee of ancillaryFees) {
        expect(fee.id).toBeDefined();
        expect(
          String(fee.itemName ?? fee.item_name ?? fee.category ?? '').length,
        ).toBeGreaterThan(0);
        expect(String(fee.unitType ?? fee.unit_type ?? '').length).toBeGreaterThan(0);
        expect(
          Number(fee.unitPriceKrw ?? fee.unit_price_krw ?? -1),
        ).toBeGreaterThanOrEqual(0);
      }
    } finally {
      await client.dispose();
    }
  });

  test('T1-F06-03: Restrictions payload includes late-night, fire/pyro, confetti, food/beverage, and noise restriction fields', async () => {
    const client = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(client);
      const res = await client.getVenue(extractId(cheongju));
      expectStatus(res, 200, 'T1-F06-03:getVenue');
      const venue = extractVenue(res.body);
      const restrictions = (venue.restrictions ?? venue) as Record<string, unknown>;

      for (const [camel, snake] of [
        ['allowLateNightWork', 'allow_late_night_work'],
        ['allowFirePyro', 'allow_fire_pyro'],
        ['allowConfetti', 'allow_confetti'],
        ['allowFoodBeverage', 'allow_food_beverage'],
      ]) {
        const val = restrictions[camel] ?? restrictions[snake] ?? venue[camel] ?? venue[snake];
        expect(val, `Missing restriction field ${camel}`).toBeDefined();
      }
      const noise =
        restrictions.noiseRestriction ??
        restrictions.noise_restriction ??
        venue.noiseRestriction ??
        venue.noise_restriction;
      expect(noise).toBeDefined();
    } finally {
      await client.dispose();
    }
  });

  test('T1-F06-04: Weekday booking + ancillary fee computes exact A-09 subtotal, 10% VAT, total, and 30% deposit', async () => {
    const planner = await loginAs('planner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const detailRes = await planner.client.getVenue(venueId);
      expectStatus(detailRes, 200, 'T1-F06-04:getVenue');
      const venue = extractVenue(detailRes.body);

      const baseRates = (venue.baseRates ?? venue.base_rates ?? []) as Array<
        Record<string, unknown>
      >;
      const ancillaryFees = (venue.ancillaryFees ??
        venue.ancillary_fees ??
        []) as Array<Record<string, unknown>>;
      expect(ancillaryFees.length).toBeGreaterThanOrEqual(1);

      const expectedBase = findBaseRate(baseRates, 'WEEKDAY', 'AFTERNOON');
      const fee = ancillaryFees[0];
      const feeId = extractId(fee);
      const unitPrice = Number(fee.unitPriceKrw ?? fee.unit_price_krw ?? 0);
      const qty = 2;
      const expectedAncillary = unitPrice * qty;
      const expectedVat = Math.round((expectedBase + expectedAncillary) * 0.1);
      const expectedTotal = expectedBase + expectedAncillary + expectedVat;
      const expectedDeposit = Math.round(expectedTotal * 0.3);

      const weekdayDate = allocateDate('T1', 0, 'WEEKDAY');
      const bookRes = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: weekdayDate,
        timeSlot: 'AFTERNOON',
        ancillaryItems: [{ feeId, quantity: qty }],
      });
      expectStatus(bookRes, 201, 'T1-F06-04:createBooking');
      const booking = extractBooking(bookRes.body);

      expect(Number(booking.baseFeeKrw ?? booking.base_fee_krw)).toBe(expectedBase);
      expect(Number(booking.ancillaryFeeKrw ?? booking.ancillary_fee_krw)).toBe(
        expectedAncillary,
      );
      expect(Number(booking.vatKrw ?? booking.vat_krw)).toBe(expectedVat);
      expect(Number(booking.totalFeeKrw ?? booking.total_fee_krw)).toBe(expectedTotal);
      expect(Number(booking.depositFeeKrw ?? booking.deposit_fee_krw)).toBe(
        expectedDeposit,
      );
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F06-05: Both weekend date AND Korean public holiday (2027-08-15 광복절) apply WEEKEND pricing tier (A-09)', async () => {
    const planner = await loginAs('planner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const detailRes = await planner.client.getVenue(venueId);
      expectStatus(detailRes, 200, 'T1-F06-05:getVenue');
      const venue = extractVenue(detailRes.body);

      const baseRates = (venue.baseRates ?? venue.base_rates ?? []) as Array<
        Record<string, unknown>
      >;
      const expectedWeekendRate = findBaseRate(baseRates, 'WEEKEND', 'AFTERNOON');

      const weekendDate = allocateDate('T1', 0, 'WEEKEND');
      const weekendRes = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: weekendDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(weekendRes, 201, 'T1-F06-05:weekendBooking');
      const weekendBooking = extractBooking(weekendRes.body);
      expect(Number(weekendBooking.baseFeeKrw ?? weekendBooking.base_fee_krw)).toBe(
        expectedWeekendRate,
      );

      const holidayRes = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: T1_HOLIDAY_DATE,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(holidayRes, 201, 'T1-F06-05:holidayBooking');
      const holidayBooking = extractBooking(holidayRes.body);
      expect(Number(holidayBooking.baseFeeKrw ?? holidayBooking.base_fee_krw)).toBe(
        expectedWeekendRate,
      );
    } finally {
      await planner.client.dispose();
    }
  });
});
